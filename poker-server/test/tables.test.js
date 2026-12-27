/**
 * @file 按需加桌与场次测试：启动桌数普通 10 / 中级 6 / 高级 4 / VIP 2、某场次空桌不够时自动加这个场次的桌、
 * 上限、离开后收掉末尾多余的空桌（桌号保持连续）、入座门槛、中高级场放大底分
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby, SPARE_TABLES } from '../src/lobby.js';
import { tierTables, scaleStakes } from '../../shared/tiers.js';
import { fakeClock, memDB } from './helpers.js';

function setup(opts) {
  const db = memDB();
  const lobby = new Lobby({ db, clock: fakeClock(), emitToUser() {}, emitToLobby() {}, ...opts });
  clearTimeout(db.saveTimer); db.saveTimer = null;
  const users = Array.from({ length: 40 }, (_, k) => db.createUser({ username: `u${k}`, nickname: `u${k}`, avatar: 0, coins: 50000, stats: {} }));
  return { db, lobby, users };
}
const ids = (lobby, game) => lobby.tables[game].map((t) => t.id);
const ofTier = (lobby, game, tier) => lobby.tables[game].filter((t) => t.tier === tier);
const empties = (lobby, game, tier = 'normal') => ofTier(lobby, game, tier).filter((t) => t.playerCount() === 0).length;

test('场次：启动桌数普通 10、中级 6、高级 4、VIP 2；放大输赢', () => {
  assert.deepEqual(tierTables(), { normal: 10, mid: 6, high: 4, vip: 2 });
  assert.deepEqual(scaleStakes({ a: 2, b: [1, 2], c: { x: 3 }, d: 'x' }, ['a', 'b', 'c', 'd', 'e'], 10), { a: 20, b: [10, 20], c: { x: 30 }, d: 'x' });
});

test('按需加桌：默认每种游戏普通 10、中级 6、高级 4、VIP 2（桌号依次排），上限 500', () => {
  const { lobby } = setup({});
  assert.equal(lobby.tables.doudizhu.length, 22);
  assert.equal(lobby.maxTables, 500);
  const snap = lobby.lobbySnapshot().tables.slots;
  assert.equal(snap.length, 22);
  assert.deepEqual(snap.map((t) => t.tier), [...Array(10).fill('normal'), ...Array(6).fill('mid'), ...Array(4).fill('high'), 'vip', 'vip']);
});


test('场次：中级场、高级场按倍数放大输赢', () => {
  const { lobby } = setup({ tierTables: { normal: 5, mid: 3, high: 1, vip: 1 } });
  const pick = (game, tier) => ofTier(lobby, game, tier)[0];
  assert.equal(pick('doudizhu', 'mid').cfg.baseCoins, pick('doudizhu', 'normal').cfg.baseCoins * 10);
  assert.equal(pick('holdem', 'high').cfg.bigBlind, pick('holdem', 'normal').cfg.bigBlind * 100);
  assert.equal(pick('holdem', 'high').cfg.maxBuyIn, pick('holdem', 'normal').cfg.maxBuyIn * 100);
  assert.deepEqual(pick('slots', 'mid').cfg.bets, pick('slots', 'normal').cfg.bets.map((b) => b * 10));
  assert.equal(pick('blackjack', 'high').cfg.maxBet, pick('blackjack', 'normal').cfg.maxBet * 100);
  assert.equal(pick('gomoku', 'mid').cfg.stake, pick('gomoku', 'normal').cfg.stake * 10);
  // 和趣豆无关的配置不动
  assert.equal(pick('niuniu', 'high').cfg.grabMs, pick('niuniu', 'normal').cfg.grabMs);
  const st = lobby.tableState(pick('doudizhu', 'high'), 0);
  assert.equal(st.tier, 'high');
});

test('场次：余额不够门槛不能入座（报“趣豆不足”，前端据此弹充值），够了可以', () => {
  const { db, lobby, users } = setup({ tierTables: { normal: 5, mid: 3, high: 1, vip: 1 } });
  const [a, b] = users;
  const mid = ofTier(lobby, 'doudizhu', 'mid')[0];
  const high = ofTier(lobby, 'doudizhu', 'high')[0];
  db.updateUser(a.id, { coins: 99999 });
  const r = lobby.sit(a.id, 'doudizhu', mid.id, 0);
  assert.match(r.error, /趣豆不足/);
  assert.equal(r.tier, 'mid');
  assert.match(lobby.quickJoin(a.id, 'doudizhu', 'mid').error, /趣豆不足/);
  db.updateUser(a.id, { coins: 100000 });
  assert.ok(lobby.sit(a.id, 'doudizhu', mid.id, 0).ok);
  assert.match(lobby.sit(b.id, 'doudizhu', high.id, 0).error, /高级场/);
  db.updateUser(b.id, { coins: 10_000_000 });
  assert.ok(lobby.quickJoin(b.id, 'doudizhu', 'high').ok);
  assert.equal(lobby.userTable.get(b.id).tier, 'high');
});

test('VIP 场：星钻（VIP14）以上且余额 1000 万以上才能进，输赢倍数同高级场；不支持机器人', () => {
  const { db, lobby, users } = setup({ tierTables: { normal: 5, mid: 3, high: 1, vip: 1 } });
  const [a] = users;
  const vip = ofTier(lobby, 'doudizhu', 'vip')[0];
  assert.equal(vip.cfg.baseCoins, ofTier(lobby, 'doudizhu', 'high')[0].cfg.baseCoins);
  db.updateUser(a.id, { coins: 50_000_000, vip: 13 });
  let r = lobby.sit(a.id, 'doudizhu', vip.id, 0);
  assert.match(r.error, /VIP14/);
  assert.doesNotMatch(r.error, /趣豆不足/, '充值也进不去，不弹充值');
  assert.match(lobby.quickJoin(a.id, 'doudizhu', 'vip').error, /VIP14/);
  db.updateUser(a.id, { coins: 9_999_999, vip: 14 });
  assert.match(lobby.sit(a.id, 'doudizhu', vip.id, 0).error, /趣豆不足/);
  db.updateUser(a.id, { coins: 10_000_000 });
  assert.ok(lobby.sit(a.id, 'doudizhu', vip.id, 0).ok);
  assert.match(lobby.fillBots(a.id).error, /不支持机器人/);
  assert.equal(lobby.tableState(vip, a.id).rakePct, 0, 'VIP 场默认免服务费');
});

test('场次：快速开始不指定场次时按余额自动进够得上的最高场次，满了往下一级找', () => {
  const { db, lobby, users } = setup({ tierTables: { normal: 5, mid: 3, high: 1, vip: 1 }, maxTables: 10 });
  const tierOfUser = (u) => lobby.userTable.get(u.id).tier;
  const [a, b, c] = users;
  db.updateUser(a.id, { coins: 99_999 });
  db.updateUser(b.id, { coins: 100_000 });
  db.updateUser(c.id, { coins: 10_000_000 });
  for (const u of [a, b, c]) assert.ok(lobby.quickJoin(u.id, 'slots').ok);
  assert.deepEqual([a, b, c].map(tierOfUser), ['normal', 'mid', 'high']);
  // 已经在自动选中的场次里：原地不动
  const id = lobby.userTable.get(c.id).id;
  assert.equal(lobby.quickJoin(c.id, 'slots').id, id);
  // 高级场幸运7（只有 1 台、到上限不能加）坐满了：高级玩家自动进中级场
  const d = users[3];
  db.updateUser(d.id, { coins: 20_000_000 });
  assert.ok(lobby.quickJoin(d.id, 'slots').ok);
  assert.equal(tierOfUser(d), 'mid');
  // 星钻以上、余额够的优先进 VIP 场；VIP 不够的同样余额只进高级场
  const [e, f] = users.slice(4);
  db.updateUser(e.id, { coins: 10_000_000, vip: 14 });
  db.updateUser(f.id, { coins: 10_000_000, vip: 13 });
  assert.ok(lobby.quickJoin(e.id, 'doudizhu').ok);
  assert.ok(lobby.quickJoin(f.id, 'doudizhu').ok);
  assert.deepEqual([e, f].map(tierOfUser), ['vip', 'high']);
});

test('场次：中级场、高级场不支持机器人；人机对战只在普通场', () => {
  const { db, lobby, users } = setup({ tierTables: { normal: 5, mid: 3, high: 1, vip: 1 } });
  const [a] = users;
  db.updateUser(a.id, { coins: 10_000_000 });
  const high = ofTier(lobby, 'doudizhu', 'high')[0];
  assert.ok(lobby.sit(a.id, 'doudizhu', high.id, 0).ok);
  assert.match(lobby.fillBots(a.id).error, /不支持机器人/);
  assert.equal(lobby.tableState(high, a.id).canBots, false);
  assert.ok(lobby.botGame(a.id, 'doudizhu').ok);
  assert.equal(lobby.userTable.get(a.id).tier, 'normal');
});

test('按需加桌：某场次空桌不够时自动加这个场次的桌，桌号连续；到上限就不再加，快速开始提示没空位', () => {
  const { db, lobby, users } = setup({ tierTables: { normal: 2, mid: 1, high: 1, vip: 1 }, maxTables: 9 }); // 普通 2、中级 1、高级 1、VIP 1
  let k = 0;
  // 幸运7一人一台：普通场依次坐满
  for (; k < 9; k++) {
    const r = lobby.quickJoin(users[k].id, 'slots');
    if (!r.ok) break;
    const n = lobby.tables.slots.length;
    assert.ok(empties(lobby, 'slots') >= Math.min(SPARE_TABLES, 9 - n), '空桌够用');
    assert.deepEqual(ids(lobby, 'slots'), Array.from({ length: n }, (_, i) => i + 1), '桌号连续');
  }
  assert.equal(k, 6, '普通场 2 张基础桌 + 加到上限的 4 张');
  assert.equal(lobby.tables.slots.length, 9, '不超过上限');
  assert.ok(lobby.quickJoin(users[k].id, 'slots').error, '满了');
  db.updateUser(users[k].id, { coins: 200000 });
  assert.ok(lobby.quickJoin(users[k].id, 'slots', 'mid').ok, '中级场还有桌');
  assert.ok(lobby.botGame(users[k + 1].id, 'doudizhu').ok, '其他游戏不受影响');
});

test('按需加桌：离开后收掉末尾多余的空桌，不少于启动桌数，中间有人的桌子不动', () => {
  const { lobby, users } = setup({ tierTables: { normal: 2, mid: 1, high: 1, vip: 1 }, maxTables: 50 });
  for (let k = 0; k < 10; k++) assert.ok(lobby.quickJoin(users[k].id, 'slots').ok);
  assert.equal(ofTier(lobby, 'slots', 'normal').length, 10 + SPARE_TABLES);
  assert.equal(lobby.tables.slots.length, 10 + SPARE_TABLES + 3);
  const before = users.slice(0, 10).map((u) => lobby.userTable.get(u.id).id);
  // 中间的人离开：空桌多了一张，收掉最后一张空桌；有人的桌子都不动
  lobby.leave(users[0].id);
  assert.equal(lobby.tables.slots.length, 10 + SPARE_TABLES + 2);
  assert.equal(empties(lobby, 'slots'), SPARE_TABLES);
  for (let k = 1; k < 10; k++) assert.equal(lobby.userTable.get(users[k].id).id, before[k], '坐着的人桌号不变');
  // 全部离开：收回到启动桌数（普通场基础 2 张，但要留 SPARE_TABLES 张空桌，所以留 3 张）
  for (let k = 1; k < 10; k++) lobby.leave(users[k].id);
  assert.deepEqual(ids(lobby, 'slots'), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(lobby.tables.slots.map((t) => t.tier), ['normal', 'normal', 'mid', 'high', 'vip', 'normal']);
  // 再坐又能加
  for (let k = 0; k < 6; k++) assert.ok(lobby.quickJoin(users[k].id, 'slots').ok);
  assert.equal(ofTier(lobby, 'slots', 'normal').length, 6 + SPARE_TABLES);
});

test('按需加桌：人机对战总能找到空桌，机器人离开后多余的桌子被收掉', () => {
  const { lobby, users } = setup({ tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, maxTables: 20 }); // 每个场次 1 张
  for (let k = 0; k < 6; k++) assert.ok(lobby.botGame(users[k].id, 'guandan').ok, `第 ${k + 1} 桌`);
  assert.equal(ofTier(lobby, 'guandan', 'normal').length, 6 + SPARE_TABLES);
  for (let k = 0; k < 6; k++) lobby.leave(users[k].id);
  // 机器人在下一个计时器里离桌
  while (lobby.tables.guandan.some((t) => t.playerCount() > 0)) assert.ok(lobby.clock.tick());
  assert.equal(ofTier(lobby, 'guandan', 'normal').length, SPARE_TABLES);
});
