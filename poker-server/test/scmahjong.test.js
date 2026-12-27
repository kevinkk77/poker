/**
 * @file 四川麻将测试：108 张、换三张、定缺、必须先打缺门、不能吃、番型、血战到底、刮风下雨即时结算、整局守恒
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SichuanMahjongTable, scScore, makeScTiles } from '../src/games/scmahjong.js';
import { decideMahjong } from '../src/bots/mahjong-bot.js';
import { fakeClock, memWallet, seeded, user } from './helpers.js';

let uid = 30000;
const ts = (str) => str.split(' ').flatMap((tok) => {
  const suit = tok.at(-1);
  return [...tok.slice(0, -1)].map((d) => ({ id: uid++, suit, rank: Number(d) }));
});

function setup(seed = 1) {
  const clock = fakeClock();
  const wallet = memWallet(1e6);
  const t = new SichuanMahjongTable({ id: 1, wallet, clock, rand: seeded(seed) });
  for (let u = 1; u <= 4; u++) { wallet.balance(u); t.sit(user(u), u - 1); }
  for (let u = 1; u <= 4; u++) t.ready(u);
  return { t, clock, wallet };
}

test('四川麻将：番型', () => {
  assert.equal(makeScTiles().length, 108);
  const f = (hand, melds = [], info = {}) => scScore(ts(hand), melds, info);
  assert.equal(f('123m 456m 789p 234s 55s').fan, 0); // 平胡
  assert.equal(f('111m 222m 333p 444s 55s').fan, 1); // 对对胡
  assert.equal(f('123m 456m 789m 234m 55m').fan, 2); // 清一色
  assert.equal(f('11m 22m 33p 44p 55s 66s 77s').fan, 2); // 七对
  assert.equal(f('1111m 22m 33p 44p 55s 66s').fan, 3); // 龙七对
  assert.equal(f('11m 22m 33m 44m 55m 66m 77m').fan, 4); // 清七对
  const r = f('1123m 4567m 789p 55s', [], { selfDraw: true, afterKong: true }); // 根？没有 → 平胡 + 杠上开花
  assert.deepEqual(r.fans.map((x) => x.name), ['杠上开花', '自摸（加底）']);
});

test('四川麻将：换三张 → 定缺 → 庄家出牌；有缺门必须先打缺门，不能吃', () => {
  const { t } = setup(2);
  assert.equal(t.step, 'swap');
  assert.equal(t.wall.length, 108 - 53);
  const before = t.seats.map((s) => s.hand.length);
  assert.deepEqual(before.reduce((a, b) => a + b), 53);
  // 不同花色不能换
  const s0 = t.seats[0];
  const mixed = [s0.hand.find((x) => x.suit === 'm'), s0.hand.find((x) => x.suit === 'p'), s0.hand.find((x) => x.suit === 's')].filter(Boolean);
  if (mixed.length === 3) assert.ok(t.act(1, { type: 'swap', tileIds: mixed.map((x) => x.id) }).error);
  for (let u = 1; u <= 4; u++) {
    const st = t.stateFor(u);
    assert.ok(st.options.swap);
    assert.ok(t.act(u, { type: 'swap', tileIds: st.options.suggest }).ok);
  }
  assert.equal(t.step, 'que');
  assert.ok([1, 2, 3].includes(t.swapDir));
  assert.deepEqual(t.seats.map((s) => s.hand.length), before);
  // 定缺之前，别人的缺门看不到
  t.act(1, { type: 'que', suit: 'm' });
  assert.equal(t.stateFor(2).seats[0].que, null);
  assert.equal(t.stateFor(1).seats[0].que, 'm');
  for (let u = 2; u <= 4; u++) t.act(u, { type: 'que', suit: t.stateFor(u).options.suggest });
  assert.equal(t.step, 'discard');
  assert.equal(t.turn, t.dealer);
  assert.equal(t.stateFor(2).seats[0].que, 'm');
  // 庄家手里有缺门时打别的花色：不行
  const d = t.seats[t.dealer];
  const queTile = d.hand.find((x) => x.suit === d.que);
  const other = d.hand.find((x) => x.suit !== d.que);
  if (queTile && other) {
    assert.ok(t.act(d.userId, { type: 'discard', tileId: other.id }).error);
    assert.ok(t.act(d.userId, { type: 'discard', tileId: queTile.id }).ok);
  }
  // 整局不会出现吃
  for (let k = 0; k < 2000 && t.phase === 'playing'; k++) {
    for (const s of t.seats) {
      const st = t.stateFor(s.userId);
      if (st.options?.claim) assert.deepEqual(st.options.chows, []);
      const a = decideMahjong(st);
      if (a) { t.act(s.userId, a); break; }
    }
  }
});

test('四川麻将：杠立即结算（暗杠其他未胡的人每人 2 份）', () => {
  const { t, wallet } = setup(3);
  // 直接构造：跳过换三张、定缺
  t.step = 'discard';
  t.seats.forEach((s, i) => { s.que = 'p'; s.swapOut = []; });
  t.turn = 0;
  t.seats[0].hand = ts('1111m 234m 567s 99s 8s');
  t.drawn = t.seats[0].hand[0];
  t.seats[3].won = { order: 1 }; // 3 号已经胡了，不用付
  const id = t.seats[0].hand[0].id;
  assert.ok(t.act(1, { type: 'kong', tileId: id }).ok, '暗杠');
  assert.equal(wallet.balance(1), 1e6 + 40);
  assert.equal(wallet.balance(2), 1e6 - 20);
  assert.equal(wallet.balance(4), 1e6);
  assert.deepEqual(t.seats.map((s) => s.net), [40, -20, -20, 0]);
});

test('四川麻将：血战到底——有人胡了其余人接着打，最多三家胡；整局输赢守恒', () => {
  for (const seed of [4, 5, 6, 7, 8]) {
    const { t, clock, wallet } = setup(seed);
    let guard = 0;
    while (t.phase === 'playing' && guard++ < 5000) {
      let acted = false;
      for (const s of t.seats) {
        const st = t.stateFor(s.userId);
        const a = decideMahjong(st);
        if (a) { const r = t.act(s.userId, a); assert.ok(!r.error, `${JSON.stringify(a)} ${r.error}`); acted = true; break; }
      }
      if (!acted) assert.ok(clock.tick());
    }
    assert.equal(t.phase, 'handEnd');
    const r = t.result;
    assert.ok(r.winOrder.length <= 3);
    assert.ok(r.winOrder.length === 3 || t.wall.length === 0);
    const sum = [1, 2, 3, 4].reduce((a, u) => a + wallet.balance(u) - 1e6, 0);
    assert.equal(sum, 0);
    assert.deepEqual(r.delta, [1, 2, 3, 4].map((u) => wallet.balance(u) - 1e6));
  }
});
