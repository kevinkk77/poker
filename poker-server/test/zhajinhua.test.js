/**
 * @file 炸金花牌桌测试：底注、闷 / 明下注、加注、比牌、弃牌、轮数上限、随机整局（趣豆守恒）、中途离开、余额不足旁观
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ZhajinhuaTable } from '../src/games/zhajinhua.js';
import { zjhEvaluate, zjhCompare } from '../../shared/zjh-rules.js';
import { fakeClock, memWallet, seeded, user } from './helpers.js';

function setup(n = 3, seed = 1, coins = 100000, config) {
  const clock = fakeClock();
  const wallet = memWallet(coins);
  const t = new ZhajinhuaTable({ id: 1, wallet, clock, rand: seeded(seed), config });
  for (let u = 1; u <= n; u++) { wallet.balance(u); assert.ok(t.sit(user(u), u - 1).ok); }
  for (let u = 1; u <= n; u++) t.ready(u);
  clock.tick();
  return { t, clock, wallet };
}
const total = (w) => Object.values(w.coins).reduce((a, b) => a + b, 0);
const uidAt = (t, seat) => t.seats[seat].userId;

test('炸金花：开局下底注，庄家下家先行动；闷牌 1 倍、明牌 2 倍', () => {
  const { t, wallet } = setup(3);
  assert.equal(t.phase, 'playing');
  assert.equal(t.pot, 30);
  assert.equal(wallet.coins[1], 100000 - 10);
  assert.equal(t.turn, (t.dealer + 1) % 6 < 3 ? (t.dealer + 1) % 6 : 0);
  const a = t.turn;
  assert.equal(t.stateFor(uidAt(t, a)).seats[a].show, null); // 没看牌看不到自己的牌
  t.act(uidAt(t, a), { type: 'call' });
  assert.equal(t.seats[a].spent, 20);
  const b = t.turn;
  t.act(uidAt(t, b), { type: 'look' });
  assert.equal(t.turn, b); // 看牌不占行动
  assert.equal(t.stateFor(uidAt(t, b)).seats[b].show.cards.length, 3);
  t.act(uidAt(t, b), { type: 'raise', level: 2 }); // 单注 50，明牌付 100
  assert.equal(t.seats[b].spent, 110);
  assert.equal(t.unit, 50);
});

test('炸金花：第 1 轮不能比牌；比牌小的出局，一样大主动比的输', () => {
  const { t } = setup(3, 4);
  const a = t.turn;
  const r = t.act(uidAt(t, a), { type: 'compare', target: (a + 1) % 3 });
  assert.match(r.error, /第 2 轮/);
  // 打完第一轮
  for (let k = 0; k < 3; k++) t.act(uidAt(t, t.turn), { type: 'call' });
  assert.equal(t.round, 2);
  const me = t.turn;
  const target = t.active().find((p) => p !== me);
  const c = zjhCompare(zjhEvaluate(t.seats[me].hand), zjhEvaluate(t.seats[target].hand));
  t.act(uidAt(t, me), { type: 'compare', target });
  const loser = c > 0 ? target : me;
  assert.equal(t.seats[loser].lost, true);
  // 比过的两家互相看得到
  assert.ok(t.stateFor(uidAt(t, me)).seats[target].show);
  assert.ok(t.stateFor(uidAt(t, target)).seats[me].show);
  const third = [0, 1, 2].find((p) => p !== me && p !== target);
  assert.equal(t.stateFor(uidAt(t, third)).seats[me].show, null);
});

test('炸金花：只剩一家赢底池；弃牌可以不在自己回合', () => {
  const { t, wallet } = setup(3, 2);
  const before = total(wallet) + t.pot;
  const notTurn = [0, 1, 2].filter((p) => p !== t.turn);
  t.act(uidAt(t, notTurn[0]), { type: 'fold' });
  t.act(uidAt(t, notTurn[1]), { type: 'fold' });
  assert.equal(t.phase, 'handEnd');
  const w = t.result.winners[0];
  assert.equal(t.result.delta[w], 20);
  assert.equal(total(wallet), before);
  assert.deepEqual(Object.keys(t.result.hands).map(Number), [w]); // 弃牌的不亮
});

test('炸金花：打满轮数系统比牌', () => {
  const { t, wallet } = setup(3, 9, 100000, { maxRounds: 3 });
  const before = total(wallet) + t.pot;
  let guard = 0;
  while (t.phase === 'playing' && guard++ < 50) t.act(uidAt(t, t.turn), { type: 'call' });
  assert.equal(t.phase, 'handEnd');
  assert.equal(t.result.showdown, true);
  assert.equal(guard, 9);
  assert.equal(total(wallet), before);
});

test('炸金花：超时弃牌；中途离开算弃牌', () => {
  const { t, clock } = setup(3, 6);
  const a = t.turn;
  clock.tick();
  assert.equal(t.seats[a].folded, true);
  const b = t.turn;
  t.leave(uidAt(t, b));
  assert.equal(t.phase, 'handEnd');
  assert.equal(t.seats[b], null); // 结算后清掉幽灵座位
});

test('炸金花：随机整局，趣豆守恒、不出现负数', () => {
  for (let seed = 1; seed <= 80; seed++) {
    const { t, wallet } = setup(2 + (seed % 5), seed, 600);
    const rand = seeded(seed + 100);
    const before = total(wallet) + t.pot;
    let guard = 0;
    while (t.phase === 'playing' && guard++ < 500) {
      const i = t.turn;
      const uid = uidAt(t, i);
      if (rand() < 0.2 && !t.seats[i].seen) t.act(uid, { type: 'look' });
      const L = t.legalFor(i);
      const x = rand();
      let r;
      if (L.canCompare && L.targets.length && (x < 0.25 || !L.canCall)) r = t.act(uid, { type: 'compare', target: L.targets[0] });
      else if (L.raises.length && x < 0.4) r = t.act(uid, { type: 'raise', level: L.raises[0].level });
      else if (L.canCall && x < 0.9) r = t.act(uid, { type: 'call' });
      else r = t.act(uid, { type: 'fold' });
      assert.ok(r.ok, JSON.stringify(r));
    }
    assert.equal(t.phase, 'handEnd');
    assert.equal(total(wallet), before);
    for (const v of Object.values(wallet.coins)) assert.ok(v >= 0);
  }
});

test('炸金花：趣豆不足最低要求的不能参加', () => {
  const clock = fakeClock();
  const wallet = memWallet(1000);
  const t = new ZhajinhuaTable({ id: 1, wallet, clock, rand: seeded(1) });
  wallet.coins[3] = 100;
  for (let u = 1; u <= 3; u++) { t.sit(user(u), u - 1); t.ready(u); }
  clock.tick();
  assert.deepEqual(t.players, [0, 1]);
});
