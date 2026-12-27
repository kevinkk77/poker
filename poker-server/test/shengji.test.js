/**
 * @file 升级牌桌测试
 *
 * 覆盖：准备开局与发牌、亮主 / 反主 / 无人亮主重发、扣底、非法操作被拒绝、
 * 多个随机种子下完整打完整场比赛（检查每一局分数守恒、牌不重复），超时托管、中途离开扣豆。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ShengjiTable } from '../src/games/shengji.js';
import {
  legalFollow, availableDeclarations, sumPoints, analyzeLead, suggestBury, decompose, suitOf,
} from '../../shared/shengji-rules.js';
import { fakeClock, memWallet, seeded, user } from './helpers.js';

function setup(seed, config) {
  const clock = fakeClock();
  const wallet = memWallet(100000);
  const t = new ShengjiTable({ id: 1, wallet, clock, rand: seeded(seed), config });
  for (let u = 1; u <= 4; u++) assert.ok(t.sit(user(u), u - 1).ok);
  return { t, clock, wallet };
}
const uid = (t, seat) => t.seats[seat].userId;

test('升级：四人准备后发牌，进入亮主', () => {
  const { t } = setup(1);
  for (let u = 1; u <= 4; u++) t.ready(u);
  assert.equal(t.phase, 'bidding');
  for (const s of t.seats) assert.equal(s.hand.length, 25);
  assert.equal(t.kitty.length, 8);
  const ids = new Set([...t.seats.flatMap((s) => s.hand), ...t.kitty].map((c) => c.id));
  assert.equal(ids.size, 108);
  // 亮主阶段不能出牌
  assert.ok(t.act(1, { type: 'play', cardIds: [t.seats[0].hand[0].id] }).error);
  // 状态里看不到别人的手牌
  const st = t.stateFor(1);
  assert.equal(st.hand.length, 25);
  assert.ok(st.seats.every((s) => !('hand' in s)));
});

test('升级：亮主、反主、定庄、扣底', () => {
  // 找一个能让某人亮主、另一个人能反的种子
  for (let seed = 1; seed < 200; seed++) {
    const { t } = setup(seed);
    for (let u = 1; u <= 4; u++) t.ready(u);
    const singles = [0, 1, 2, 3].map((i) => availableDeclarations(t.seats[i].hand, 2, i, null).find((o) => o.count === 1));
    const a = singles.findIndex(Boolean);
    if (a < 0) continue;
    assert.ok(t.act(uid(t, a), { type: 'declare', suit: singles[a].suit, count: 1 }).ok);
    const b = [0, 1, 2, 3].find((i) => i !== a && availableDeclarations(t.seats[i].hand, 2, i, t.declaration).length);
    if (b == null) continue;
    // 和当前一样强的不能反
    if (singles[b]) assert.ok(t.act(uid(t, b), { type: 'declare', suit: singles[b].suit, count: 1 }).error);
    const opt = availableDeclarations(t.seats[b].hand, 2, b, t.declaration)[0];
    assert.ok(t.act(uid(t, b), { type: 'declare', suit: opt.suit, count: opt.count }).ok);
    for (let i = 0; i < 4; i++) if (i !== b) t.act(uid(t, i), { type: 'passBid' });
    assert.equal(t.phase, 'burying');
    assert.equal(t.dealer, b, '第一局亮主的人坐庄');
    assert.equal(t.trump, opt.suit === 'NT' ? null : opt.suit);
    assert.equal(t.seats[b].hand.length, 33);
    assert.ok(t.act(uid(t, b), { type: 'bury', cardIds: t.seats[b].hand.slice(0, 7).map((c) => c.id) }).error);
    assert.ok(t.act(uid(t, (b + 1) % 4), { type: 'bury', cardIds: [] }).error);
    assert.ok(t.act(uid(t, b), { type: 'bury', cardIds: suggestBury(t.seats[b].hand, t.ctx).map((c) => c.id) }).ok);
    assert.equal(t.phase, 'playing');
    assert.equal(t.turn, b);
    assert.equal(t.seats[b].hand.length, 25);
    return;
  }
  assert.fail('没找到合适的种子');
});

test('升级：没人亮主就重新发牌', () => {
  const { t, clock } = setup(3);
  for (let u = 1; u <= 4; u++) t.ready(u);
  const first = t.seats[0].hand.map((c) => c.id).join();
  for (let i = 0; i < 4; i++) t.act(uid(t, i), { type: 'passBid' });
  assert.equal(t.phase, 'bidding');
  assert.notEqual(t.seats[0].hand.map((c) => c.id).join(), first);
  // 时间到也一样
  clock.tick();
  assert.equal(t.phase, 'bidding');
});

/**
 * 随机模拟：亮主阶段随机亮 / 不亮，扣底用建议，出牌时首家随机出一手（单张、对子或拆出的第一手），
 * 跟牌随机用“最小”或“垫分”的合法牌。每局检查：闲家分 + 庄家方分 = 200（加上抠底的翻倍）。
 */
