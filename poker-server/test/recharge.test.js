/**
 * @file USDT 充值测试：金额换算、gwallet 签名与推送验签、入账去重、对账翻页、充值地址缓存
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from '../src/lobby.js';
import { sign, verifyNotify, createGwallet } from '../src/gwallet.js';
import { RechargeService, chainsOpen, setChainsOpen } from '../src/recharge.js';
import { usdtToBeans, BEANS_PER_USDT, usdtToUnits, formatUsdt } from '../../shared/currency.js';
import { fakeClock, memDB } from './helpers.js';

const SECRET = 'test-secret';

/** 假的 gwallet：记录调用，按 depositId 升序分页返回 deposits */
function fakeGw(deposits = []) {
  const calls = [];
  return {
    appId: 'g1', appSecret: SECRET, calls,
    async addresses(userId, chains) {
      calls.push(['addresses', userId, chains]);
      return chains.map((chain) => ({ chain, address: chain === 'tron' ? `T${userId}` : `0x${userId}` }));
    },
    async deposits(afterId, limit) {
      calls.push(['deposits', afterId, limit]);
      return deposits.filter((d) => d.depositId > afterId).slice(0, limit);
    },
  };
}

function setup(gw = fakeGw()) {
  const db = memDB();
  const events = [];
  const lobby = new Lobby({ db, clock: fakeClock(), tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser: (uid, ev, data) => events.push({ uid, ev, data }), emitToLobby() {} });
  const u = db.createUser({ username: 'alice', nickname: 'A', avatar: 0, coins: 100, stats: {} });
  const recharge = new RechargeService({ db, lobby, gw });
  return { db, lobby, events, u, recharge, gw };
}

/** 一条 deposit.confirmed */
const dep = (depositId, userId, amount, extra = {}) => ({
  event: 'deposit.confirmed', depositId, appId: 'g1', userId: String(userId), chain: 'tron', token: 'USDT',
  txHash: `0x${depositId}`, logIndex: 0, amount, ...extra,
});

test('USDT → 趣豆换算：字符串计算，零头舍去', () => {
  assert.equal(BEANS_PER_USDT, 1000);
  assert.equal(usdtToBeans('12.5'), 12500);
  assert.equal(usdtToBeans('1'), 1000);
  assert.equal(usdtToBeans('0.1234'), 123);
  assert.equal(usdtToBeans('0.000000000000000001'), 0); // BSC 18 位小数
  assert.equal(usdtToBeans('100.999999'), 100999);
  for (const bad of ['', '-1', '1e3', 'abc', '1.', '.5', '1.2.3', null]) assert.equal(usdtToBeans(bad), null, String(bad));
});

test('gwallet 签名：和文档算法一致；推送验签', () => {
  const ts = '1796202270';
  const body = '{"a":1}';
  const sig = sign(SECRET, ts, 'POST', '/api/gwallet/notify', body);
  assert.match(sig, /^[0-9a-f]{64}$/);
  const headers = { 'x-app-id': 'g1', 'x-timestamp': ts, 'x-signature': sig };
  const base = { appId: 'g1', secret: SECRET, pathAndQuery: '/api/gwallet/notify', rawBody: body, now: Number(ts) * 1000 };
  assert.ok(verifyNotify({ ...base, header: (h) => headers[h] }));
  assert.ok(!verifyNotify({ ...base, rawBody: '{"a":2}', header: (h) => headers[h] }), 'body 被改');
  assert.ok(!verifyNotify({ ...base, pathAndQuery: '/x', header: (h) => headers[h] }), '路径不同');
  assert.ok(!verifyNotify({ ...base, now: (Number(ts) + 301) * 1000, header: (h) => headers[h] }), '时间超过 300 秒');
  assert.ok(!verifyNotify({ ...base, header: (h) => ({ ...headers, 'x-app-id': 'g2' })[h] }), 'appId 不对');
  assert.ok(!verifyNotify({ ...base, header: (h) => ({ ...headers, 'x-signature': 'zz' })[h] }), '签名格式不对');
});

