/**
 * @file 幸运7牌桌测试：押注校验、冷却时间、账目、长期返还率接近理论值
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SlotsTable } from '../src/games/slots.js';
import { fakeClock, memWallet, seeded, user } from './helpers.js';

test('幸运7：押注校验与账目', () => {
  const clock = fakeClock();
  const wallet = memWallet(1000);
  const t = new SlotsTable({ id: 1, wallet, clock, rand: seeded(1) });
  assert.ok(t.sit(user(1), 0).ok);
  assert.ok(t.sit(user(2), 0).error); // 一台机器一个人
  assert.ok(t.act(1, { type: 'spin', bet: 77 }).error);
  assert.ok(t.act(1, { type: 'spin', bet: 2500 }).error); // 余额不足
  const r = t.act(1, { type: 'spin', bet: 100 });
  assert.ok(r.ok);
  assert.equal(wallet.coins[1], 1000 - 100 + r.total);
  assert.ok(t.act(1, { type: 'spin', bet: 100 }).error); // 转轴还没停
  clock.setTimeout(() => {}, 1200); clock.tick();
  assert.ok(t.act(1, { type: 'spin', bet: 100 }).ok);
  assert.equal(t.stateFor(1).session.spins, 2);
});

test('幸运7：两次转动最短间隔 600 毫秒（只防脚本连发）；前端自动转约 1.65 秒一次，网络抖动几百毫秒也不会被拒', () => {
  const clock = fakeClock();
  const t = new SlotsTable({ id: 1, wallet: memWallet(100000), clock, rand: seeded(2) });
  t.sit(user(1), 0);
  assert.ok(t.act(1, { type: 'spin', bet: 100 }).ok);
  clock.setTimeout(() => {}, 500); clock.tick();
  assert.match(t.act(1, { type: 'spin', bet: 100 }).error, /太快/);
  clock.setTimeout(() => {}, 100); clock.tick(); // 距上次 600 毫秒
  assert.ok(t.act(1, { type: 'spin', bet: 100 }).ok);
  // 模拟自动转：前端 1650 毫秒发一次，但上一个请求晚到 900 毫秒、这一个准时 → 服务端看到的间隔是 750 毫秒，仍然放行
  clock.setTimeout(() => {}, 750); clock.tick();
  assert.ok(t.act(1, { type: 'spin', bet: 100 }).ok);
});

test('幸运7：20 万次转动，返还率接近 96.4%', () => {
  const clock = fakeClock();
  const wallet = memWallet(1e12);
  const t = new SlotsTable({ id: 1, wallet, clock, rand: seeded(7) });
  t.sit(user(1), 0);
  const n = 200000;
  for (let i = 0; i < n; i++) {
    clock.setTimeout(() => {}, 1200); clock.tick();
    t.act(1, { type: 'spin', bet: 100 });
  }
  const rtp = t.session.won / t.session.bet;
  console.log(`  幸运7 20 万次：返还率 ${(rtp * 100).toFixed(2)}%`);
  assert.ok(Math.abs(rtp - 0.9642) < 0.02, `返还率 ${rtp}`);
});
