/**
 * @file MySQL 数据库测试
 *
 * - 字段映射（不需要 MySQL）：用户、充值记录 ↔ 表的一行，来回转换不丢信息
 * - 真实读写（需要 MySQL）：设置 MYSQL_TEST_HOST / MYSQL_TEST_USER / MYSQL_TEST_PASSWORD 才会跑，
 *   用单独的 quwan_test 库（MYSQL_TEST_DATABASE 可改），测试前清空
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { userToRow, rowToUser, depositToRow, rowToDeposit, withdrawalToRow, rowToWithdrawal, MySqlDB, mysqlConfigFromEnv } from '../src/mysql-db.js';

/** 模拟 MySQL 读出来的值：JSON 列是对象，DATETIME 是 Date */
function asRead(row) {
  const out = { ...row };
  for (const k of ['stats', 'deposit_addresses', 'extra', 'day_net', 'tasks', 'held', 'chats']) if (typeof out[k] === 'string') out[k] = JSON.parse(out[k]);
  return out;
}

test('用户字段映射：来回转换一致；未知字段放 extra', () => {
  const u = {
    id: 7, username: 'Alice', nickname: '小A', salt: 'a'.repeat(32), hash: 'b'.repeat(128), avatar: 3, coins: 12345,
    role: 'admin', banned: true, stats: { holdem: { played: 2, won: 1 } }, createdAt: 1795531113386,
    depositAddresses: { eth: '0xabc', bsc: '0xabc', tron: 'Tabc' }, futureField: { x: 1 },
  };
  const row = userToRow(u);
  assert.equal(row.banned, 1);
  assert.equal(row.bot, 0);
  assert.ok(row.created_at instanceof Date);
  assert.equal(row.extra, '{"futureField":{"x":1}}');
  assert.deepEqual(rowToUser(asRead(row)), u);

  // 机器人：没有密码、没有可选字段；false 的布尔字段读回来不出现（和内存里原来的对象一样）
  const bot = { id: 2, username: '#bot01', nickname: '老王', bot: true, avatar: 12, coins: 100000, stats: {}, createdAt: 1 };
  const r2 = userToRow(bot);
  assert.equal(r2.salt, null);
  assert.equal(r2.extra, null);
  assert.deepEqual(rowToUser(asRead(r2)), bot);
  assert.deepEqual(rowToUser(asRead(userToRow({ ...bot, banned: false }))), bot);

  // 019 拆出来的热字段走独立列，不进 extra
  const hot = { ...bot, bot: undefined, usdt: 5, vip: 3, vipFlow: 9, dayNet: { day: '2026-12-07', net: 1 }, held: { 'holdem:1': 2 }, email: 'a@b.c', referrer: 4, regIp: '1.1.1.1' };
  delete hot.bot;
  const r3 = userToRow(hot);
  assert.equal(r3.usdt, 5);
  assert.equal(r3.held, '{"holdem:1":2}');
  assert.equal(r3.extra, '{"regIp":"1.1.1.1"}');
  assert.deepEqual(rowToUser(asRead(r3)), hot);
});

test('充值记录字段映射：来回转换一致', () => {
  const d = {
    depositId: 101, uid: 1, userId: '1', chain: 'bsc', token: 'USDT', amount: '12.500000000000000001',
    amountRaw: '12500000000000000001', txHash: '0xaa', logIndex: 3, from: '0x1', to: '0x2',
    blockTime: '2026-12-01T08:00:00.000Z', beans: 12500, status: 'credited', receivedAt: 1796211520275, creditedAt: 1796211520276,
  };
  assert.deepEqual(rowToDeposit(asRead(depositToRow(d))), d);
  const orphan = { depositId: 5, uid: null, userId: 'abc', chain: 'tron', token: 'USDT', amount: '5', beans: 0, status: 'unknown_user', receivedAt: 1 };
  assert.deepEqual(rowToDeposit(asRead(depositToRow(orphan))), orphan);
});