test('gwallet 客户端：签名用的 body 和发送的 body 是同一个字符串', async () => {
  let req;
  const gw = createGwallet({
    baseUrl: 'https://gw.test/', appId: 'g1', appSecret: SECRET,
    fetch: async (url, opt) => { req = { url, ...opt }; return { ok: true, status: 200, json: async () => ({ code: 0, data: { addresses: [{ chain: 'eth', address: '0xabc' }] } }) }; },
  });
  const list = await gw.addresses('7', ['eth']);
  assert.deepEqual(list, [{ chain: 'eth', address: '0xabc' }]);
  assert.equal(req.url, 'https://gw.test/v1/addresses');
  assert.equal(req.body, '{"userId":"7","chains":["eth"]}');
  const h = req.headers;
  assert.equal(h['X-Signature'], sign(SECRET, h['X-Timestamp'], 'POST', '/v1/addresses', req.body));

  const bad = createGwallet({ baseUrl: 'https://gw.test', appId: 'g1', appSecret: SECRET,
    fetch: async () => ({ ok: false, status: 401, json: async () => ({ code: 401, message: 'bad signature' }) }) });
  await assert.rejects(bad.deposits(0), /401 bad signature/);
});

test('入账：按 depositId 去重，加到 USDT 余额（不直接换趣豆）并推送给用户', async () => {
  const { db, events, u, recharge } = setup();
  const r = await recharge.credit(dep(101, u.id, '12.5'));
  assert.deepEqual(r, { ok: true, credited: true, status: 'credited' });
  assert.equal(db.getUser(u.id).usdt, 12500); // 12.5 USDT
  assert.equal(db.getUser(u.id).coins, 100, '趣豆不变');
  // 重复推送不再加
  assert.equal((await recharge.credit(dep(101, u.id, '12.5'))).credited, false);
  assert.equal(db.getUser(u.id).usdt, 12500);
  const ev = events.find((e) => e.ev === 'recharge');
  assert.equal(ev.uid, u.id);
  assert.equal(ev.data.beans, 12500);
  assert.equal(recharge.history(u.id).length, 1);
});

test('入账：非 USDT、找不到用户、金额格式不对 → 只记录不加趣豆', async () => {
  const { db, u, recharge } = setup();
  assert.equal((await recharge.credit(dep(1, u.id, '5', { token: 'USDC' }))).status, 'unsupported_token');
  assert.equal((await recharge.credit(dep(2, 9999, '5'))).status, 'unknown_user');
  assert.equal((await recharge.credit(dep(3, 'abc', '5'))).status, 'unknown_user');
  assert.equal((await recharge.credit(dep(4, u.id, '5', { chain: 'polygon' }))).status, 'unsupported_chain');
  assert.equal((await recharge.credit(dep(5, u.id, '1e3'))).status, 'bad_amount');
  assert.equal((await recharge.credit({ depositId: 'x' })).status, 'invalid');
  assert.equal(db.getUser(u.id).coins, 100);
  assert.equal(db.getUser(u.id).usdt || 0, 0);
  assert.deepEqual(recharge.stats(), { count: 0, usdt: 0, beans: 0, unhandled: 5 });
});

test('最低充值 1 USDT：少于 1 USDT 只记录（below_min）不入账，推送和通知玩家，不算待人工处理；正好 1 USDT 入账', async () => {
  const { db, u, recharge, events } = setup();
  const sent = [];
  recharge.notifier = { depositBelowMin: (rec) => sent.push(['below', rec.depositId]), depositCredited: (rec) => sent.push(['ok', rec.depositId]) };
  assert.deepEqual(await recharge.credit(dep(1, u.id, '0.999')), { ok: true, credited: false, status: 'below_min' });
  assert.equal(db.getUser(u.id).usdt || 0, 0);
  assert.equal(db.getDeposit(1).beans, 0);
  assert.equal(db.getDeposit(1).status, 'below_min');
  assert.deepEqual(events.find((e) => e.ev === 'recharge').data.status, 'below_min');
  assert.equal((await recharge.credit(dep(1, u.id, '0.999'))).credited, false, '重复推送还是不入账');
  assert.equal((await recharge.credit(dep(2, u.id, '1'))).status, 'credited');
  assert.equal(db.getUser(u.id).usdt, 1000);
  assert.deepEqual(sent, [['below', 1], ['ok', 2]]);
  assert.deepEqual(recharge.stats(), { count: 1, usdt: 1, beans: 1000, unhandled: 0 });
});

