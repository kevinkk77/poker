/**
 * @file 每日福利：连续打卡递增（100 → 300，第 8 天从头算，断签从头算）、当天不能重复领；
 * 每日任务进度（真人 / 人机 / 和平台对赌的不算）、领取（要绑定邮箱、只能领一次、第二天重置）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from '../src/lobby.js';
import { checkin, claimTask } from '../src/checkin.js';
import { checkinDay } from '../../shared/currency.js';
import { CHECKIN_REWARDS, checkinState, taskProgress } from '../../shared/daily.js';
import { fakeClock, memDB } from './helpers.js';

const DAY = 86400e3;

function setup() {
  const db = memDB();
  const lobby = new Lobby({ db, clock: fakeClock(), tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser() {}, emitToLobby() {} });
  const u = db.createUser({ username: 'alice', nickname: 'A', avatar: 0, coins: 0, stats: {}, email: 'a@x.com', emailVerified: true });
  return { db, lobby, u, deps: { db, lobby }, coins: () => db.getUser(u.id).coins };
}

test('连续打卡：奖励逐天递增，第 8 天从头算；同一天不能重复；断签从头算', () => {
  const { deps, u, db, coins } = setup();
  const t0 = Date.UTC(2026, 11, 3, 15, 30); // 北京时间 12 月 3 日 23:30
  assert.equal(checkinDay(t0), '2026-12-03');
  assert.deepEqual(CHECKIN_REWARDS, [100, 120, 150, 180, 220, 260, 300]);
  let total = 0;
  for (let d = 0; d < 8; d++) {
    const r = checkin(deps, u.id, t0 + d * DAY);
    assert.equal(r.streak, d + 1);
    assert.equal(r.amount, CHECKIN_REWARDS[d % 7]);
    total += r.amount;
    if (d === 0) assert.match(checkin(deps, u.id, t0 + 10 * 60e3).error, /已经打过卡/);
  }
  assert.equal(coins(), total);
  assert.equal(db.getUser(u.id).checkinDays, 8);
  // 打卡状态：今天打过了
  assert.deepEqual(checkinState(db.getUser(u.id), t0 + 7 * DAY), { done: true, streak: 8, next: 9, base: 100, bonus: 0, reward: 100 });
  // 断一天：从头算
  const r = checkin(deps, u.id, t0 + 9 * DAY);
  assert.equal(r.streak, 1);
  assert.equal(r.amount, 100);
  // 北京时间过 0 点就是新的一天
  assert.equal(checkin(deps, u.id, t0 + 9 * DAY + 31 * 60e3).streak, 2);
});

test('每日任务：对局记进度；和平台对赌的不算；领取要绑定邮箱、只能领一次；第二天重置', () => {
  const { deps, u, db, lobby, coins } = setup();
  db.updateUser(u.id, { emailVerified: false });
  const w = lobby.wallet;
  w.stat(u.id, 'doudizhu', true, { delta: 10 });
  w.stat(u.id, 'doudizhu', false, { delta: -10 });
  w.stat(u.id, 'blackjack', true, { delta: 100 }); // 不算
  w.stat(u.id, 'gomoku', true, { practice: true });
  const p = Object.fromEntries(taskProgress(db.getUser(u.id).tasks).map((t) => [t.id, [t.progress, t.done]]));
  assert.deepEqual(p, { real3: [2, false], win1: [1, true], bot3: [1, false], games2: [2, true] });
  assert.match(claimTask(deps, u.id, 'win1').error, /绑定邮箱/);
  db.updateUser(u.id, { emailVerified: true, email: 'a@x.com' });
  assert.match(claimTask(deps, u.id, 'real3').error, /还没完成/);
  assert.match(claimTask(deps, u.id, 'nope').error, /不存在/);
  assert.equal(claimTask(deps, u.id, 'win1').amount, 100);
  assert.match(claimTask(deps, u.id, 'win1').error, /领过了/);
  assert.equal(claimTask(deps, u.id, 'games2').amount, 50);
  assert.equal(coins(), 150);
  // 领过之后再打，进度照常记，已领的不丢
  w.stat(u.id, 'mahjong', false, { delta: -5 });
  const after = taskProgress(db.getUser(u.id).tasks);
  assert.ok(after.find((t) => t.id === 'win1').claimed);
  assert.ok(after.find((t) => t.id === 'real3').done);
  // 第二天：进度清零
  assert.ok(taskProgress(db.getUser(u.id).tasks, Date.now() + DAY).every((t) => t.progress === 0 && !t.claimed));
  assert.match(claimTask(deps, u.id, 'real3', Date.now() + DAY).error, /还没完成/);
});

test('没绑定邮箱不能打卡', () => {
  const { deps, u, db, coins } = setup();
  db.updateUser(u.id, { emailVerified: false });
  assert.match(checkin(deps, u.id).error, /绑定邮箱/);
  assert.equal(coins(), 0);
  assert.equal(db.getUser(u.id).lastCheckin, undefined);
});