test('提现记录字段映射：来回转换一致', () => {
  const w = {
    requestId: 'wd_1_abc', uid: 1, chain: 'tron', token: 'USDT', to: 'TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8', units: 100000, fee: 10000, net: 90000,
    amount: '90', status: 'done', withdrawalId: 88, txHash: '0x9f', reason: null, refunded: false, createdAt: 1796211520275, updatedAt: 1796211520999,
    auditReason: '首次提现', auditBy: 'admin1', auditAt: 1796211520500,
  };
  assert.deepEqual(rowToWithdrawal(asRead(withdrawalToRow(w))), w);
  const r = { ...w, status: 'rejected', withdrawalId: null, txHash: null, reason: '风控拒绝', refunded: true };
  assert.deepEqual(rowToWithdrawal(asRead(withdrawalToRow(r))), r);
});

test('MySQL 配置：没设置 MYSQL_HOST 就不用 MySQL；库名默认 quwan；本机允许取公钥，远程用 TLS', () => {
  assert.equal(mysqlConfigFromEnv({}), null);
  assert.deepEqual(mysqlConfigFromEnv({ MYSQL_HOST: 'db', MYSQL_PASSWORD: 'p' }),
    { host: 'db', port: 3306, user: 'root', password: 'p', database: 'quwan' });
  assert.equal(mysqlConfigFromEnv({ MYSQL_HOST: '127.0.0.1' }).allowPublicKeyRetrieval, true);
  assert.equal(mysqlConfigFromEnv({ MYSQL_HOST: 'localhost' }).allowPublicKeyRetrieval, true);
  const remote = mysqlConfigFromEnv({ MYSQL_HOST: 'db.example.com', MYSQL_SSL: '1' });
  assert.deepEqual(remote.ssl, {});
  assert.equal(remote.allowPublicKeyRetrieval, undefined);
});

const TEST_CFG = mysqlConfigFromEnv({
  MYSQL_HOST: process.env.MYSQL_TEST_HOST, MYSQL_PORT: process.env.MYSQL_TEST_PORT, MYSQL_USER: process.env.MYSQL_TEST_USER,
  MYSQL_PASSWORD: process.env.MYSQL_TEST_PASSWORD, MYSQL_DATABASE: process.env.MYSQL_TEST_DATABASE || 'quwan_test',
});

test('MySQL 真实读写：写入后重新打开数据一致', { skip: !TEST_CFG && '没有设置 MYSQL_TEST_HOST' }, async () => {
  let db = await MySqlDB.open(TEST_CFG);
  for (const t of ['users', 'deposits', 'meta', 'game_history']) await db.pool.query(`DELETE FROM ${t}`);
  await db.close();

  db = await MySqlDB.open(TEST_CFG);
  const a = db.createUser({ username: 'alice', nickname: '小A', avatar: 1, coins: 1000, stats: {}, createdAt: Date.now() });
  const b = db.createUser({ username: '#bot01', nickname: '老王', bot: true, avatar: 12, coins: 5, stats: {}, createdAt: Date.now() });
  db.updateUser(a.id, { coins: 2500, stats: { slots: { played: 3, won: 1 } }, role: 'admin' });
  db.putDeposit({ depositId: 9, uid: a.id, userId: String(a.id), chain: 'tron', token: 'USDT', amount: '1.5', beans: 1500, status: 'credited', receivedAt: Date.now() });
  db.setMeta('gwalletCursor', 9);
  await db.close();

  db = await MySqlDB.open(TEST_CFG);
  assert.equal(db.allUsers().length, 2);
  assert.equal(db.getUser(a.id).coins, 2500);
  assert.deepEqual(db.getUser(a.id).stats, { slots: { played: 3, won: 1 } });
  assert.equal(db.getUser(a.id).role, 'admin');
  assert.equal(db.getUser(b.id).bot, true);
  assert.equal(db.findByUsername('ALICE').id, a.id);
  assert.equal(db.getDeposit(9).beans, 1500);
  assert.equal(db.getMeta('gwalletCursor'), 9);
  assert.equal(db.createUser({ username: 'c', nickname: 'c', avatar: 0, coins: 0, stats: {} }).id, b.id + 1); // nextId 接着最大 id
  await db.close();
});