function simulate(seed) {
  const { t, clock, wallet } = setup(seed, { trickShowMs: 10 });
  const rand = seeded(seed * 13 + 1);
  for (let u = 1; u <= 4; u++) t.ready(u);
  let rounds = 0;
  let guard = 0;
  let dealerPts = 0;
  let throws = 0;
  while (t.phase !== 'matchEnd' && guard++ < 200000) {
    if (t.phase === 'bidding') {
      const i = [0, 1, 2, 3].find((k) => !t.bidPassed.has(k));
      const opts = availableDeclarations(t.seats[i].hand, t.level, i, t.declaration);
      if (opts.length && rand() < 0.5) t.act(uid(t, i), { type: 'declare', suit: opts[0].suit, count: opts[0].count });
      else t.act(uid(t, i), { type: 'passBid' });
    } else if (t.phase === 'burying') {
      t.act(uid(t, t.dealer), { type: 'bury', cardIds: suggestBury(t.seats[t.dealer].hand, t.ctx).map((c) => c.id) });
      dealerPts = 0;
    } else if (t.phase === 'playing' && !t.trickDone) {
      const i = t.turn;
      const hand = t.seats[i].hand;
      let cards;
      if (!t.trick.lead) {
        const suit = suitOf(hand[Math.floor(rand() * hand.length)], t.ctx);
        const same = hand.filter((c) => suitOf(c, t.ctx) === suit);
        const comps = decompose(same, t.ctx);
        cards = rand() < 0.15 ? same : comps[Math.floor(rand() * comps.length)].cards; // 偶尔整门甩
        if (cards.length > 1 && rand() < 0.15) throws++;
      } else {
        cards = legalFollow(hand, t.trick.lead, t.ctx, { points: rand() < 0.5 });
      }
      const before = t.trick.plays.length;
      const r = t.act(uid(t, i), { type: 'play', cardIds: cards.map((c) => c.id) });
      assert.ok(r.ok, `${JSON.stringify(r)} seed=${seed}`);
      assert.equal(t.trick.plays.length, before + 1);
      if (t.trickDone && t.trick.winner % 2 === t.dealer % 2) dealerPts += t.trick.points;
    } else if (t.phase === 'roundEnd') {
      const rr = t.roundResult;
      rounds++;
      assert.equal(rr.defenderPoints - rr.kittyBonus + dealerPts + rr.kittyPoints, 200, `分数不守恒 seed=${seed}`);
      clock.tick();
    } else {
      assert.ok(clock.tick(), `卡住了 phase=${t.phase}`);
    }
  }
  assert.equal(t.phase, 'matchEnd', `seed=${seed} 没打完`);
  assert.ok(wallet.balance(1) >= 0);
  return { rounds, throws };
}

test('升级：随机模拟打完整场比赛', () => {
  let rounds = 0;
  for (const seed of [1, 2, 3, 4, 5]) rounds += simulate(seed).rounds;
  assert.ok(rounds >= 10);
});

test('升级：超时托管能把一局打完', () => {
  const { t, clock } = setup(11);
  for (let u = 1; u <= 4; u++) t.ready(u);
  let guard = 0;
  while (t.phase !== 'roundEnd' && guard++ < 5000) {
    // 亮主阶段没人亮：亮第一个能亮的，避免一直重发
    if (t.phase === 'bidding' && !t.declaration) {
      const i = [0, 1, 2, 3].find((k) => availableDeclarations(t.seats[k].hand, t.level, k, null).length);
      if (i != null) {
        const o = availableDeclarations(t.seats[i].hand, t.level, i, null)[0];
        t.act(uid(t, i), { type: 'declare', suit: o.suit, count: o.count });
      }
    }
    assert.ok(clock.tick());
  }
  assert.equal(t.phase, 'roundEnd');
  assert.ok(t.roundResult);
});

test('升级：中途离开扣罚并结束比赛', () => {
  const { t, wallet } = setup(5);
  for (let u = 1; u <= 4; u++) t.ready(u);
  const before = wallet.balance(2);
  t.leave(2);
  assert.equal(wallet.balance(2), before - 300);
  assert.equal(t.phase, 'waiting');
  assert.ok(t.seats.filter(Boolean).every((s) => !s.ready && !s.hand.length));
});

test('升级：首家出牌校验', () => {
  const { t } = setup(21);
  for (let u = 1; u <= 4; u++) t.ready(u);
  const i = [0, 1, 2, 3].find((k) => availableDeclarations(t.seats[k].hand, 2, k, null).length);
  const o = availableDeclarations(t.seats[i].hand, 2, i, null)[0];
  t.act(uid(t, i), { type: 'declare', suit: o.suit, count: o.count });
  for (let k = 0; k < 4; k++) if (k !== i) t.act(uid(t, k), { type: 'passBid' });
  t.act(uid(t, i), { type: 'bury', cardIds: suggestBury(t.seats[i].hand, t.ctx).map((c) => c.id) });
  const hand = t.seats[i].hand;
  // 不同门的牌不能一起出
  const a = hand.find((c) => suitOf(c, t.ctx) !== 'T');
  const b = hand.find((c) => suitOf(c, t.ctx) !== suitOf(a, t.ctx));
  assert.ok(t.act(uid(t, i), { type: 'play', cardIds: [a.id, b.id] }).error);
  // 没轮到的人不能出
  assert.ok(t.act(uid(t, (i + 1) % 4), { type: 'play', cardIds: [t.seats[(i + 1) % 4].hand[0].id] }).error);
  assert.ok(t.act(uid(t, i), { type: 'play', cardIds: [a.id] }).ok);
  assert.equal(analyzeLead([a], t.ctx).kind, 'single');
  assert.equal(sumPoints([]), 0);
});
