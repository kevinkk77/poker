import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { hashPassword, signToken, verifyToken } from '../src/auth.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newSecret, totpNow, verifyTotp, hotp, base32Encode } from '../src/totp.js';

const SECRET = 'test-secret';
/** admin1 已绑定的认证器密钥 */
const KEY = newSecret();

/** 内存版 AdminDB，只实现 app.js 用到的方法 */
function fakeDb() {
  const { salt, hash } = hashPassword('correct-horse');
  const admins = [{ id: 1, username: 'admin1', salt, hash, disabled: 0, totp_secret: KEY }, { id: 2, username: 'off', salt, hash, disabled: 1, totp_secret: KEY }];
  const users = [
    { id: 10, username: 'alice', nickname: 'A', avatar: '', coins: 500, banned: false, createdAt: 1 },
    { id: 11, username: 'bob', nickname: 'B', avatar: '', coins: 20, banned: false, createdAt: 2 },
  ];
  return {
    users,
    logins: [],
    findAdmin: async (n) => admins.find((a) => a.username === n) || null,
    getAdmin: async (id) => admins.find((a) => a.id === id) || null,
    touchLogin: async function (id) { this.logins.push(id); },
    stats: async () => ({ users: 2, banned: 0, totalBeans: 520, recharge: { count: 0, beans: 0, usdt: '0', unhandled: 0 } }),
    listUsers: async ({ q }) => {
      const list = users.filter((u) => !q || u.username.includes(q));
      return { list: list.map((u) => ({ ...u })), total: list.length };
    },
    getUser: async (id) => users.find((u) => u.id === id) || null,
    logs: [],
    addLog: async function (e) { this.logs.push(e); },
    listDeposits: async ({ uid }) => ({ total: uid === 10 ? 1 : 0, list: uid === 10 ? [{ depositId: 1, uid: 10, amount: '5', status: 'credited' }] : [] }),
    listWithdrawals: async () => ({ total: 0, list: [] }),
    listTickets: async ({ status, uid }) => ({ total: 1, page: 1, size: 20, list: [{ id: '1001', uid: 10, title: '提现没到账', status: status === 'all' ? 'open' : status, q: { status, uid } }] }),
    ticketCounts: async () => ({ open: 3, replied: 1 }),
    ticket: async (id) => (id === '1001' ? { ticket: { id: '1001', uid: 10, title: '提现没到账', status: 'open' }, messages: [], others: [] } : null),
    userHistory: async (uid, { game }) => ({ total: 1, list: [{ game: game || 'holdem', delta: 5 }] }),
    userCoinLog: async (uid, opt) => ({ total: 1, list: [{ kind: opt.kind || 'fee', delta: -10 }], opt }),
    userUsdtLog: async (uid, opt) => ({ total: 1, list: [{ type: opt.type || 'deposit', units: 5000 }], opt }),
    gameStats: async () => ({ holdem: { rounds: 3, players: 2, practice: 0, net: 0 } }),
    trend: async (n) => Array.from({ length: n }, (_, i) => ({ day: `d${i}`, users: i })),
    listAdmins: async () => admins.map((a) => ({ id: a.id, username: a.username, disabled: !!a.disabled })),
    createAdmin: async (username, pw) => {
      if (admins.some((a) => a.username === username)) { const e = new Error('这个用户名已经有了'); e.status = 409; throw e; }
      admins.push({ id: admins.length + 1, username, ...hashPassword(pw), disabled: 0, totp_secret: null });
      return admins.length;
    },
    // 令牌版本：和 db.js 一样，停用、改密码、清认证器、退出所有设备时 +1
    setAdminDisabled: async (id, d) => { const a = admins.find((x) => x.id === id); a.disabled = d ? 1 : 0; if (d) a.token_ver = (a.token_ver || 0) + 1; },
    setAdminPassword: async (id, pw) => { const a = admins.find((x) => x.id === id); Object.assign(a, hashPassword(pw)); a.token_ver = (a.token_ver || 0) + 1; },
    setAdminTotp: async (id, key) => { const a = admins.find((x) => x.id === id); a.totp_secret = key; if (key == null) a.token_ver = (a.token_ver || 0) + 1; },
    bumpTokenVer: async (id) => { const a = admins.find((x) => x.id === id); a.token_ver = (a.token_ver || 0) + 1; },
    userIps: async (uid) => ({ ips: [{ ip: '1.2.3.4', times: 3 }], others: uid === 10 ? [{ id: 11, username: 'bob', ips: ['1.2.3.4'] }] : [] }),
    riskPairs: async (opt) => ({ list: [], since: '2026-12-01', opt }),
    revenue: async (n) => Array.from({ length: n }, (_, i) => ({ day: `d${i}`, net: i })),
  };
}