test('MySQL 只写变了的列：改余额不动其他列；新建用户整行写；失败重试后字段合并', { skip: !TEST_CFG && '没有设置 MYSQL_TEST_HOST' }, async () => {
  const mysql = (await import('mysql2/promise')).default;
  const db = await MySqlDB.open(TEST_CFG);
  const u = db.createUser({ username: `part${Date.now()}`, nickname: 'p', avatar: 0, coins: 1, stats: {}, usdt: 7, friends: [1] });
  assert.equal(db.userFields.has(u.id), false); // 新建：整行
  await db.flush();
  // 绕过内存直接改库里的昵称：只写变了的列时，不会被内存里的值覆盖回去
  await db.pool.query('UPDATE users SET nickname = ? WHERE id = ?', ['库里改的', u.id]);
  db.updateUser(u.id, { coins: 50, dayNet: { day: 'd', net: 3 }, held: { 'holdem:2': 9 } });
  assert.deepEqual([...db.userFields.get(u.id)].sort(), ['coins', 'dayNet', 'held']);
  await db.flush();
  let [[row]] = await db.pool.query('SELECT nickname, coins, usdt, day_net, held, extra FROM users WHERE id = ?', [u.id]);
  assert.equal(row.nickname, '库里改的');
  assert.equal(Number(row.coins), 50);
  assert.deepEqual(row.held, { 'holdem:2': 9 });
  assert.deepEqual(row.extra, { friends: [1] });
  // extra 里的字段改了：只重写 extra 列
  db.updateUser(u.id, { friends: [1, 2], held: undefined });
  // 写失败 → 字段集合保留，下次一起写
  const good = db.pool;
  db.pool = mysql.createPool({ host: '127.0.0.1', port: 1, user: 'x', connectTimeout: 300 });
  await assert.rejects(db.flush());
  await db.pool.end();
  db.pool = good;
  db.updateUser(u.id, { coins: 60 });
  assert.deepEqual([...db.userFields.get(u.id)].sort(), ['coins', 'friends', 'held']);
  await db.flush();
  [[row]] = await db.pool.query('SELECT nickname, coins, held, extra FROM users WHERE id = ?', [u.id]);
  assert.equal(row.nickname, '库里改的');
  assert.equal(Number(row.coins), 60);
  assert.equal(row.held, null);
  assert.deepEqual(row.extra, { friends: [1, 2] });
  await db.close();
});

test('MySQL 写入失败：脏行保留，恢复后重试写入', { skip: !TEST_CFG && '没有设置 MYSQL_TEST_HOST' }, async () => {
  const mysql = (await import('mysql2/promise')).default;
  const db = await MySqlDB.open(TEST_CFG);
  const u = db.createUser({ username: `outage${Date.now()}`, nickname: 'o', avatar: 0, coins: 1, stats: {} });
  await db.flush();
  const good = db.pool;
  db.pool = mysql.createPool({ host: '127.0.0.1', port: 1, user: 'x', connectTimeout: 300 }); // 模拟连不上
  db.updateUser(u.id, { coins: 2 });
  await assert.rejects(db.flush());
  assert.ok(db.dirty.users.has(u.id), '写失败后应该仍然是脏行');
  await db.pool.end();
  db.pool = good;
  await db.flush();
  assert.equal(db.dirty.users.size, 0);
  const [[row]] = await good.query('SELECT coins FROM users WHERE id = ?', [u.id]);
  assert.equal(Number(row.coins), 2);
  await db.close();
});

