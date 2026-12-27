/**
 * @file 牛牛牌桌测试：准备开局、抢庄定庄、下注、亮牌结算（趣豆守恒、庄家不够赔按比例）、中途离开、旁观
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NiuniuTable } from '../src/games/niuniu.js';
import { nnAmount } from '../../shared/niuniu-rules.js';
import { fakeClock, memWallet, seeded, user } from './helpers.js';

function setup(n = 3, seed = 1, coins = 100000) {
  const clock = fakeClock();
  const wallet = memWallet(coins);
  const t = new NiuniuTable({ id: 1, wallet, clock, rand: seeded(seed) });
  for (let u = 1; u <= n; u++) { wallet.balance(u); assert.ok(t.sit(user(u), u - 1).ok); }
  return { t, clock, wallet };
}
const total = (w) => Object.values(w.coins).reduce((a, b) => a + b, 0);

test('牛牛：都准备后开局，先看 4 张', () => {
  const { t, clock } = setup(3);
  t.ready(1);
  assert.equal(t.timer, null); // 1 人准备不开
  t.ready(2);
  assert.ok(t.timer); // 2 人准备：10 秒后开（还有人没准备）
  t.ready(3);
  clock.tick(); // 都准备了：1 秒后开局
  assert.equal(t.phase, 'grab');
  assert.deepEqual(t.players, [0, 1, 2]);
  const st = t.stateFor(1);
  assert.equal(st.hand.length, 4);
  assert.equal(st.seats[1].cards, null);
});

test('牛牛：抢庄最高的当庄，闲家下注后亮牌结算', () => {
  const { t, clock, wallet } = setup(3, 7);
  for (let u = 1; u <= 3; u++) t.ready(u);
  clock.tick();
  const before = total(wallet);
  t.act(1, { type: 'grab', value: 1 });
  t.act(2, { type: 'grab', value: 3 });
  assert.equal(t.phase, 'grab');
  t.act(3, { type: 'grab', value: 0 });
  assert.equal(t.phase, 'bet');
  assert.equal(t.banker, 1);
  assert.ok(t.act(2, { type: 'bet', value: 2 }).error); // 庄家不下注
  t.act(1, { type: 'bet', value: 2 });
  t.act(3, { type: 'bet', value: 5 });
  assert.equal(t.phase, 'handEnd');
  const B = t.seats[1];
  for (const p of [0, 2]) {
    const s = t.seats[p];
    assert.equal(t.result.delta[p], nnAmount(20, 3, s.bet, s.eval, B.eval));
  }
  assert.equal(t.result.delta[1], -(t.result.delta[0] + t.result.delta[2]));
  assert.equal(total(wallet), before);
  const st = t.stateFor(1);
  assert.equal(st.hand.length, 5);
  assert.equal(st.seats[2].cards.length, 5);
});

test('牛牛：超时按不抢、1 倍处理；都不抢随机当庄 1 倍', () => {
  const { t, clock } = setup(2, 3);
  t.ready(1); t.ready(2);
  clock.tick();
  clock.tick(); // 抢庄超时
  assert.equal(t.phase, 'bet');
  assert.equal(t.bankerGrab, 1);
  clock.tick(); // 下注超时
  assert.equal(t.phase, 'handEnd');
  const p = t.banker === 0 ? 1 : 0;
  assert.equal(t.seats[p].bet, 1);
});

test('牛牛：庄家不够赔时按比例赔，趣豆守恒、不出现负数', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { t, clock, wallet } = setup(5, seed, 3000);
    wallet.coins[1] = 50; // 1 号很穷
    for (let u = 1; u <= 5; u++) t.ready(u);
    clock.tick();
    const before = total(wallet);
    t.act(1, { type: 'grab', value: 4 }); // 穷人抢庄
    for (let u = 2; u <= 5; u++) t.act(u, { type: 'grab', value: 0 });
    for (let u = 2; u <= 5; u++) t.act(u, { type: 'bet', value: 5 });
    assert.equal(t.phase, 'handEnd');
    assert.equal(total(wallet), before);
    for (const v of Object.values(wallet.coins)) assert.ok(v >= 0);
  }
});

test('牛牛：中途离开照常结算，结算后座位清掉；不准备的旁观', () => {
  const { t, clock, wallet } = setup(3, 5);
  t.ready(1); t.ready(2); // 3 号不准备
  clock.tick(); // 10 秒后带已准备的开局
  assert.deepEqual(t.players, [0, 1]);
  assert.ok(t.act(3, { type: 'grab', value: 1 }).error);
  assert.ok(t.sit(user(4), 3).error); // 进行中不能入座
  const before = total(wallet);
  t.leave(2);
  assert.equal(t.seatOf(2), -1);
  t.act(1, { type: 'grab', value: 2 });
  assert.equal(t.phase, 'bet');
  if (t.banker === 0) clock.tick(); else t.act(1, { type: 'bet', value: 1 });
  assert.equal(t.phase, 'handEnd');
  assert.equal(total(wallet), before);
  assert.equal(t.seats[1], null);
  // 下一局：3 号（在座）和 1 号一起
  clock.tick();
  assert.equal(t.phase, 'grab');
  assert.deepEqual(t.players, [0, 2]);
});