test('对账：从游标开始翻页拉取，补入账漏掉的推送，已推送过的不重复', async () => {
  const list = Array.from({ length: 450 }, (_, i) => dep(i + 1, 1, '1'));
  const gw = fakeGw(list);
  const { db, u, recharge } = setup(gw);
  assert.equal(u.id, 1);
  await recharge.credit(list[9]); // 第 10 笔已经通过推送入账
  const n = await recharge.sync();
  assert.equal(n, 449);
  assert.equal(db.getUser(u.id).usdt, 450 * 1000);
  assert.deepEqual(recharge.stats(), { count: 450, usdt: 450, beans: 450000, unhandled: 0 });
  assert.equal(db.getMeta('gwalletCursor'), 450);
  assert.deepEqual(gw.calls.map((c) => c[1]), [0, 200, 400]);
  // 再对一次：从 450 开始，没有新记录
  assert.equal(await recharge.sync(), 0);
  assert.equal(gw.calls.at(-1)[1], 450);
});

test('充值地址：第一次向 gwallet 申请，之后用缓存', async () => {
  const { db, u, recharge, gw } = setup();
  const a = await recharge.addresses(u.id);
  assert.deepEqual(a.map((c) => c.chain), ['tron', 'bsc', 'eth']);
  assert.equal(a.find((c) => c.chain === 'tron').address, `T${u.id}`);
  await recharge.addresses(u.id);
  assert.equal(gw.calls.filter((c) => c[0] === 'addresses').length, 1);
  assert.equal(db.getUser(u.id).depositAddresses.eth, `0x${u.id}`);
});

test('没配置 gwallet：充值关闭', async () => {
  const { recharge } = setup(null);
  assert.equal(recharge.enabled, false);
  await assert.rejects(recharge.addresses(1), /未开启/);
  assert.equal(await recharge.sync(), 0);
});

test('USDT 余额：单位换算和显示', () => {
  assert.equal(usdtToUnits('12.5'), 12500);
  assert.equal(usdtToUnits('0.0019'), 1);
  assert.equal(usdtToUnits('100.999999999999999999'), 100999);
  for (const bad of ['', '-1', '1e3', 'abc', '.5', null, '1234567890123']) assert.equal(usdtToUnits(bad), null, String(bad));
  assert.equal(formatUsdt(12500), '12.5');
  assert.equal(formatUsdt(1), '0.001');
  assert.equal(formatUsdt(1234000), '1,234');
  assert.equal(formatUsdt(0), '0');
});

test('兑换：USDT 余额 1:1000 换成趣豆，余额不足 / 数量不对时报错，记录兑换日志', async () => {
  const { db, events, u, recharge } = setup();
  await recharge.credit(dep(1, u.id, '3.25'));
  events.length = 0;
  assert.deepEqual(await recharge.exchange(u.id, 1000), { ok: true, units: 1000, beans: 1000 });
  assert.equal(db.getUser(u.id).usdt, 2250);
  assert.equal(db.getUser(u.id).coins, 100 + 1000);
  assert.ok((await recharge.exchange(u.id, 2251)).error, '超过余额');
  assert.ok((await recharge.exchange(u.id, 0)).error);
  assert.ok((await recharge.exchange(u.id, -5)).error);
  assert.ok((await recharge.exchange(u.id, 1.5)).error);
  assert.ok((await recharge.exchange(9999, 1)).error);
  assert.deepEqual(await recharge.exchange(u.id, 2250), { ok: true, units: 2250, beans: 2250 });
  const after = db.getUser(u.id);
  assert.equal(after.usdt, 0);
  assert.equal(after.coins, 100 + 3250);
  assert.deepEqual(after.exchanges.map((x) => [x.usdt, x.beans]), [[2250, 2250], [1000, 1000]]);
  await Promise.resolve(); // 等 markDirty 的微任务推送
  assert.ok(events.some((e) => e.ev === 'me' && e.uid === u.id), '兑换后推送新的余额');
});