test('MySQL 战绩：老数据 extra.history 启动时挪进 game_history；新战绩随写回插入；按游戏查、限条数、清理老记录', { skip: !TEST_CFG && '没有设置 MYSQL_TEST_HOST' }, async () => {
  let db = await MySqlDB.open(TEST_CFG);
  const name = `hist${Date.now()}`;
  const u = db.createUser({ username: name, nickname: 'h', avatar: 0, coins: 0, stats: {} });
  await db.flush();
  // 模拟老数据：战绩在 extra.history 里（新的在前）
  const old = [
    { game: 'holdem', won: true, delta: 50, table: 3, at: Date.UTC(2026, 0, 2) },
    { game: 'gomoku', won: false, delta: 0, practice: true, at: Date.UTC(2026, 0, 1) },
  ];
  await db.pool.query('UPDATE users SET extra = ? WHERE id = ?', [JSON.stringify({ history: old }), u.id]);
  await db.close();

  db = await MySqlDB.open(TEST_CFG);
  assert.equal(db.getUser(u.id).history, undefined, '内存里不再有 history');
  const [[row]] = await db.pool.query('SELECT extra FROM users WHERE id = ?', [u.id]);
  assert.ok(!JSON.stringify(row.extra ?? '').includes('history'), '库里 extra.history 已清掉');
  assert.deepEqual(await db.getHistory(u.id), old);

  // 新战绩：还没写库也能查到（getHistory 会先写一次）
  db.addHistory(u.id, { game: 'holdem', won: false, delta: -20, at: Date.now() });
  const list = await db.getHistory(u.id);
  assert.equal(list.length, 3);
  assert.deepEqual(list[0].delta, -20);
  assert.deepEqual((await db.getHistory(u.id, { game: 'holdem' })).map((h) => h.delta), [-20, 50]);
  assert.equal((await db.getHistory(u.id, { limit: 1 })).length, 1);

  // 清理：2026-01-01 那条比 2026-01-01 12:00 早
  const n = await db.purgeHistory(Date.UTC(2026, 0, 1, 12));
  assert.ok(n >= 1);
  assert.deepEqual((await db.getHistory(u.id)).map((h) => h.game), ['holdem', 'holdem']);
  await db.close();
});

test('MySQL 内存索引：重新打开后按用户名 / 推荐码 / 下级能查到', { skip: !TEST_CFG && '没有设置 MYSQL_TEST_HOST' }, async () => {
  let db = await MySqlDB.open(TEST_CFG);
  const tag = Date.now().toString(36).toUpperCase();
  const a = db.createUser({ username: `idx${tag}`, nickname: 'a', avatar: 0, coins: 0, stats: {}, refCode: `R${tag}` });
  const b = db.createUser({ username: `idy${tag}`, nickname: 'b', avatar: 0, coins: 0, stats: {}, referrer: a.id });
  await db.close();
  db = await MySqlDB.open(TEST_CFG);
  assert.equal(db.findByUsername(`IDX${tag}`).id, a.id);
  assert.equal(db.findByRefCode(`R${tag}`).id, a.id);
  assert.deepEqual(db.downlinesOf(a.id).map((u) => u.id), [b.id]);
  await db.close();
});

test('MySQL 工单：没结束的启动时读回内存；结束后只在库里；消息按顺序查回', { skip: !TEST_CFG && '没有设置 MYSQL_TEST_HOST' }, async () => {
  let db = await MySqlDB.open(TEST_CFG);
  for (const t of ['tickets', 'ticket_messages']) await db.pool.query(`DELETE FROM ${t}`);
  const at = Date.now();
  const base = { uid: 7, category: 'game', title: '牌局卡住', msgs: 1, userMsgs: 1, lastFrom: 'user', createdAt: at, updatedAt: at, closedAt: null, closedBy: null };
  db.putTicket({ ...base, id: 1001, status: 'open' });
  db.putTicket({ ...base, id: 1002, status: 'closed', closedAt: at, closedBy: 'kefu01' });
  db.addTicketMessage({ id: 5001, ticket: 1001, uid: 7, sender: 'user', text: '第一条', at });
  db.addTicketMessage({ id: 5002, ticket: 1001, uid: 7, sender: 'admin', admin: 'kefu01', text: '第二条', at: at + 1 });
  assert.equal((await db.getTicket(1002)).closedBy, 'kefu01', '查询前先写库');
  await db.close();

  db = await MySqlDB.open(TEST_CFG);
  assert.equal(db.openTicket(1001).title, '牌局卡住');
  assert.equal(db.openTicket(1001).userMsgs, 1);
  assert.equal(db.openTicket(1002), null, '结束的不读进内存');
  assert.deepEqual((await db.ticketsOf(7)).map((t) => t.id), [1002, 1001]);
  assert.deepEqual((await db.getTicketMessages(1001)).map((m) => [m.sender, m.admin, m.text]), [['user', null, '第一条'], ['admin', 'kefu01', '第二条']]);
  await db.close();
});
