/**
 * @file 内部接口测试（给 poker-admin 用）：密钥校验、实时状态、封禁、玩家详情、调整趣豆、重置密码、
 *       游戏上下架、解散牌桌、公告
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { Lobby } from '../src/lobby.js';
import { createInternalRouter, idempotent } from '../src/internal-api.js';
import { NoticeService } from '../src/notices.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeClock, memDB } from './helpers.js';

/**
 * 起一个只挂内部接口的 HTTP 服务，测试结束时自动关闭（断言失败也会关，不会卡住）。
 * @param {import('node:test').TestContext} t
 * @param {string|null} key INTERNAL_API_KEY；null 表示没配置
 */
async function setup(t, key, { logDir = null } = {}) {
  const db = memDB();
  const lobby = new Lobby({ db, clock: fakeClock(), tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser() {}, emitToLobby() {} });
  const kicked = [];
  const sent = [];
  const app = express();
  app.use(express.json());
  const notices = new NoticeService({ db, lobby, emit: (ev, d) => sent.push([ev, d]) });
  app.use('/internal', createInternalRouter({ key: key ?? undefined, db, lobby, notices, logDir, kick: (uid) => kicked.push(uid) }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => { server.closeAllConnections(); server.close(); clearTimeout(db.saveTimer); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, p, { body, k = key, op = null } = {}) => fetch(base + p, {
    method, headers: { 'content-type': 'application/json', ...(k != null ? { 'x-internal-key': k } : {}), ...(op ? { 'x-op-id': op } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = async (method, p, body) => { const r = await call(method, p, { body }); return { status: r.status, ...(await r.json()) }; };
  return { call, json, db, lobby, kicked, sent };
}

test('内部接口：密钥不对 401；没配置密钥时整个关闭 404', async (t) => {
  const s = await setup(t, 'k3y');
  assert.equal((await s.call('GET', '/internal/live', { k: 'wrong' })).status, 401);
  assert.equal((await s.call('GET', '/internal/live', { k: null })).status, 401);
  assert.equal((await s.call('GET', '/internal/live')).status, 200);
  const off = await setup(t, null);
  assert.equal((await off.call('GET', '/internal/live', { k: 'x' })).status, 404);
});

test('内部接口：实时状态 + 封禁后离桌、踢下线；解封', async (t) => {
  const s = await setup(t, 'k3y');
  const u = s.db.createUser({ username: 'a', nickname: 'A', avatar: 0, coins: 10000, stats: {} });
  s.lobby.connect(u.id);
  assert.ok(s.lobby.sit(u.id, 'doudizhu', 1, 0).ok);

  let live = await (await s.call('GET', '/internal/live')).json();
  assert.deepEqual(live.online, [u.id]);
  assert.deepEqual(live.tables[u.id], { game: 'doudizhu', id: 1 });

  let r = await s.call('POST', `/internal/users/${u.id}/ban`, { body: { banned: true } });
  assert.deepEqual(await r.json(), { ok: true, user: { id: u.id, banned: true } });
  assert.equal(s.db.getUser(u.id).banned, true);
  assert.deepEqual(s.kicked, [u.id]);
  live = await (await s.call('GET', '/internal/live')).json();
  assert.equal(live.tables[u.id], undefined, '封禁后已离桌');

  r = await s.call('POST', `/internal/users/${u.id}/ban`, { body: { banned: false } });
  assert.equal((await r.json()).user.banned, false);
  assert.equal((await s.call('POST', '/internal/users/9999/ban', { body: { banned: true } })).status, 404);
});

test('内部接口：玩家详情、调整趣豆（要原因、不能扣成负数）、踢下线、重置密码、解绑邮箱', async (t) => {
  const s = await setup(t, 'k');
  const u = s.db.createUser({ username: 'amy', nickname: 'A', avatar: 0, coins: 100, stats: {}, email: 'a@x.com', emailVerified: true, salt: 'x', hash: 'y' });
  const bot = s.db.createUser({ username: '#bot01', nickname: 'B', bot: true, coins: 0, stats: {} });
  assert.equal((await s.json('GET', `/internal/users/${bot.id}`)).status, 404);
  const d = await s.json('GET', `/internal/users/${u.id}`);
  assert.deepEqual([d.user.coins, d.user.email, d.user.online, d.user.table], [100, 'a@x.com', false, null]);

  assert.match((await s.json('POST', `/internal/users/${u.id}/coins`, { delta: 50 })).error, /原因/);
  assert.equal((await s.json('POST', `/internal/users/${u.id}/coins`, { delta: 50, reason: '补偿', admin: 'admin1' })).coins, 150);
  assert.match((await s.json('POST', `/internal/users/${u.id}/coins`, { delta: -151, reason: 'x' })).error, /余额不足/);
  assert.equal((await s.json('POST', `/internal/users/${u.id}/coins`, { delta: -150, reason: 'x' })).coins, 0);

  await s.json('POST', `/internal/users/${u.id}/kick`, {});
  assert.deepEqual(s.kicked, [u.id]);

  const r = await s.json('POST', `/internal/users/${u.id}/password`, { admin: 'admin1' });
  assert.match(r.tempPassword, /^[A-Za-z0-9]{10}$/);
  const { verifyPassword } = await import('../src/auth.js');
  const after = s.db.getUser(u.id);
  assert.ok(verifyPassword(r.tempPassword, after.salt, after.hash));
  assert.equal(after.pwdVer, 1, '旧令牌失效');
  assert.deepEqual(s.kicked, [u.id, u.id]);

  await s.json('POST', `/internal/users/${u.id}/email/unbind`, {});
  assert.equal(s.db.getUser(u.id).emailVerified, false);
  assert.deepEqual(s.db.usersByEmail('a@x.com'), [], '邮箱索引也更新了');
});

test('内部接口：游戏下架（存进 meta、大厅不显示、不能入座）、桌子列表、解散牌桌不罚款', async (t) => {
  const s = await setup(t, 'k');
  const a = s.db.createUser({ username: 'a', nickname: 'A', avatar: 0, coins: 1000, stats: {} });
  const b = s.db.createUser({ username: 'b', nickname: 'B', avatar: 0, coins: 1000, stats: {} });
  assert.ok(s.lobby.sit(a.id, 'gomoku', 1, 0).ok);
  assert.ok(s.lobby.sit(b.id, 'gomoku', 1, 1).ok);
  s.lobby.ready(a.id); s.lobby.ready(b.id);
  assert.equal(s.lobby.getTable('gomoku', 1).phase, 'playing');

  const games = (await s.json('GET', '/internal/games')).games;
  const g = games.find((x) => x.key === 'gomoku');
  assert.deepEqual([g.busy, g.humans, g.hidden], [1, 2, false]);
  const tables = (await s.json('GET', '/internal/games/gomoku/tables')).tables;
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].seats.map((x) => x?.userId), [a.id, b.id]);

  // 下架
  assert.equal((await s.json('POST', '/internal/games/gomoku', { hidden: true })).ok, true);
  assert.deepEqual(s.db.getMeta('hiddenGames'), ['gomoku']);
  assert.ok(!s.lobby.lobbySnapshot().games.some((x) => x.key === 'gomoku'));
  const c = s.db.createUser({ username: 'c', nickname: 'C', avatar: 0, coins: 1000, stats: {} });
  assert.match(s.lobby.sit(c.id, 'gomoku', 2, 0).error, /暂未开放/);
  assert.equal((await s.json('POST', '/internal/games/nope', { hidden: true })).status, 404);
  // 重启后（新的 Lobby）还是下架的
  const lobby2 = new Lobby({ db: s.db, clock: fakeClock(), tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser() {}, emitToLobby() {} });
  assert.equal(lobby2.isHidden('gomoku'), true);

  // 对局中解散：两人都离桌，不判负、不扣豆
  const r = await s.json('POST', '/internal/tables/gomoku/1/dismiss', {});
  assert.deepEqual(r.users.sort(), [a.id, b.id].sort());
  assert.equal(s.lobby.userTable.has(a.id), false);
  // 没有逃跑罚款、没有判负（入座也不收费）
  assert.deepEqual([s.db.getUser(a.id).coins, s.db.getUser(b.id).coins], [1000, 1000]);
  assert.equal((await s.json('POST', '/internal/games/gomoku', { hidden: false })).ok, true);
  assert.equal(s.lobby.isHidden('gomoku'), false);
});

test('内部接口：公告发布、修改、删除，推给所有人', async (t) => {
  const s = await setup(t, 'k');
  const r = await s.json('POST', '/internal/announcements', { text: ' 今晚 23 点\n维护 ', level: 'warn', admin: 'admin1' });
  assert.equal(r.announcement.text, '今晚 23 点 维护');
  assert.equal(r.announcement.by, 'admin1');
  assert.deepEqual(s.sent[0], ['announcements', { list: r.list, added: r.announcement }]);
  const id = r.announcement.id;
  const u = await s.json('POST', `/internal/announcements/${id}`, { text: '改成 22 点', level: 'info' });
  assert.equal(u.announcement.level, 'info');
  assert.equal(s.sent[1][1].added, undefined, '修改不算新公告');
  assert.equal((await s.json('POST', '/internal/announcements/nope', { text: 'x' })).status, 404);
  assert.equal((await s.json('POST', '/internal/announcements', { text: ' ' })).status, 400);
  assert.equal((await s.json('GET', '/internal/announcements')).list.length, 1);
  await s.json('POST', `/internal/announcements/${id}/delete`, {});
  assert.deepEqual(s.db.getMeta('announcements'), []);
});

test('内部接口：小喇叭敏感词读写、禁言 / 解除（机器人、不存在的用户 404）', async (t) => {
  const s = await setup(t, 'k');
  const w = await s.json('GET', '/internal/horn-words');
  assert.ok(w.builtin.includes('微信'));
  assert.deepEqual(w.custom, []);
  assert.deepEqual((await s.json('POST', '/internal/horn-words', { words: ['卖号', '卖号', ' '] })).custom, ['卖号']);
  const u = s.db.createUser({ username: 'm', nickname: 'm', avatar: 0, coins: 0, stats: {} });
  const r = await s.json('POST', `/internal/users/${u.id}/horn-mute`, { days: 7, reason: '广告', admin: 'admin1' });
  assert.equal(r.hornMute.reason, '广告');
  assert.equal(s.db.getUser(u.id).hornMute.by, 'admin1');
  assert.equal((await s.json('GET', `/internal/users/${u.id}`)).user.hornMute.reason, '广告');
  await s.json('POST', `/internal/users/${u.id}/horn-mute`, { days: null });
  assert.equal(s.db.getUser(u.id).hornMute, null);
  assert.equal((await s.json('POST', '/internal/users/999/horn-mute', { days: 1 })).status, 404);
  assert.equal((await s.json('POST', `/internal/users/${u.id}/horn-mute`, { days: 5 })).status, 400);
});

test('内部接口：服务费费率读取、修改（校验、存进 meta、大厅数据里马上变）', async (t) => {
  const s = await setup(t, 'k');
  assert.deepEqual(await s.json('GET', '/internal/rake'), { status: 200, rates: { normal: 4, mid: 2, high: 1, vip: 0 }, max: 20, freeBelow: 50000 });
  // 免服务费门槛
  assert.deepEqual(await s.json('POST', '/internal/rake-free', { freeBelow: 80000, admin: 'admin1' }), { status: 200, ok: true, freeBelow: 80000 });
  assert.equal(s.lobby.lobbySummary().rakeFreeBelow, 80000);
  assert.equal((await s.json('POST', '/internal/rake-free', { freeBelow: -5 })).status, 400);
  assert.equal(s.lobby.rakeFreeBelow, 80000, '不合法的不改');
  // 游戏顺序
  const o = await s.json('POST', '/internal/game-order', { order: ['holdem'], admin: 'admin1' });
  assert.equal(o.status, 200);
  assert.equal(o.order[0], 'holdem');
  assert.equal(o.games[0].key, 'holdem', '返回排好序的后台游戏列表');
  assert.equal((await s.json('POST', '/internal/game-order', { order: ['nope'] })).status, 400);
  // 提现手续费
  const wf = await s.json('GET', '/internal/withdraw-fees');
  assert.equal(wf.status, 200);
  assert.deepEqual([wf.fees.normal, wf.fees.diamond, wf.fees.stardiamond, wf.fees.legend], [5, 5, 4, 1]);
  assert.deepEqual(wf.defaults, wf.fees);
  const nf = await s.json('POST', '/internal/withdraw-fees', { fees: { ...wf.fees, normal: 8, legend: 0.5 }, admin: 'admin1' });
  assert.deepEqual([nf.status, nf.ok, nf.fees.normal, nf.fees.legend], [200, true, 8, 0.5]);
  assert.equal(s.lobby.lobbySummary().withdrawFees.normal, 8);
  assert.equal((await s.json('POST', '/internal/withdraw-fees', { fees: { ...wf.fees, legend: 9 } })).status, 400, '段位高的比低的贵');
  assert.equal(s.lobby.lobbySummary().withdrawFees.legend, 0.5, '不合法的不改');
  const r = await s.json('POST', '/internal/rake', { rates: { normal: 6, mid: 3, high: 1.5, vip: 0.5 }, admin: 'admin1' });
  assert.deepEqual(r, { status: 200, ok: true, rates: { normal: 6, mid: 3, high: 1.5, vip: 0.5 } });
  assert.deepEqual(s.db.getMeta('rakeRates'), { normal: 6, mid: 3, high: 1.5, vip: 0.5 });
  assert.equal(s.lobby.lobbySnapshot().rake.normal, 6);
  assert.equal((await s.json('POST', '/internal/rake', { rates: { normal: 30, mid: 3, high: 1, vip: 1 } })).status, 400);
  assert.equal(s.lobby.rakeRates.normal, 6, '不合法的不改');
});

test('内部接口：同一个操作号只执行一次（后台超时重试不会把趣豆加两次）', async (t) => {
  const s = await setup(t, 'k');
  const u = s.db.createUser({ username: 'op1', nickname: 'op1', avatar: 0, coins: 100, stats: {} });
  const post = (op) => s.call('POST', `/internal/users/${u.id}/coins`, { body: { delta: 50, reason: '补偿' }, op });
  const r1 = await (await post('A')).json();
  const r2 = await (await post('A')).json();
  assert.equal(r1.coins, 150);
  assert.deepEqual(r2, r1); // 第二次直接返回第一次的结果
  assert.equal(s.db.getUser(u.id).coins, 150);
  await post('B'); // 新操作号照常执行
  assert.equal(s.db.getUser(u.id).coins, 200);
  await post(null); // 不带操作号（老版本后台）照常执行
  assert.equal(s.db.getUser(u.id).coins, 250);
});

test('操作号去重：第一次还在处理时，重试的请求等它处理完拿同样的结果', async (t) => {
  const app = express();
  app.use(express.json());
  app.use(idempotent());
  let runs = 0;
  app.post('/slow', async (_req, res) => { runs++; await new Promise((r) => setTimeout(r, 100)); res.json({ ok: true, n: runs }); });
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/slow`;
  const go = () => fetch(url, { method: 'POST', headers: { 'x-op-id': 'same' } }).then((r) => r.json());
  const [a, b] = await Promise.all([go(), go()]);
  assert.equal(runs, 1);
  assert.deepEqual(a, b);
});

test('内部接口：开放的充提网络读取、修改（校验、存进 meta）', async (t) => {
  const s = await setup(t, 'k');
  assert.deepEqual((await s.json('GET', '/internal/chains')).chains, ['tron', 'bsc', 'eth']);
  assert.equal((await s.json('POST', '/internal/chains', { chains: [] })).status, 400);
  const r = await s.json('POST', '/internal/chains', { chains: ['tron'], admin: 'admin1' });
  assert.deepEqual(r.chains, ['tron']);
  assert.deepEqual(s.db.getMeta('chainsOpen'), ['tron']);
  assert.deepEqual((await s.json('GET', '/internal/chains')).chains, ['tron']);
});

test('内部接口：错误日志的日期列表、按天查询；参数不对 400', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'internal-logs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'error-2026-12-10.log'), `${JSON.stringify({ t: '2026-12-10T01:00:00.000Z', level: 'error', mod: 'mail', msg: '发信失败' })}\n`);
  const { json } = await setup(t, 'k1', { logDir: dir });
  assert.deepEqual((await json('GET', '/internal/logs/dates')).dates, ['2026-12-10']);
  const r = await json('GET', '/internal/logs?date=2026-12-10&page=1&size=20');
  assert.equal(r.total, 1);
  assert.equal(r.list[0].msg, '发信失败');
  const bad = await json('GET', '/internal/logs?date=../x');
  assert.equal(bad.status, 400);
  assert.equal(bad.error, '日期不对');
});
