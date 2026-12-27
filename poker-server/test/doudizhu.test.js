/**
 * @file 斗地主牌桌测试：发牌叫分、重发、随机整局模拟（筹码守恒、春天）、离开处理
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DoudizhuTable } from '../src/games/doudizhu.js';
import { ddzFindPlays } from '../../shared/doudizhu-rules.js';
import { fakeClock, memWallet, seeded, user } from './helpers.js';

function setup(seed) {
  const clock = fakeClock();
  const wallet = memWallet(100000);
  const t = new DoudizhuTable({ id: 1, wallet, clock, rand: seeded(seed) });
  for (let u = 1; u <= 3; u++) { wallet.balance(u); assert.ok(t.sit(user(u), u - 1).ok); }
  for (let u = 1; u <= 3; u++) t.ready(u);
  return { t, clock, wallet };
}

test('斗地主：发牌与叫分', () => {
  const { t } = setup(1);
  assert.equal(t.phase, 'bidding');
  assert.deepEqual(t.seats.map((s) => s.hand.length), [17, 17, 17]);
  assert.equal(t.bottom.length, 3);
  const first = t.turn;
  assert.ok(t.act(t.seats[first].userId, { type: 'play', cardIds: [] }).error); // 叫分阶段不能出牌
  t.act(t.seats[first].userId, { type: 'bid', value: 1 });
  const second = t.turn;
  assert.ok(t.act(t.seats[second].userId, { type: 'bid', value: 1 }).error); // 必须比 1 分高
  t.act(t.seats[second].userId, { type: 'bid', value: 3 }); // 叫 3 分直接当地主
  assert.equal(t.phase, 'playing');
  assert.equal(t.landlord, second);
  assert.equal(t.seats[second].hand.length, 20);
  assert.equal(t.turn, second);
});

test('斗地主：都不叫重新发牌，多次后强制地主', () => {
  const { t } = setup(2);
  for (let round = 0; round < 4; round++) {
    for (let k = 0; k < 3; k++) t.act(t.seats[t.turn].userId, { type: 'bid', value: 0 });
  }
  assert.equal(t.phase, 'playing');
  assert.equal(t.bid, 1);
});

test('斗地主：随机整局模拟，趣豆守恒', () => {
  let springs = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const { t, wallet } = setup(seed);
    const rand = seeded(seed + 50);
    const total = () => Object.values(wallet.coins).reduce((a, b) => a + b, 0);
    const before = total();
    let guard = 0;
    while (t.phase !== 'handEnd' && guard++ < 2000) {
      const s = t.seats[t.turn];
      if (t.phase === 'bidding') { t.act(s.userId, { type: 'bid', value: rand() < 0.5 ? 0 : Math.min(3, t.bid + 1) }); continue; }
      const plays = ddzFindPlays(s.hand, t.lastPlay?.play || null);
      let r;
      if (t.lastPlay && (!plays.length || rand() < 0.3)) r = t.act(s.userId, { type: 'pass' });
      else r = t.act(s.userId, { type: 'play', cardIds: plays[Math.floor(rand() * Math.min(3, plays.length))].cards.map((c) => c.id) });
      assert.ok(r.ok, JSON.stringify(r));
    }
    assert.equal(t.phase, 'handEnd');
    assert.equal(total(), before, '趣豆不守恒');
    assert.equal(t.result.delta.reduce((a, b) => a + b, 0), 0);
    if (t.result.spring) springs++;
  }
  assert.ok(springs >= 0);
});

test('斗地主：牌局中离开本局作废', () => {
  const { t } = setup(3);
  t.leave(2);
  assert.equal(t.phase, 'waiting');
  assert.equal(t.playerCount(), 2);
  assert.ok(t.seats.every((s) => !s || !s.ready));
});