test('兑换回 USDT：1000 趣豆 = 1 USDT，趣豆不足 / 数量不对时报错，和正向兑换共用记录', async () => {
  const { db, events, u, recharge } = setup();
  await recharge.credit(dep(1, u.id, '3.5'));
  await recharge.exchange(u.id, 3500);
  db.updateUser(u.id, { coins: 3500, bonus: 0 });
  events.length = 0;
  assert.deepEqual(await recharge.exchangeToUsdt(u.id, 2500), { ok: true, units: 2500, beans: 2500 });
  assert.equal(db.getUser(u.id).coins, 1000);
  assert.equal(db.getUser(u.id).usdt, 2500);
  await Promise.resolve(); // 等 markDirty 的微任务推送
  const me = events.filter((e) => e.ev === 'me' && e.uid === u.id).at(-1);
  assert.deepEqual([me?.data.coins, me?.data.usdt, me?.data.redeemable], [1000, 2500, 1000], '推送的是扣豆、加 USDT 之后的余额');
  assert.ok((await recharge.exchangeToUsdt(u.id, 1001)).error, '超过趣豆余额');
  assert.ok((await recharge.exchangeToUsdt(u.id, 0)).error);
  assert.ok((await recharge.exchangeToUsdt(u.id, -5)).error);
  assert.ok((await recharge.exchangeToUsdt(u.id, 1.5)).error);
  assert.ok((await recharge.exchangeToUsdt(9999, 1)).error);
  assert.equal(db.getUser(u.id).coins, 1000, '失败的不扣趣豆');
  // 换回去再换回来，数额不变
  await recharge.exchange(u.id, 2500);
  assert.equal(db.getUser(u.id).coins, 3500);
  assert.equal(db.getUser(u.id).usdt, 0);
  const log = db.getUser(u.id).exchanges;
  assert.deepEqual(log.slice(0, 2).map((x) => [x.to || 'beans', x.usdt, x.beans]), [['beans', 2500, 2500], ['usdt', 2500, 2500]]);
});

test('兑换回 USDT：只有充值过的能换；打卡、任务、后台送的不能换，输了先扣送的，赢来的能换', async () => {
  const { db, lobby, u, recharge } = setup();
  db.updateUser(u.id, { coins: 0 });
  lobby.giftCoins(u.id, 300); // 打卡送的
  assert.equal(db.getUser(u.id).bonus, 300);
  assert.match((await recharge.exchangeToUsdt(u.id, 100)).error, /充值/, '没充值过不能换');
  assert.equal(lobby.publicUser(db.getUser(u.id)).redeemable, 0);

  await recharge.credit(dep(1, u.id, '2'));
  await recharge.exchange(u.id, 2000);
  assert.equal(db.getUser(u.id).coins, 2300);
  assert.equal(lobby.redeemable(db.getUser(u.id)), 2000, '充值换来的能换，送的 300 不能');
  assert.match((await recharge.exchangeToUsdt(u.id, 2100)).error, /最多能换回 2000/);

  // 真人对局输 500：先扣送的 300
  lobby.wallet.take(u.id, 500);
  lobby.wallet.stat(u.id, 'doudizhu', false, { delta: -500 });
  assert.equal(db.getUser(u.id).bonus, 0);
  assert.equal(lobby.redeemable(db.getUser(u.id)), 1800);
  // 赢来的能换
  lobby.wallet.give(u.id, 400);
  lobby.wallet.stat(u.id, 'doudizhu', true, { delta: 400 });
  assert.equal(lobby.redeemable(db.getUser(u.id)), 2200);

  // 人机对战不结算，不动 bonus；后台加豆算送的，后台扣豆先扣送的
  lobby.giftCoins(u.id, 200);
  lobby.wallet.stat(u.id, 'doudizhu', false, { delta: -200, practice: true });
  assert.equal(db.getUser(u.id).bonus, 200);
  lobby.adjustCoins(u.id, 100, { reason: '补偿' });
  assert.equal(db.getUser(u.id).bonus, 300);
  lobby.adjustCoins(u.id, -50, { reason: '扣回' });
  assert.equal(db.getUser(u.id).bonus, 250);
  assert.equal(lobby.redeemable(db.getUser(u.id)), 2200);

  assert.deepEqual(await recharge.exchangeToUsdt(u.id, 2200), { ok: true, units: 2200, beans: 2200 });
  assert.equal(db.getUser(u.id).coins, 250, '剩下的都是送的');
  assert.equal(lobby.redeemable(db.getUser(u.id)), 0);
});

test('老用户补 bonus：没充值过的全算送的，充值过的减去兑换来的，只做一次', async () => {
  const { db, lobby, u, recharge } = setup();
  const b = db.createUser({ username: 'bob', nickname: 'B', avatar: 0, coins: 800, stats: {} });
  await recharge.credit(dep(1, b.id, '1'));
  await recharge.exchange(b.id, 1000); // bob 余额 1800，其中 1000 是兑换来的
  db.updateUser(u.id, { bonus: undefined });
  db.updateUser(b.id, { bonus: undefined });
  db.setMeta('bonusInit', null);
  assert.equal(recharge.initBonus(), 2);
  assert.equal(db.getUser(u.id).bonus, 100, '没充值过：余额全算送的');
  assert.equal(db.getUser(b.id).bonus, 800);
  assert.equal(lobby.redeemable(db.getUser(b.id)), 1000);
  db.updateUser(b.id, { bonus: undefined });
  assert.equal(recharge.initBonus(), 0, '只做一次');
});

