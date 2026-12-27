/**
 * @file 托管测试：真人点托管后由机器人逻辑代打（不用等超时），取消后恢复手动；不支持托管的游戏报错
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from '../src/lobby.js';
import { fakeClock, seeded, memDB } from './helpers.js';

function setup(game, n) {
  const db = memDB();
  const clock = fakeClock();
  const lobby = new Lobby({ db, clock, tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser: () => {}, emitToLobby: () => {}, botOptions: { rand: seeded(5) } });
  const users = Array.from({ length: n }, (_, k) => db.createUser({ username: `u${k}`, nickname: `用户${k}`, avatar: 0, coins: 100000, stats: {} }));
  clearTimeout(db.saveTimer); db.saveTimer = null;
  for (const [k, u] of users.entries()) {
    lobby.connect(u.id);
    assert.ok(lobby.sit(u.id, game, 1, k).ok);
  }
  return { lobby, clock, users, t: lobby.getTable(game, 1) };
}

test('托管：斗地主托管的玩家由机器人逻辑代打，不用等超时；取消后恢复手动', () => {
  const { lobby, clock, users, t } = setup('doudizhu', 3);
  for (const u of users) lobby.ready(u.id);
  assert.equal(t.phase, 'bidding');
  const me = users[0].id;
  const seat = t.seatOf(me);
  assert.ok(lobby.setAuto(me, true).ok);
  assert.deepEqual(lobby.tableState(t, me).auto, [true, false, false]);
  assert.equal(lobby.tableState(t, me).trustee, true);

  // 打到这一局结束：每次轮到托管的玩家，都在机器人思考时间（≤ 1.8 秒）内行动
  let mine = 0;
  let guard = 0;
  while (t.phase !== 'handEnd' && guard++ < 5000) {
    const before = clock.now();
    const myTurn = t.turn === seat && (t.phase === 'bidding' || t.phase === 'playing');
    const hand = t.seats[seat].hand.length;
    const turn = t.turn;
    assert.ok(clock.tick());
    if (myTurn && t.turn !== turn) {
      mine++;
      assert.ok(clock.now() - before <= 1800, `托管行动太慢：${clock.now() - before}ms`);
      assert.ok(t.phase !== 'playing' || t.seats[seat].hand.length <= hand);
    }
  }
  assert.equal(t.phase, 'handEnd');
  assert.ok(mine > 0, '托管的玩家应该行动过');

  // 取消托管：轮到我时要等满出牌时限（超时托管）才会动
  assert.ok(lobby.setAuto(me, false).ok);
  assert.equal(lobby.tableState(t, me).auto[seat], false);
  for (const u of users) lobby.ready(u.id); // 进入下一局
  guard = 0;
  while (!(t.phase === 'bidding' && t.turn === seat) && guard++ < 100) assert.ok(clock.tick());
  const start = clock.now();
  assert.ok(clock.tick());
  assert.ok(clock.now() - start >= t.cfg.bidMs - 1, '没托管时不应被机器人代打');
});

test('托管：不支持托管的游戏、不在桌上时报错；离桌后托管状态清除', () => {
  const { lobby, users, t } = setup('blackjack', 1);
  assert.ok(lobby.setAuto(users[0].id, true).error);
  assert.equal(lobby.tableState(t, users[0].id).trustee, false);
  assert.ok(lobby.setAuto(99999, true).error);

  const g = setup('guandan', 4);
  assert.ok(g.lobby.setAuto(g.users[1].id, true).ok);
  g.lobby.leave(g.users[1].id);
  assert.ok(g.lobby.sit(g.users[1].id, 'guandan', 1, 1).ok);
  assert.equal(g.lobby.tableState(g.t, g.users[1].id).auto[1], false);
  // 托管的真人在等待阶段不会被自动准备
  assert.ok(g.lobby.setAuto(g.users[1].id, true).ok);
  assert.equal(g.t.seats[1].ready, false);
});

test('托管：掼蛋四人全部托管能把一局打完', () => {
  const { lobby, clock, users, t } = setup('guandan', 4);
  for (const u of users) lobby.ready(u.id);
  for (const u of users) lobby.setAuto(u.id, true);
  let guard = 0;
  while (t.phase === 'playing' && guard++ < 5000) assert.ok(clock.tick());
  assert.ok(['roundEnd', 'matchEnd'].includes(t.phase), t.phase);
  assert.ok(clock.now() < 400 * 1800, '全程由托管代打，不应靠超时');
});
