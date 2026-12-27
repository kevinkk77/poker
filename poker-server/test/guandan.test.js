/**
 * @file 掼蛋牌桌测试
 *
 * 覆盖：准备开局与发牌、非法操作被拒绝、多个随机种子下完整打完一场比赛（含进贡/还贡/抗贡/过 A），
 * 超时托管、中途离开扣豆并中止比赛。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GuandanTable } from '../src/games/guandan.js';
import { findPlays } from '../../shared/guandan-rules.js';
import { fakeClock, memWallet, seeded, user } from './helpers.js';

/** 创建一张掼蛋桌并让 4 个玩家入座 */
function setup(seed) {
  const clock = fakeClock();
  const wallet = memWallet(100000);
  const t = new GuandanTable({ id: 1, wallet, clock, rand: seeded(seed) });
  for (let u = 1; u <= 4; u++) assert.ok(t.sit(user(u), u - 1).ok);
  return { t, clock, wallet };
}

test('掼蛋：四人准备后开局发牌', () => {
  const { t } = setup(1);
  for (let u = 1; u <= 3; u++) t.ready(u);
  assert.equal(t.phase, 'waiting');
  t.ready(4);
  assert.equal(t.phase, 'playing');
  assert.equal(t.level, 2);
  for (const s of t.seats) assert.equal(s.hand.length, 27);
  const ids = new Set(t.seats.flatMap((s) => s.hand.map((c) => c.id)));
  assert.equal(ids.size, 108);
  // 首出不能 pass
  assert.ok(t.act(t.seats[t.turn].userId, { type: 'pass' }).error);
  // 非法牌型
  const s = t.seats[t.turn];
  const bad = s.hand.filter((c) => c.rank !== s.hand[0].rank && c.rank < 16).slice(0, 1).concat(s.hand[0]);
  if (bad.length === 2 && bad[0].rank !== bad[1].rank) {
    assert.ok(t.act(s.userId, { type: 'play', cardIds: bad.map((c) => c.id) }).error);
  }
});

/**
 * 随机模拟对局：轮到谁就从“提示”结果里挑一手出（70% 出最小的，30% 随机），
 * 有时随机选择不出；还贡阶段选第一张可还的牌。一直打到 maxMatches 场比赛结束。
 * 每一步都检查牌没有重复，进贡后每人仍是 27 张。
 */
function simulate(seed, maxMatches = 1) {
  const { t, clock, wallet } = setup(seed);
  const rand = seeded(seed * 7 + 3);
  for (let u = 1; u <= 4; u++) t.ready(u);
  let matches = 0;
  let rounds = 0;
  let tributes = 0;
  let guard = 0;
  let lastRound = t.roundNo;
  while (matches < maxMatches && guard++ < 100000) {
    if (t.phase === 'playing') {
      const i = t.turn;
      const s = t.seats[i];
      const plays = findPlays(s.hand, t.level, t.lastPlay?.play || null);
      let res;
      if (t.lastPlay && (plays.length === 0 || rand() < 0.35)) {
        res = t.act(s.userId, { type: 'pass' });
      } else if (plays.length) {
        // 偏好非炸弹的小牌，偶尔随机
        const pick = rand() < 0.7 ? plays[0] : plays[Math.floor(rand() * plays.length)];
        res = t.act(s.userId, { type: 'play', cardIds: pick.cards.map((c) => c.id) });
      } else {
        res = t.act(s.userId, { type: 'play', cardIds: [s.hand[0].id] });
      }
      assert.ok(res.ok, `${JSON.stringify(res)} seat=${i}`);
      // 牌数守恒：所有手牌 ≤ 108 且无重复
      const all = t.seats.flatMap((x) => x.hand.map((c) => c.id));
      assert.equal(new Set(all).size, all.length);
    } else if (t.phase === 'tribute') {
      tributes++;
      if (t.tribute.returns.length === 0) throw new Error('tribute without returns');
      for (const r of t.tribute.returns) {
        if (r.card) continue;
        const allowed = t.returnable(r.from);
        assert.ok(t.act(t.seats[r.from].userId, { type: 'return', cardId: allowed[0].id }).ok);
      }
      assert.equal(t.phase, 'playing');
      for (const s of t.seats) assert.equal(s.hand.length, 27);
    } else if (t.phase === 'matchEnd') {
      matches++;
      assert.ok(t.matchWinner === 0 || t.matchWinner === 1);
      clock.tick(); // “进入下一局”倒计时到了：四人都在，直接开新的一场，从 2 打起
      assert.equal(t.phase, 'playing');
      assert.deepEqual(t.teamLevels, [2, 2]);
    } else {
      if (t.phase === 'roundEnd' && t.roundNo !== lastRound) { rounds++; lastRound = t.roundNo; }
      assert.ok(clock.tick(), `卡住了 phase=${t.phase}`);
    }
  }
  return { t, matches, rounds, tributes, wallet };
}

test('掼蛋：随机模拟整场比赛（多个种子）', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const r = simulate(seed);
    assert.equal(r.matches, 1, `seed ${seed} 未打完`);
    assert.ok(r.rounds >= 1);
  }
});

test('掼蛋：超时托管能推进牌局', () => {
  const { t, clock } = setup(11);
  for (let u = 1; u <= 4; u++) t.ready(u);
  let guard = 0;
  const start = t.roundNo;
  while (t.roundNo === start && t.phase !== 'roundEnd' && guard++ < 5000) clock.tick();
  assert.equal(t.phase, 'roundEnd');
});

test('掼蛋：中途离开会结束比赛并扣豆', () => {
  const { t, wallet } = setup(3);
  for (let u = 1; u <= 4; u++) t.ready(u);
  t.leave(2);
  assert.equal(t.phase, 'waiting');
  assert.equal(wallet.coins[2], 100000 - 300);
  assert.equal(t.playerCount(), 3);
  assert.ok(t.seats.every((s) => !s || !s.ready));
});