test('趣豆流水：USDT 互换、打卡、后台调整各记一条，带变动后的余额；机器人不记', async () => {
  const { db, lobby, u, recharge } = setup();
  await recharge.credit(dep(1, u.id, '2'));
  await recharge.exchange(u.id, 2000); // 100 + 2000
  await recharge.exchangeToUsdt(u.id, 500); // 1600
  lobby.giftCoins(u.id, 30, 'checkin', '连签第 1 天'); // 1630
  assert.ok(lobby.adjustCoins(u.id, -130, { reason: '扣回' }).ok); // 1500
  assert.deepEqual(db.data.coinLog[u.id].map((c) => [c.kind, c.delta, c.balance, c.note]), [
    ['exchange', 2000, 2100, '2 USDT 换趣豆'],
    ['redeem', -500, 1600, '换回 0.5 USDT'],
    ['checkin', 30, 1630, '连签第 1 天'],
    ['admin', -130, 1500, '扣回'],
  ]);
  assert.deepEqual(db.data.usdtLog[u.id].map((c) => [c.kind, c.delta, c.balance, c.note]), [
    ['exchange', -2000, 0, '换成 2000 趣豆'],
    ['redeem', 500, 500, '500 趣豆换回'],
  ]);
  // 机器人不记
  const bot = db.createUser({ username: '#b', nickname: 'b', bot: true, avatar: 0, coins: 100, stats: {} });
  lobby.logCoins(bot.id, 'fee', -10);
  assert.equal(db.data.coinLog[bot.id], undefined);
});

test('补老流水：兑换记录补进趣豆和 USDT 流水，返佣补进 USDT 流水；余额为空；已记过的不重复，只做一次', async () => {
  const { db, u, recharge } = setup();
  await recharge.credit(dep(1, u.id, '2'));
  await recharge.exchange(u.id, 1000); // 流水上线后的：已经记过
  const old = [{ at: 5, usdt: 1000, beans: 1000 }, { at: 9, usdt: 300, beans: 300, to: 'usdt' }];
  db.updateUser(u.id, {
    exchanges: [...db.getUser(u.id).exchanges, ...old.slice().reverse()],
    refLog: [{ at: 7, level: 2, fromId: 42, fromName: '小B', deposit: 10000, amount: 200, depositId: 3 }],
  });
  assert.deepEqual(await recharge.initLedger(), { coin: 2, usdt: 3 });
  assert.deepEqual(db.data.coinLog[u.id].map((c) => [c.kind, c.delta, c.balance, c.at]).slice(1), [['exchange', 1000, null, 5], ['redeem', -300, null, 9]]);
  const ul = db.data.usdtLog[u.id];
  assert.equal(ul.length, 4);
  assert.deepEqual(ul.find((c) => c.kind === 'commission'), { kind: 'commission', at: 7, delta: 200, balance: null, note: '二级伙伴 小B（ID 42）充值 10 USDT，返佣 2%' });
  assert.equal(await recharge.initLedger(), null, '只做一次');
});

test('人工处理未入账的充值：补入账给指定用户（不超过充值金额，算 VIP 累计充值），或标记为不入账；处理过的不能再处理', async () => {
  const { db, u, recharge, events } = setup();
  await recharge.credit(dep(1, 9999, '20')); // 找不到用户
  await recharge.credit(dep(2, u.id, '8', { token: 'USDC' }));
  await recharge.credit(dep(3, u.id, '0.5')); // 低于最低金额：规则不入账，不用人工处理
  await recharge.credit(dep(4, u.id, '5'));
  assert.match((await recharge.resolve(3, { action: 'ignore', note: 'x' })).error, /不需要/);
  assert.match((await recharge.resolve(4, { action: 'ignore', note: 'x' })).error, /不需要/);
  assert.equal((await recharge.resolve(99, { action: 'ignore', note: 'x' })).status, 404);
  assert.match((await recharge.resolve(1, { action: 'credit', uid: u.id, note: '' })).error, /备注/);
  assert.match((await recharge.resolve(1, { action: 'credit', note: '核实' })).error, /用户不存在/);
  assert.match((await recharge.resolve(1, { action: 'credit', uid: u.id, usdt: '20.001', note: '核实' })).error, /不能超过/);
  const before = db.getUser(u.id).usdt;
  const r = await recharge.resolve(1, { action: 'credit', uid: u.id, usdt: '20', note: '玩家填错 ID，客服核实', admin: 'admin1' });
  assert.equal(r.deposit.status, 'credited');
  assert.equal(db.getUser(u.id).usdt - before, 20_000);
  assert.equal(db.getUser(u.id).vipPaid, 25_000, '5 + 20');
  const rec = db.getDeposit(1);
  assert.equal(rec.uid, u.id);
  assert.equal(rec.handledBy, 'admin1');
  assert.match(rec.handleNote, /原状态 unknown_user/);
  assert.ok(db.depositsOf(u.id).some((d) => d.depositId === 1), '按用户的索引也更新了');
  assert.ok(events.some((e) => e.ev === 'recharge' && e.data.depositId === 1));
  assert.match((await recharge.resolve(1, { action: 'credit', note: '再来' })).error, /不需要/);
  // USDC：已原路退回，标记不入账
  const r2 = await recharge.resolve(2, { action: 'ignore', note: '已原路退回', admin: 'admin1' });
  assert.equal(r2.deposit.status, 'ignored');
  assert.equal(db.getUser(u.id).usdt - before, 20_000);
});

