/**
 * @file 关服 / 崩溃时押在牌桌上的趣豆
 *
 * 德州的筹码、其他游戏本局已扣的趣豆在内存里，关服（SIGTERM）时 Lobby.shutdown 本局作废全部退回；
 * 进程被 kill -9、崩溃时来不及退，靠用户字段 held 在下次启动时 refundHeld 补退。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from '../src/lobby.js';
import { fakeClock, memDB } from './helpers.js';

function setup(db = memDB()) {
  const events = [];
  const clock = fakeClock();
  const lobby = new Lobby({
    db, clock, tierTables: { normal: 5, mid: 3, high: 1, vip: 1 },
    emitToUser: (uid, ev, data) => events.push({ uid, ev, data }),
    emitToLobby: () => {},
  });
  return { db, lobby, events, clock };
}

function users(db, n = 3) {
  return Array.from({ length: n }, (_, i) => db.createUser({ username: `s${i}`, nickname: `玩家${i}`, avatar: 0, coins: 10000 }));
}

/** 德州两人入座并开局（盲注已下） */
function holdemHand(env, us) {
  const { lobby, clock } = env;
  us.forEach((u) => lobby.connect(u.id));
  us.forEach((u, i) => assert.ok(lobby.sit(u.id, 'holdem', 1, i).ok));
  clock.tick(10_000);
  const t = lobby.getTable('holdem', 1);
  assert.equal(t.phase, 'preflop');
  return t;
}

test('关服：德州一手牌进行中，筹码和盲注全部退回；held 记着押桌数', () => {
  const env = setup();
  const us = users(env.db, 2);
  const t = holdemHand(env, us);
  // 押桌数 = 带入的 2000（盲注在底池里，本手没结算，算回去）
  for (const u of us) assert.deepEqual(env.db.getUser(u.id).held, { [t.key]: 2000 });
  const r = env.lobby.shutdown();
  assert.equal(r.users, 2);
  for (const u of us) {
    const x = env.db.getUser(u.id);
    assert.equal(x.coins, 10000);
    assert.equal(x.held, undefined);
    assert.ok(env.db.data.coinLog[u.id].some((e) => e.kind === 'refund' && e.delta === 2000));
  }
  assert.ok(env.events.some((e) => e.ev === 'table:closed' && e.data.refund === 2000));
  // 关服后不能再入座、操作；断线也不再离桌（不会再退一次）
  assert.match(env.lobby.sit(us[0].id, 'holdem', 2, 0).error, /维护/);
  env.lobby.disconnect(us[0].id);
  env.lobby.leave(us[1].id);
  for (const u of us) assert.equal(env.db.getUser(u.id).coins, 10000);
});

test('崩溃：没来得及关服，下次启动按 held 补退', () => {
  const env = setup();
  const us = users(env.db, 2);
  holdemHand(env, us);
  for (const u of us) assert.equal(env.db.getUser(u.id).coins, 8000);
  // 模拟进程直接死掉：同一个库再起一个大厅
  const again = setup(env.db);
  assert.equal(again.lobby.refundHeld(), 2);
  for (const u of us) {
    assert.equal(env.db.getUser(u.id).coins, 10000);
    assert.equal(env.db.getUser(u.id).held, undefined);
  }
  assert.equal(again.lobby.refundHeld(), 0); // 只退一次
});

test('德州一手结束（含服务费）后 held 等于桌上筹码，离桌后清空', () => {
  const env = setup();
  const us = users(env.db, 2);
  const t = holdemHand(env, us);
  // 当前行动者弃牌，这手结束
  const cur = t.seats[t.turn].userId;
  assert.ok(env.lobby.act(cur, { type: 'fold' }).ok);
  assert.equal(t.phase, 'showdown');
  for (const u of us) {
    const s = t.seats[t.seatOf(u.id)];
    assert.equal(env.db.getUser(u.id).held[t.key], s.stack);
  }
  for (const u of us) env.lobby.leave(u.id);
  const total = us.reduce((a, u) => a + env.db.getUser(u.id).coins, 0);
  assert.equal(total, 20000 - (env.db.data.history[us[0].id].concat(env.db.data.history[us[1].id]).reduce((a, h) => a + (h.rake || 0), 0)));
  for (const u of us) assert.equal(env.db.getUser(u.id).held, undefined);
});

test('关服：炸金花本局已下的底注退回', () => {
  const env = setup();
  const us = users(env.db, 2);
  us.forEach((u) => env.lobby.connect(u.id));
  us.forEach((u, i) => assert.ok(env.lobby.sit(u.id, 'zhajinhua', 1, i).ok));
  us.forEach((u) => env.lobby.ready(u.id));
  env.clock.tick(2000);
  const t = env.lobby.getTable('zhajinhua', 1);
  assert.ok(t.isPlaying());
  for (const u of us) assert.ok(env.db.getUser(u.id).coins < 10000);
  env.lobby.shutdown();
  for (const u of us) {
    assert.equal(env.db.getUser(u.id).coins, 10000);
    assert.equal(env.db.getUser(u.id).held, undefined);
  }
});

test('人机对战不记押桌（德州按带入退）', () => {
  const env = setup();
  const [u] = users(env.db, 1);
  env.lobby.connect(u.id);
  assert.ok(env.lobby.sit(u.id, 'holdem', 1, 0).ok);
  assert.ok(env.lobby.fillBots(u.id).ok);
  const t = env.lobby.getTable('holdem', 1);
  assert.ok(t.practice);
  env.clock.tick(10_000);
  assert.deepEqual(env.db.getUser(u.id).held, { [t.key]: 2000 });
  env.lobby.shutdown();
  assert.equal(env.db.getUser(u.id).coins, 10000);
});
