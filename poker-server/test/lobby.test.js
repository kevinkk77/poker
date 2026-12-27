/**
 * @file 大厅与账号测试
 *
 * 大厅不依赖 Socket.IO：推送事件被收集到 events 数组中，以便检查发给了谁。
 * 覆盖：密码哈希与令牌、入座/快速开始/换桌（带入与退回趣豆）、
 * 比赛中不能换桌、断线与重连、聊天只发给同桌。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from '../src/lobby.js';
import { hashPassword, verifyPassword, signToken, verifyToken } from '../src/auth.js';
import { fakeClock, memDB } from './helpers.js';

/** 创建临时数据库、5 个用户和一个大厅（每种游戏 10 张桌：普通 1~6、中级 7~9、高级 10），所有用户都已连接 */
function setup() {
  const db = memDB();
  const events = [];
  const clock = fakeClock();
  const lobby = new Lobby({
    db, clock, tierTables: { normal: 5, mid: 3, high: 1, vip: 1 },
    emitToUser: (uid, ev, data) => events.push({ uid, ev, data }),
    emitToLobby: () => {},
  });
  const users = [1, 2, 3, 4, 5].map((n) => db.createUser({ username: `u${n}`, nickname: `用户${n}`, avatar: 0, coins: 10000 }));
  users.forEach((u) => lobby.connect(u.id));
  clearTimeout(db.saveTimer); db.saveTimer = null;
  return { db, lobby, events, users, clock };
}

test('账号：密码与令牌', () => {
  const { salt, hash } = hashPassword('secret123');
  assert.ok(verifyPassword('secret123', salt, hash));
  assert.ok(!verifyPassword('wrong', salt, hash));
  const tk = signToken({ uid: 5 }, 'k');
  assert.equal(verifyToken(tk, 'k').uid, 5);
  assert.equal(verifyToken(tk, 'other'), null);
  assert.equal(verifyToken(tk.slice(0, -2) + 'xx', 'k'), null);
});

test('大厅：入座、快速开始、换桌', async () => {
  const { lobby, db, users } = setup();
  const [a, b] = users;
  assert.ok(lobby.sit(a.id, 'holdem', 1, 0).ok);
  assert.equal(db.getUser(a.id).coins, 8000); // 带入 2000
  const q = lobby.quickJoin(b.id, 'holdem');
  assert.equal(q.id, 1); // 优先进有人的桌
  // 换到掼蛋桌，德州筹码退回
  assert.ok(lobby.sit(a.id, 'guandan', 2, 1).ok);
  assert.equal(db.getUser(a.id).coins, 10000);
  assert.equal(lobby.publicUser(db.getUser(a.id)).table.game, 'guandan');
  const snap = lobby.lobbySnapshot();
  assert.equal(snap.tables.guandan[1].seats[1].userId, a.id);
});

test('大厅：掼蛋比赛中不能去别的桌；断线后托管', () => {
  const { lobby, users, clock } = setup();
  for (let i = 0; i < 4; i++) lobby.sit(users[i].id, 'guandan', 1, i);
  for (let i = 0; i < 4; i++) lobby.ready(users[i].id);
  const t = lobby.getTable('guandan', 1);
  assert.equal(t.phase, 'playing');
  assert.ok(lobby.sit(users[0].id, 'holdem', 1, 0).error);
  assert.ok(lobby.quickJoin(users[4].id, 'guandan').ok); // 第 5 人去了别的桌
  lobby.disconnect(users[1].id);
  assert.equal(t.seats[1].online, false);
  lobby.connect(users[1].id);
  assert.equal(t.seats[1].online, true);
  // 动作走通
  const turnUser = t.seats[t.turn].userId;
  const card = t.seats[t.turn].hand[0];
  assert.ok(lobby.act(turnUser, { type: 'play', cardIds: [card.id] }).ok);
  // 离开会结束比赛
  lobby.leave(users[2].id);
  assert.equal(t.phase, 'waiting');
  while (clock.tick()) {}
});

test('大厅：聊天只发给同桌', () => {
  const { lobby, users, events } = setup();
  lobby.sit(users[0].id, 'holdem', 2, 0);
  lobby.sit(users[1].id, 'holdem', 2, 1);
  events.length = 0;
  lobby.chat(users[0].id, '你好');
  const chats = events.filter((e) => e.ev === 'table:chat');
  assert.deepEqual(chats.map((e) => e.uid).sort(), [users[0].id, users[1].id].sort());
  assert.ok(lobby.chat(users[3].id, 'hi').error);
});

test('大厅推送：概况不含桌子；桌子列表只推有变化的游戏，内容没变不推', async () => {
  const db = memDB();
  const sent = [];
  const lobby = new Lobby({
    db, clock: fakeClock(), tierTables: { normal: 5, mid: 3, high: 1, vip: 1 },
    emitToUser: () => {},
    emitToLobby: (ev, data, room = 'lobby') => sent.push({ ev, data, room }),
  });
  const u = db.createUser({ username: 'w1', nickname: 'w1', avatar: 0, coins: 10000 });
  lobby.connect(u.id);
  lobby.flushLobby();
  const first = sent.splice(0);
  assert.deepEqual(first.map((e) => e.ev), ['lobby:state']);
  assert.equal(first[0].data.tables, undefined);
  assert.ok(first[0].data.games.length > 0);
  // 不带真实人数：没有在线人数，游戏列表里没有在玩人数
  assert.equal(first[0].data.online, undefined);
  assert.ok(first[0].data.games.every((g) => g.players === undefined));
  // 入座德州：只推德州的桌子列表（概况里没有人数，没变化不推）；别的游戏不推
  lobby.sit(u.id, 'holdem', 1, 0);
  lobby.flushLobby();
  const ev = sent.splice(0);
  assert.deepEqual(ev.map((e) => `${e.ev}@${e.room}`), ['lobby:tables@lobby:holdem']);
  assert.equal(ev.find((e) => e.ev === 'lobby:tables').data.tables[0].seats[0].userId, u.id);
  // 大厅看到的昵称是脱敏的（后台的牌桌列表仍是全称）
  assert.equal(lobby.gameTables('holdem')[0].seats[0].name, 'w*');
  assert.equal(lobby.adminTables('holdem')[0].seats[0].name, 'w1');
  // 什么都没变：不推
  lobby.scheduleLobby('holdem');
  clearTimeout(lobby.lobbyTimer); lobby.lobbyTimer = null;
  lobby.flushLobby();
  assert.equal(sent.length, 0);
  assert.equal(lobby.gameTables('nope').length, 0);
});