test('开放网络：默认全开；后台只开 TRON 后充值页只显示 TRON 地址，但关掉的链上的充值照常入账', async () => {
  const { db, u, recharge, gw } = setup();
  assert.deepEqual(chainsOpen(db), ['tron', 'bsc', 'eth']);
  assert.deepEqual((await recharge.addresses(u.id)).map((c) => c.chain), ['tron', 'bsc', 'eth']);

  assert.match(setChainsOpen(db, []).error, /至少/);
  assert.match(setChainsOpen(db, ['tron', 'xx']).error, /网络不对/);
  assert.match(setChainsOpen(db, { deposit: ['tron'] }).error, /网络不对/);
  // 顺序按 CHAINS 排，重复的去掉
  assert.deepEqual(setChainsOpen(db, ['eth', 'tron', 'eth']).chains, ['tron', 'eth']);
  assert.deepEqual(setChainsOpen(db, ['tron']).chains, ['tron']);
  assert.deepEqual(chainsOpen(db), ['tron']);

  const list = await recharge.addresses(u.id);
  assert.deepEqual(list.map((c) => [c.chain, c.address]), [['tron', `T${u.id}`]]);
  assert.equal(gw.calls.filter((c) => c[0] === 'addresses').length, 1, '地址用缓存，不重新分配');

  // 玩家以前存了 BSC 地址并充值：照常入账
  const r = await recharge.credit(dep(201, u.id, '5', { chain: 'bsc' }));
  assert.equal(r.credited, true);
  assert.equal(db.getUser(u.id).usdt, 5000);
  // 充值记录里照样能看到这笔
  assert.equal(recharge.history(u.id)[0].chain, 'bsc');
});

test('开放网络：兼容早先充值、提现分开设置时存的 { deposit, withdraw }（按充值的算）', () => {
  const { db } = setup();
  db.setMeta('chainsOpen', { deposit: ['bsc'], withdraw: ['tron', 'bsc'] });
  assert.deepEqual(chainsOpen(db), ['bsc']);
});

test('注册赠送 1000 趣豆：计入 bonus，能在游戏里用，充值过也不能换回 USDT', async () => {
  const { db, lobby, recharge } = setup();
  const u = db.createUser({ username: 'newbie', nickname: 'N', avatar: 0, coins: 0, bonus: 0, stats: {} });
  lobby.giftCoins(u.id, 1000, 'register', '注册赠送');
  assert.equal(db.getUser(u.id).coins, 1000);
  assert.equal(db.getUser(u.id).bonus, 1000);
  assert.equal(db.data.coinLog[u.id].at(-1).kind, 'register');
  // 充值 2 USDT 并换成 2000 趣豆：能换回的只有这 2000
  await recharge.credit(dep(301, u.id, '2'));
  assert.ok((await recharge.exchange(u.id, 2000)).ok);
  assert.equal(db.getUser(u.id).coins, 3000);
  assert.equal(lobby.redeemable(db.getUser(u.id)), 2000);
  assert.match((await recharge.exchangeToUsdt(u.id, 3000)).error, /最多能换回 2000 趣豆：注册、打卡、任务送的/);
  assert.ok((await recharge.exchangeToUsdt(u.id, 2000)).ok);
  assert.equal(db.getUser(u.id).coins, 1000, '送的 1000 留在余额里，只能玩');
});