/** 假游戏服务 */
function fakeGame({ down = false } = {}) {
  const calls = [];
  return {
    calls,
    live: async () => {
      if (down) { const e = new Error('连不上游戏服务'); e.status = 503; throw e; }
      return { online: [10], tables: { 10: { game: 'holdem', id: 3 } } };
    },
    setBanned: async (uid, banned) => {
      if (down) { const e = new Error('连不上游戏服务'); e.status = 503; throw e; }
      calls.push([uid, banned]);
      return { ok: true, user: { id: uid, banned } };
    },
    userDetail: async (uid) => ({ user: { id: uid, coins: 777, online: true, table: null, refCode: 'R1' } }),
    kick: async (uid, admin) => { calls.push(['kick', uid, admin]); return { ok: true }; },
    adjustCoins: async (uid, delta, reason, admin) => {
      if (delta < -500) { const e = new Error('余额不足'); e.status = 400; throw e; }
      calls.push(['coins', uid, delta, reason, admin]);
      return { ok: true, coins: 500 + delta };
    },
    resetPassword: async () => ({ ok: true, tempPassword: 'Abc123xyzQ' }),
    unbindEmail: async (uid) => { calls.push(['unbind', uid]); return { ok: true }; },
    games: async () => ({ games: [{ key: 'holdem', name: '德州扑克', hidden: false }, { key: 'gomoku', name: '五子棋', hidden: true }] }),
    setGameHidden: async (key, hidden) => { calls.push(['hide', key, hidden]); return { ok: true }; },
    gameTables: async () => ({ tables: [{ id: 1 }] }),
    dismissTable: async (g, id) => { calls.push(['dismiss', g, Number(id)]); return { ok: true, users: [10] }; },
    anns: [],
    announcements: async function () { return { list: this.anns, max: 10 }; },
    addAnnouncement: async function (text, level) {
      if (text.length > 300) { const e = new Error('公告最多 300 字'); e.status = 400; throw e; }
      const a = { id: `a${this.anns.length + 1}`, text, level };
      this.anns.unshift(a);
      return { ok: true, announcement: a, list: this.anns };
    },
    updateAnnouncement: async function (id, text, level) {
      const a = this.anns.find((x) => x.id === id);
      if (!a) { const e = new Error('公告不存在'); e.status = 404; throw e; }
      Object.assign(a, { text, level });
      return { ok: true, announcement: a, list: this.anns };
    },
    removeAnnouncement: async function (id) { this.anns = this.anns.filter((x) => x.id !== id); return { ok: true, list: this.anns }; },
    hornList: [{ id: 'h1', uid: 10, name: 'A', text: '广告', at: 1 }],
    horns: async function () { return { list: this.hornList }; },
    removeHorn: async function (id) { this.hornList = this.hornList.filter((x) => x.id !== id); return { ok: true }; },
    custom: [],
    hornWords: async function () { return { builtin: ['微信'], custom: this.custom }; },
    setHornWords: async function (words) { this.custom = [...new Set((Array.isArray(words) ? words : words.split('\n')).map((w) => w.trim()).filter(Boolean))]; return { ok: true, builtin: ['微信'], custom: this.custom }; },
    mutes: [],
    hornMute: async function (uid, days, reason) { this.mutes.push([uid, days, reason]); return { ok: true, hornMute: days == null ? null : { until: null, reason } }; },
    chainList: ['tron', 'bsc', 'eth'],
    chains: async function () { return { chains: this.chainList }; },
    setChains: async function (chains) {
      if (!Array.isArray(chains) || !chains.length) { const e = new Error('至少要开放一个网络'); e.status = 400; throw e; }
      this.chainList = chains; return { ok: true, chains };
    },
    rules: { on: true, minUsdt: 500, newDays: 7, dailyCount: 3, first: true },
    withdrawAudit: async function () { return { rules: this.rules }; },
    setWithdrawAudit: async function (rules) {
      if (!(rules?.minUsdt >= 0)) { const e = new Error('单笔金额不对'); e.status = 400; throw e; }
      this.rules = rules; return { ok: true, rules };
    },
    setUserWithdrawAudit: async (uid, on) => { calls.push(['wa', uid, on]); return { ok: true, on }; },
    approveWithdrawal: async (rid) => {
      if (rid !== 'wd1') { const e = new Error('这笔提现不在待审核状态'); e.status = 400; throw e; }
      calls.push(['approve', rid]); return { ok: true, withdrawal: { requestId: rid, status: 'pending', units: 100000, to: 'T1' } };
    },
    rejectWithdrawal: async (rid, reason) => { calls.push(['reject', rid, reason]); return { ok: true, withdrawal: { requestId: rid, status: 'rejected', units: 100000 } }; },
    replyTicket: async (id, text, close, admin) => {
      if (!text.trim()) { const e = new Error('请输入回复内容'); e.status = 400; throw e; }
      calls.push(['ticketReply', id, text, close, admin]);
      return { ticket: { id: Number(id), uid: 10, title: '提现没到账', status: close ? 'closed' : 'replied' } };
    },
    closeTicket: async (id, admin) => { calls.push(['ticketClose', id, admin]); return { ticket: { id: Number(id), uid: 10, title: '提现没到账', status: 'closed' } }; },
    logDates: async () => ({ dates: ['2026-12-10'] }),
    logs: async (opts) => { calls.push(['logs', opts]); return { list: [{ t: '2026-12-10T01:00:00.000Z', level: 'error', mod: 'mail', msg: '发信失败', fields: {} }], total: 1, page: opts.page, size: opts.size, truncated: false }; },
    resolveDeposit: async (id, body, admin) => { calls.push(['resolve', id, body, admin]); return { ok: true, deposit: { depositId: Number(id), status: body.action === 'credit' ? 'credited' : 'ignored', uid: body.uid ?? 10 } }; },
  };
}

