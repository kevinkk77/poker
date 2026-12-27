/**
 * @file 麻将牌桌测试：发牌、牌数守恒、随机整局模拟（含吃碰杠胡）、结算守恒、连庄
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MahjongTable } from '../src/games/mahjong.js';
import { decideMahjong } from '../src/bots/mahjong-bot.js';
import { fakeClock, memWallet, seeded, user } from './helpers.js';

function setup(seed) {
  const clock = fakeClock();
  const wallet = memWallet(100000);
  const t = new MahjongTable({ id: 1, wallet, clock, rand: seeded(seed) });
  for (let u = 1; u <= 4; u++) { wallet.balance(u); assert.ok(t.sit(user(u), u - 1).ok); }
  for (let u = 1; u <= 4; u++) t.ready(u);
  return { t, clock, wallet };
}

/** 所有牌的总数：手牌 + 副露 + 牌河（未被拿走的）+ 牌墙，应始终为 136 */
const tileTotal = (t) => t.wall.length + t.seats.reduce((n, s) =>
  n + s.hand.length + s.melds.reduce((a, m) => a + m.tiles.length, 0) + s.discards.filter((d) => !d.taken).length, 0);

test('麻将：发牌', () => {
  const { t } = setup(1);
  assert.equal(t.phase, 'playing');
  assert.equal(t.seats[t.dealer].hand.length, 14);
  assert.equal(t.seats.filter((s) => s.hand.length === 13).length, 3);
  assert.equal(t.wall.length, 136 - 53);
  assert.equal(tileTotal(t), 136);
  const st = t.stateFor(t.seats[t.dealer].userId);
  assert.ok(st.options.discard);
  assert.equal(st.hand.length + (st.drawn ? 1 : 0), 14);
  // 别人看不到庄家的手牌
  const other = t.stateFor(t.seats[(t.dealer + 1) % 4].userId);
  assert.equal(other.options, null);
  assert.equal(other.seats[t.dealer].handCount, 14);
});

test('麻将：机器人策略打 30 局，牌数与趣豆守恒', () => {
  let wins = 0, draws = 0, melds = 0, kongs = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const { t, wallet } = setup(seed);
    const total = () => Object.values(wallet.coins).reduce((a, b) => a + b, 0);
    const before = total();
    let guard = 0;
    while (t.phase === 'playing' && guard++ < 3000) {
      let acted = false;
      for (let i = 0; i < 4; i++) {
        const st = t.stateFor(t.seats[i].userId);
        if (!st.options) continue;
        const a = decideMahjong(st);
        const r = t.act(t.seats[i].userId, a);
        assert.ok(r.ok, `${JSON.stringify(a)} → ${JSON.stringify(r)}`);
        acted = true;
        break;
      }
      assert.ok(acted, `没有人能行动：step=${t.step}`);
      if (t.phase === 'playing') assert.equal(tileTotal(t), 136);
    }
    assert.equal(t.phase, 'handEnd');
    const d = t.result.delta.reduce((a, b) => a + b, 0);
    assert.ok(d <= 0 && d > -4, `结算不守恒 ${d}`); // 按比例分配可能有 1 以内的舍入
    assert.equal(total() - before, d);
    if (t.result.winner === null) draws++; else wins++;
    melds += t.seats.reduce((n, s) => n + s.melds.length, 0);
    kongs += t.seats.reduce((n, s) => n + s.melds.filter((m) => m.type.includes('kong')).length, 0);
  }
  assert.ok(wins >= 15, `胡牌太少：${wins} 胡 ${draws} 流局`);
  assert.ok(melds > 10, '应该出现吃碰杠');
});

test('麻将：超时托管能打完一局，结算后自动下一局', () => {
  const { t, clock } = setup(5);
  let guard = 0;
  while (t.phase === 'playing' && guard++ < 5000) clock.tick();
  assert.equal(t.phase, 'handEnd');
  const dealer = t.dealer;
  const winner = t.result.winner;
  clock.tick(); // 结算画面结束
  assert.equal(t.phase, 'playing');
  assert.equal(t.handNo, 2);
  if (winner === null || winner === dealer) assert.equal(t.dealer, dealer); // 连庄规则已在 endHand 中处理
});

test('麻将：非法操作被拒绝', () => {
  const { t } = setup(7);
  const other = t.seats[(t.dealer + 1) % 4];
  assert.ok(t.act(other.userId, { type: 'discard', tileId: other.hand[0].id }).error); // 没轮到
  const d = t.seats[t.dealer];
  assert.ok(t.act(d.userId, { type: 'discard', tileId: other.hand[0].id }).error); // 不是自己的牌
  if (!t.stateFor(d.userId).options.hu) assert.ok(t.act(d.userId, { type: 'hu' }).error);
});