async function setup(t, opts = {}) {
  const db = fakeDb();
  const game = fakeGame(opts);
  const clock = { t: 1_800_000_000_000 };
  const app = createApp({ db, game, secret: SECRET, now: () => clock.t, logDir: opts.logDir ?? null });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  /** totp: 敏感操作带的验证码；默认用 admin1 当前的验证码，false = 不带 */
  const req = async (method, path, { body, token, totp } = {}) => {
    const code = totp === false ? null : totp ?? (token ? totpNow(KEY, clock.t) : null);
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(code ? { 'X-Totp': code } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  return { db, game, req, clock, token: signToken({ aid: 1, mfa: 1 }, SECRET, clock.t) };
}

test('令牌：签名正确才通过，过期作废', () => {
  const tk = signToken({ aid: 1 }, SECRET, 1000);
  assert.equal(verifyToken(tk, SECRET, 2000).aid, 1);
  assert.equal(verifyToken(tk, 'other', 2000), null);
  assert.equal(verifyToken(tk, SECRET, 1000 + 13 * 3600e3), null);
  assert.equal(verifyToken(`${tk}x`, SECRET, 2000), null);
});

test('TOTP：RFC 6238 测试向量；前后差一个周期也认；格式不对不认', () => {
  const key = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(hotp(key, 1), '287082');
  assert.equal(hotp(key, Math.floor(1111111109 / 30)), '081804');
  const k = newSecret();
  const t0 = 1_800_000_000_000;
  assert.ok(verifyTotp(k, totpNow(k, t0 - 30_000), t0) != null);
  assert.equal(verifyTotp(k, totpNow(k, t0 - 90_000), t0), null);
  assert.equal(verifyTotp(k, '12345', t0), null);
});

test('登录：密码对还要验证码；验证码不能重复用；停用的管理员不能登录', async (t) => {
  const { req, db, clock } = await setup(t);
  assert.equal((await req('POST', '/api/login', { body: { username: 'admin1', password: 'wrong' } })).status, 401);
  assert.equal((await req('POST', '/api/login', { body: { username: 'off', password: 'correct-horse' } })).status, 401);
  const s1 = await req('POST', '/api/login', { body: { username: 'admin1', password: 'correct-horse' } });
  assert.deepEqual(s1.data, { step: 'totp' });
  assert.equal(s1.data.token, undefined);
  assert.equal((await req('POST', '/api/login', { body: { username: 'admin1', password: 'correct-horse', code: '000000' } })).status, 401);
  const code = totpNow(KEY, clock.t);
  const r = await req('POST', '/api/login', { body: { username: 'admin1', password: 'correct-horse', code } });
  assert.equal(r.status, 200);
  const again = await req('POST', '/api/login', { body: { username: 'admin1', password: 'correct-horse', code } });
  assert.equal(again.status, 401);
  assert.match(again.data.error, /用过/);
  // 没过两步验证的老令牌不认
  assert.equal((await req('GET', '/api/me', { token: signToken({ aid: 1 }, SECRET, clock.t) })).status, 401);
  assert.deepEqual(r.data.admin, { id: 1, username: 'admin1' });
  assert.deepEqual(db.logins, [1]);
  const me = await req('GET', '/api/me', { token: r.data.token });
  assert.equal(me.data.admin.username, 'admin1');
});

test('登录限流：一分钟超过 10 次返回 429', async (t) => {
  const { req } = await setup(t);
  for (let i = 0; i < 10; i++) await req('POST', '/api/login', { body: { username: 'admin1', password: 'x' } });
  assert.equal((await req('POST', '/api/login', { body: { username: 'admin1', password: 'correct-horse' } })).status, 429);
});

test('没登录、令牌错误、管理员被停用都返回 401', async (t) => {
  const { req } = await setup(t);
  assert.equal((await req('GET', '/api/users')).status, 401);
  assert.equal((await req('GET', '/api/users', { token: signToken({ aid: 1, mfa: 1 }, 'bad') })).status, 401);
  assert.equal((await req('GET', '/api/users', { token: signToken({ aid: 2, mfa: 1 }, SECRET) })).status, 401);
  assert.equal((await req('GET', '/api/nope')).status, 404);
});

test('统计和用户列表合并游戏服务的在线状态', async (t) => {
  const { req, token } = await setup(t);
  const s = await req('GET', '/api/stats', { token });
  assert.equal(s.data.online, 1);
  assert.equal(s.data.liveError, null);
  const u = await req('GET', '/api/users', { token });
  assert.equal(u.data.total, 2);
  const [alice, bob] = u.data.list;
  assert.equal(alice.online, true);
  assert.deepEqual(alice.table, { game: 'holdem', id: 3 });
  assert.equal(bob.online, false);
  assert.equal(bob.table, null);
});

test('游戏服务连不上：列表照常，在线状态为未知；封禁失败', async (t) => {
  const { req, token } = await setup(t, { down: true });
  const s = await req('GET', '/api/stats', { token });
  assert.equal(s.status, 200);
  assert.equal(s.data.online, null);
  assert.match(s.data.liveError, /连不上/);
  const u = await req('GET', '/api/users', { token });
  assert.equal(u.data.list[0].online, null);
  const b = await req('POST', '/api/users/10/ban', { token, body: { banned: true } });
  assert.equal(b.status, 503);
});

test('封禁 / 解封转给游戏服务', async (t) => {
  const { req, token, game } = await setup(t);
  assert.equal((await req('POST', '/api/users/99/ban', { token, body: { banned: true } })).status, 404);
  const r = await req('POST', '/api/users/10/ban', { token, body: { banned: true } });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.banned, true);
  assert.equal(r.data.user.online, false);
  await req('POST', '/api/users/10/ban', { token, body: { banned: false } });
  assert.deepEqual(game.calls, [[10, true], [10, false]]);
});

test('用户详情合并游戏服务的实时数据；操作转给游戏服务并记操作日志', async (t) => {
  const { req, token, game, db } = await setup(t);
  const d = await req('GET', '/api/users/10', { token });
  assert.equal(d.status, 200);
  assert.equal(d.data.user.coins, 777);
  assert.equal(d.data.user.username, 'alice');
  const cl = await req('GET', '/api/users/10/coins?kind=task&page=2', { token });
  assert.deepEqual([cl.data.list[0].kind, cl.data.opt.page], ['task', 2]);
  assert.equal((await req('GET', '/api/users/10/usdt?type=withdraw', { token })).data.list[0].type, 'withdraw');
  assert.equal((await req('GET', '/api/users/10/usdt?type=x', { token })).data.opt.type, '', '不认识的类型 = 全部');
  assert.equal((await req('GET', '/api/users/99', { token })).status, 404);
  assert.equal((await req('GET', '/api/users/10/history?game=gomoku', { token })).data.list[0].game, 'gomoku');

  assert.equal((await req('POST', '/api/users/10/coins', { token, body: { delta: 100 } })).status, 400, '要填原因');
  assert.equal((await req('POST', '/api/users/10/coins', { token, body: { delta: 1.5, reason: 'x' } })).status, 400);
  const c = await req('POST', '/api/users/10/coins', { token, body: { delta: -100, reason: '补偿回收' } });
  assert.equal(c.data.coins, 400);
  assert.equal((await req('POST', '/api/users/10/coins', { token, body: { delta: -9999, reason: 'x' } })).status, 400);
  await req('POST', '/api/users/10/kick', { token });
  assert.equal((await req('POST', '/api/users/10/password', { token })).data.tempPassword, 'Abc123xyzQ');
  await req('POST', '/api/users/10/email/unbind', { token });
  assert.deepEqual(game.calls, [['coins', 10, -100, '补偿回收', 'admin1'], ['kick', 10, 'admin1'], ['unbind', 10]]);
  assert.deepEqual(db.logs.map((l) => [l.admin.username, l.action, l.target]), [
    ['admin1', 'coins', 'user:10'], ['admin1', 'kick', 'user:10'], ['admin1', 'reset_password', 'user:10'], ['admin1', 'unbind_email', 'user:10'],
  ]);
});

test('游戏管理：列表合并最近对局统计；上下架、解散牌桌记日志', async (t) => {
  const { req, token, game, db } = await setup(t);
  const g = await req('GET', '/api/games', { token });
  assert.equal(g.data.games[0].recent.rounds, 3);
  assert.equal(g.data.games[1].recent.rounds, 0);
  await req('POST', '/api/games/gomoku', { token, body: { hidden: false } });
  const r = await req('POST', '/api/tables/holdem/2/dismiss', { token });
  assert.deepEqual(r.data.users, [10]);
  assert.deepEqual(game.calls, [['hide', 'gomoku', false], ['dismiss', 'holdem', 2]]);
  assert.deepEqual(db.logs.map((l) => l.target), ['game:gomoku', 'table:holdem:2']);
  assert.equal((await req('GET', '/api/stats/trend?days=3', { token })).data.days.length, 3);
});

test('公告：发布、修改、删除；超长、空内容拒绝；小喇叭撤回记日志', async (t) => {
  const { req, token, db, game } = await setup(t);
  assert.equal((await req('POST', '/api/announcements', { token, body: { text: 'x'.repeat(301) } })).status, 400);
  assert.equal((await req('POST', '/api/announcements', { token, body: { text: ' ' } })).status, 400);
  const a = await req('POST', '/api/announcements', { token, body: { text: '今晚维护', level: 'warn' } });
  assert.deepEqual(a.data.announcement, { id: 'a1', text: '今晚维护', level: 'warn' });
  await req('POST', '/api/announcements', { token, body: { text: '新活动' } });
  assert.equal((await req('GET', '/api/announcements', { token })).data.list.length, 2);
  assert.equal((await req('POST', '/api/announcements/a1', { token, body: { text: '明晚维护', level: 'warn' } })).data.announcement.text, '明晚维护');
  assert.equal((await req('POST', '/api/announcements/zz', { token, body: { text: 'x' } })).status, 404);
  await req('POST', '/api/announcements/a1/delete', { token });
  assert.deepEqual(game.anns.map((x) => x.text), ['新活动']);
  assert.equal((await req('POST', '/api/horns/h1/delete', { token, totp: false })).status, 200, '撤回小喇叭不用验证码');
  assert.equal(game.hornList.length, 0);
  assert.deepEqual(db.logs.map((l) => l.action), ['announce', 'announce', 'announce_edit', 'announce_off', 'horn_remove']);
  assert.equal(db.logs.at(-1).target, 'user:10');
});

test('管理员：新建、重名、不能停用自己、停用后不能登录、改自己密码', async (t) => {
  const { req, token } = await setup(t);
  assert.equal((await req('POST', '/api/admins', { token, body: { username: 'x', password: '12345678' } })).status, 400);
  assert.equal((await req('POST', '/api/admins', { token, body: { username: 'ops_1', password: '123' } })).status, 400);
  const n = await req('POST', '/api/admins', { token, body: { username: 'ops_1', password: 'longpassword' } });
  assert.equal(n.status, 200);
  assert.equal((await req('POST', '/api/admins', { token, body: { username: 'ops_1', password: 'longpassword' } })).status, 409);
  assert.equal((await req('POST', '/api/admins/1/disable', { token, body: { disabled: true } })).status, 400);
  await req('POST', `/api/admins/${n.data.id}/disable`, { token, body: { disabled: true } });
  assert.equal((await req('POST', '/api/login', { body: { username: 'ops_1', password: 'longpassword' } })).status, 401);
  assert.equal((await req('GET', '/api/admins', { token })).data.admins.length, 3);

  assert.equal((await req('POST', '/api/me/password', { token, body: { old: 'wrong', password: 'newpassword1' } })).status, 400);
  const pw = await req('POST', '/api/me/password', { token, body: { old: 'correct-horse', password: 'newpassword1' } });
  assert.equal(pw.status, 200);
  assert.equal((await req('POST', '/api/login', { body: { username: 'admin1', password: 'newpassword1' } })).status, 200);
  // 改密码后旧令牌失效，返回的新令牌能用
  assert.equal((await req('GET', '/api/me', { token })).status, 401);
  assert.equal((await req('GET', '/api/me', { token: pw.data.token })).status, 200);
});

test('退出所有设备：之前的令牌全部失效；清掉认证器同样失效', async (t) => {
  const { req, token, clock } = await setup(t);
  const other = signToken({ aid: 1, mfa: 1 }, SECRET, clock.t); // 另一台设备
  assert.equal((await req('GET', '/api/me', { token: other })).status, 200);
  assert.equal((await req('POST', '/api/me/logout-all', { token })).status, 200);
  assert.equal((await req('GET', '/api/me', { token })).status, 401);
  assert.equal((await req('GET', '/api/me', { token: other })).status, 401);
  const fresh = signToken({ aid: 1, mfa: 1, v: 1 }, SECRET, clock.t);
  assert.equal((await req('GET', '/api/me', { token: fresh })).status, 200);
});

test('安全响应头：CSP、禁止嵌入、接口不缓存', async (t) => {
  const app = createApp({ db: fakeDb(), game: fakeGame(), secret: SECRET });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/me`);
  assert.equal(res.status, 401);
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('没绑定认证器：登录先扫码，提交正确验证码后才绑定并发令牌；绑定令牌 10 分钟过期', async (t) => {
  const { req, token, db, clock } = await setup(t);
  await req('POST', '/api/admins', { token, body: { username: 'newbie', password: 'longpassword' } });
  const s = await req('POST', '/api/login', { body: { username: 'newbie', password: 'longpassword' } });
  assert.equal(s.data.step, 'setup');
  assert.match(s.data.otpauth, /^otpauth:\/\/totp\/.*secret=/);
  assert.match(s.data.qr, /^<svg/);
  assert.equal((await req('POST', '/api/login/setup', { body: { setupToken: s.data.setupToken, code: '000000' } })).status, 400);
  const ok = await req('POST', '/api/login/setup', { body: { setupToken: s.data.setupToken, code: totpNow(s.data.secret, clock.t) } });
  assert.equal(ok.status, 200);
  assert.equal((await req('GET', '/api/me', { token: ok.data.token })).data.admin.username, 'newbie');
  assert.ok(db.logs.some((l) => l.action === 'totp_bind'));
  // 已绑定后同一个绑定令牌不能再用（防止覆盖）
  clock.t += 30_000;
  assert.equal((await req('POST', '/api/login/setup', { body: { setupToken: s.data.setupToken, code: totpNow(s.data.secret, clock.t) } })).status, 409);
  // 绑定令牌过期
  const s2 = await req('POST', '/api/login', { body: { username: 'admin1', password: 'correct-horse' } });
  assert.equal(s2.data.step, 'totp');
  await db.setAdminTotp(3, null);
  const s3 = await req('POST', '/api/login', { body: { username: 'newbie', password: 'longpassword' } });
  clock.t += 11 * 60_000;
  assert.equal((await req('POST', '/api/login/setup', { body: { setupToken: s3.data.setupToken, code: totpNow(s3.data.secret, clock.t) } })).status, 401);
});

test('敏感操作要验证码：没带 / 不对返回 403，验证过 5 分钟内免输；普通查询不用', async (t) => {
  const { req, token, clock } = await setup(t);
  assert.equal((await req('GET', '/api/users', { token, totp: false })).status, 200);
  assert.equal((await req('POST', '/api/users/10/kick', { token, totp: false })).status, 200, '踢下线不算敏感操作');
  const no = await req('POST', '/api/users/10/coins', { token, totp: false, body: { delta: 1, reason: 'x' } });
  assert.equal(no.status, 403);
  assert.equal(no.data.need, 'totp');
  assert.equal((await req('POST', '/api/users/10/coins', { token, totp: '000000', body: { delta: 1, reason: 'x' } })).status, 403);
  assert.equal((await req('POST', '/api/users/10/coins', { token, body: { delta: 1, reason: 'x' } })).status, 200);
  clock.t += 4 * 60_000;
  assert.equal((await req('POST', '/api/users/10/ban', { token, totp: false, body: { banned: true } })).status, 200, '5 分钟内免输');
  clock.t += 2 * 60_000;
  assert.equal((await req('POST', '/api/users/10/ban', { token, totp: false, body: { banned: false } })).status, 403, '过了 5 分钟要重新输');
  // 另一个令牌不共享免输
  const other = signToken({ aid: 1, mfa: 1 }, SECRET, clock.t + 1);
  assert.equal((await req('POST', '/api/announcements', { token: other, totp: false, body: { text: 'x' } })).status, 403);
});

test('重置认证器：清掉后该管理员的令牌失效，下次登录重新扫码', async (t) => {
  const { req, token } = await setup(t);
  const r = await req('POST', '/api/admins/1/totp/reset', { token });
  assert.equal(r.data.self, true);
  assert.equal((await req('GET', '/api/me', { token })).status, 401);
  assert.equal((await req('POST', '/api/login', { body: { username: 'admin1', password: 'correct-horse' } })).data.step, 'setup');
});

test('小喇叭敏感词（改词表要验证码）和禁言（不用验证码），都记操作日志', async (t) => {
  const { req, token, db, game } = await setup(t);
  assert.deepEqual((await req('GET', '/api/horn-words', { token })).data.builtin, ['微信']);
  assert.equal((await req('POST', '/api/horn-words', { token, totp: false, body: { words: '卖号' } })).status, 403);
  assert.deepEqual((await req('POST', '/api/horn-words', { token, body: { words: '卖号\n刷单\n卖号' } })).data.custom, ['卖号', '刷单']);
  assert.equal((await req('POST', '/api/users/10/horn-mute', { token, totp: false, body: { days: 7, reason: '广告' } })).status, 200);
  await req('POST', '/api/users/10/horn-mute', { token, totp: false, body: { days: null } });
  assert.equal((await req('POST', '/api/users/99/horn-mute', { token, body: { days: 1 } })).status, 404);
  assert.deepEqual(game.mutes, [[10, 7, '广告'], [10, null, '']]);
  assert.deepEqual(db.logs.map((l) => l.action), ['horn_words', 'horn_mute', 'horn_unmute']);
});

test('提现审核：规则读取 / 修改、通过、拒绝（要原因）都要验证码并记日志；单个玩家强制审核', async (t) => {
  const { req, token, db, game } = await setup(t);
  assert.equal((await req('GET', '/api/withdraw-audit', { token })).data.rules.minUsdt, 500);
  assert.equal((await req('POST', '/api/withdraw-audit', { token, totp: false, body: { rules: { minUsdt: 100 } } })).status, 403);
  assert.equal((await req('POST', '/api/withdraw-audit', { token, body: { rules: { minUsdt: -1 } } })).status, 400);
  assert.equal((await req('POST', '/api/withdraw-audit', { token, body: { rules: { on: true, minUsdt: 100 } } })).data.rules.minUsdt, 100);
  assert.equal((await req('POST', '/api/withdrawals/wd1/approve', { token })).data.withdrawal.status, 'pending');
  assert.equal((await req('POST', '/api/withdrawals/wd2/approve', { token })).status, 400);
  assert.equal((await req('POST', '/api/withdrawals/wd3/reject', { token, body: { reason: ' ' } })).status, 400, '要填原因');
  assert.equal((await req('POST', '/api/withdrawals/wd3/reject', { token, body: { reason: '地址可疑' } })).data.withdrawal.status, 'rejected');
  assert.equal((await req('POST', '/api/users/10/withdraw-audit', { token, body: { on: true } })).data.on, true);
  assert.deepEqual(game.calls, [['approve', 'wd1'], ['reject', 'wd3', '地址可疑'], ['wa', 10, true]]);
  assert.deepEqual(db.logs.map((l) => [l.action, l.target]), [
    ['withdraw_audit_set', 'withdraw-audit'], ['withdraw_approve', 'withdrawal:wd1'], ['withdraw_reject', 'withdrawal:wd3'], ['withdraw_audit_on', 'user:10'],
  ]);
  assert.deepEqual(db.logs[0].detail.before.minUsdt, 500);
});

test('充值人工处理：补入账（可指定用户、金额）/ 标记不入账，要验证码并记日志', async (t) => {
  const { req, token, db, game } = await setup(t);
  const bad = await req('POST', '/api/deposits/5/resolve', { token, body: { action: 'x', note: 'n' } });
  assert.equal(bad.status, 400, JSON.stringify(bad.data));
  const r = await req('POST', '/api/deposits/5/resolve', { token, body: { action: 'credit', uid: '11', usdt: ' 20 ', note: '核实' } });
  assert.equal(r.data.deposit.status, 'credited');
  await req('POST', '/api/deposits/6/resolve', { token, body: { action: 'ignore', uid: 11, note: '已退回' } });
  assert.deepEqual(game.calls, [['resolve', '5', { action: 'credit', note: '核实', uid: 11, usdt: '20' }, 'admin1'], ['resolve', '6', { action: 'ignore', note: '已退回' }, 'admin1']]);
  assert.deepEqual(db.logs.map((l) => [l.action, l.target]), [['deposit_credit', 'deposit:5'], ['deposit_ignore', 'deposit:6']]);
});

test('风控和报表：同 IP 账号、互刷嫌疑（参数收敛到允许的范围）、收益报表', async (t) => {
  const { req, token } = await setup(t);
  assert.equal((await req('GET', '/api/users/10/ips', { token })).data.others[0].username, 'bob');
  assert.equal((await req('GET', '/api/users/99/ips', { token })).status, 404);
  assert.deepEqual((await req('GET', '/api/risk/pairs?days=99&minRounds=0&minFlow=-5&uid=10', { token })).data.opt, { days: 7, minRounds: 10, minFlow: 0, uid: 10 });
  assert.deepEqual((await req('GET', '/api/risk/pairs?days=30&minRounds=3&minFlow=1000', { token })).data.opt, { days: 30, minRounds: 3, minFlow: 1000, uid: null });
  assert.equal((await req('GET', '/api/revenue?days=7', { token })).data.days.length, 7);
});

test('客服工单：列表默认等待处理、角标数、详情 404；回复 / 回复并结束 / 结束不用验证码，记操作日志', async (t) => {
  const { db, game, req, token } = await setup(t);
  const list = await req('GET', '/api/tickets?uid=10', { token });
  assert.deepEqual(list.data.list[0].q, { status: 'open', uid: 10 });
  assert.equal((await req('GET', '/api/tickets?status=xx', { token })).data.list[0].q.status, 'open');
  assert.deepEqual((await req('GET', '/api/tickets/counts', { token })).data, { open: 3, replied: 1 });
  assert.equal((await req('GET', '/api/tickets/1001', { token })).data.ticket.title, '提现没到账');
  assert.equal((await req('GET', '/api/tickets/9', { token })).status, 404);
  assert.equal((await req('GET', '/api/tickets', {})).status, 401, '要登录');

  const n0 = game.calls.length;
  assert.equal((await req('POST', '/api/tickets/1001/reply', { token, totp: false, body: { text: '请提供交易哈希' } })).data.ticket.status, 'replied');
  assert.equal((await req('POST', '/api/tickets/1001/reply', { token, totp: false, body: { text: ' ' } })).status, 400);
  assert.equal((await req('POST', '/api/tickets/1001/reply', { token, totp: false, body: { text: '已到账', close: true } })).data.ticket.status, 'closed');
  assert.equal((await req('POST', '/api/tickets/1001/close', { token, totp: false })).status, 200);
  assert.deepEqual(game.calls.slice(n0), [['ticketReply', '1001', '请提供交易哈希', false, 'admin1'], ['ticketReply', '1001', '已到账', true, 'admin1'], ['ticketClose', '1001', 'admin1']]);
  assert.deepEqual(db.logs.slice(-3).map((l) => [l.action, l.target]), [['ticket_reply', 'user:10'], ['ticket_reply_close', 'user:10'], ['ticket_close', 'user:10']]);
});

test('充提网络：读取；修改要验证码、记操作日志（前后对比）；校验失败 400', async (t) => {
  const { db, game, req, token } = await setup(t);
  assert.deepEqual((await req('GET', '/api/chains', { token })).data.chains, ['tron', 'bsc', 'eth']);
  const body = { chains: ['tron'] };
  assert.equal((await req('POST', '/api/chains', { token, totp: false, body })).status, 403, '要验证码');
  assert.deepEqual((await req('POST', '/api/chains', { token, body })).data.chains, body.chains);
  assert.deepEqual(game.chainList, body.chains);
  const log = db.logs.at(-1);
  assert.equal(log.action, 'chains_set');
  assert.deepEqual(JSON.parse(typeof log.detail === 'string' ? log.detail : JSON.stringify(log.detail)).after, body.chains);
  assert.equal((await req('POST', '/api/chains', { token, body: { chains: [] } })).status, 400);
});

test('错误日志：要验证码；游戏服务的转给 /internal，后台自己的读 logDir；第 1 页记操作日志，翻页不记', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-logs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'error-2026-12-09.log'), `${JSON.stringify({ t: '2026-12-09T01:00:00.000Z', level: 'warn', mod: 'http', msg: '登录失败' })}\n`);
  const { req, token, db, game } = await setup(t, { logDir: dir });
  assert.equal((await req('GET', '/api/errlogs/dates', { token, totp: false })).status, 403, '要验证码');
  assert.deepEqual((await req('GET', '/api/errlogs/dates?src=game', { token })).data.dates, ['2026-12-10']);
  assert.deepEqual((await req('GET', '/api/errlogs/dates?src=admin', { token })).data.dates, ['2026-12-09']);
  const g = await req('GET', '/api/errlogs?src=game&date=2026-12-10&level=error&q=mail', { token });
  assert.equal(g.data.list[0].msg, '发信失败');
  assert.deepEqual(game.calls.find((c) => c[0] === 'logs')[1], { date: '2026-12-10', level: 'error', q: 'mail', page: 1, size: 20 });
  const a = await req('GET', '/api/errlogs?src=admin&date=2026-12-09', { token });
  assert.equal(a.data.list[0].msg, '登录失败');
  await req('GET', '/api/errlogs?src=admin&date=2026-12-09&page=2', { token });
  assert.deepEqual(db.logs.filter((l) => l.action === 'errlogs_view').map((l) => l.target), ['errlogs:game', 'errlogs:admin']);
  assert.equal((await req('GET', '/api/errlogs?src=admin&date=bad', { token })).status, 400);
});
