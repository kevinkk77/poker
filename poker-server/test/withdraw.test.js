/**
 * @file USDT 提现测试：手续费、校验、先扣余额再提交、400 退回、超时不退并用同一单号重试、
 * 推送 / 对账更新结果、失败和拒绝只退一次、gwallet 客户端的提现接口
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from '../src/lobby.js';
import { createGwallet } from '../src/gwallet.js';
import { WithdrawService, withdrawScope, withdrawFees, setWithdrawFees } from '../src/withdraw.js';
import { setChainsOpen } from '../src/recharge.js';
import { withdrawFee, unitsToAmount } from '../../shared/currency.js';
import { fakeClock, memDB } from './helpers.js';

const TRON = 'TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8';
const EVM = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';

/** gwallet 报错 */
const gwError = (status, message) => Object.assign(new Error(`gwallet → ${status} ${message}`), { status, gwMessage: message });

/**
 * 假的 gwallet：记下所有提现单；mode 决定下一次提交的结果
 *   ok → 受理（status 默认 pending）；400 → 参数不通过；timeout → 超时（但可以设置 landed 表示其实已经受理）
 */
function fakeGw() {
  const store = new Map();
  let nextId = 1;
  const gw = {
    appId: 'g1', appSecret: 's',
    mode: 'ok', landed: false, status: 'pending', submits: [],
    store,
    async withdraw(body) {
      gw.submits.push(body);
      const mode = gw.mode;
      if (mode === '400') throw gwError(400, 'to address is invalid');
      if (mode === 'timeout' && !gw.landed) throw gwError(undefined, 'timeout');
      let w = store.get(body.requestId);
      if (!w) { w = { withdrawalId: nextId++, ...body, status: gw.status, reason: null, txHash: null }; store.set(body.requestId, w); }
      if (mode === 'timeout') throw gwError(undefined, 'timeout'); // 受理了但我们没收到响应
      return { ...w };
    },
    async withdrawalByRequestId(requestId) {
      const w = store.get(requestId);
      return w ? { ...w } : null;
    },
  };
  return gw;
}

function setup(usdt = 200_000, { audit = false } = {}) {
  const db = memDB();
  const events = [];
  const lobby = new Lobby({ db, clock: fakeClock(), tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser: (uid, ev, data) => events.push({ uid, ev, data }), emitToLobby() {} });
  const u = db.createUser({ username: 'alice', nickname: 'A', avatar: 0, coins: 100, stats: {}, usdt });
  const gw = fakeGw();
  const w = new WithdrawService({ db, lobby, gw });
  if (!audit) db.setMeta('withdrawAudit', { on: false }); // 大部分测试只测出款流程，不走审核
  return { db, lobby, events, u, gw, w, bal: () => db.getUser(u.id).usdt };
}

test('提现手续费基础 5%：提现 100 到账 95；零头向上取整到 0.001', () => {
  assert.deepEqual(withdrawFee(100_000), { fee: 5_000, net: 95_000 });
  assert.deepEqual(withdrawFee(10_005), { fee: 501, net: 9504 });
  assert.deepEqual(withdrawFee(10_005, 10), { fee: 1001, net: 9004 });
  assert.equal(unitsToAmount(90_000), '90');
  assert.equal(unitsToAmount(9004), '9.004');
  assert.equal(unitsToAmount(12_500), '12.5');
});

test('提现：校验网络、地址、数量、余额', async () => {
  const { w, u, gw, bal } = setup(50_000);
  assert.match((await w.request(u.id, { chain: 'xx', to: TRON, units: 20_000 })).error, /网络/);
  assert.match((await w.request(u.id, { chain: 'tron', to: EVM, units: 20_000 })).error, /地址/);
  assert.match((await w.request(u.id, { chain: 'bsc', to: TRON, units: 20_000 })).error, /TRON 地址/);
  // 格式对但校验位不对（抄错一个字符）
  assert.match((await w.request(u.id, { chain: 'tron', to: `${TRON.slice(0, -1)}M`, units: 20_000 })).error, /校验失败/);
  assert.match((await w.request(u.id, { chain: 'eth', to: EVM.replace('C02aaA', 'C02AAA'), units: 20_000 })).error, /校验失败/);
  assert.match((await w.request(u.id, { chain: 'tron', to: TRON, units: 9_999 })).error, /最少/);
  assert.match((await w.request(u.id, { chain: 'tron', to: TRON, units: 10_000_001 })).error, /最多/);
  assert.match((await w.request(u.id, { chain: 'tron', to: TRON, units: 50_001 })).error, /余额不足/);
  assert.equal(gw.submits.length, 0);
  assert.equal(bal(), 50_000);
});

test('提现：先扣余额再提交；受理后推送完成；重复推送无副作用', async () => {
  const { w, u, gw, db, bal, events } = setup();
  const r = await w.request(u.id, { chain: 'tron', to: TRON, units: 100_000 });
  assert.ok(r.ok);
  assert.equal(bal(), 100_000);
  assert.deepEqual(gw.submits[0], { requestId: r.withdrawal.requestId, userId: String(u.id), chain: 'tron', token: 'USDT', to: TRON, amount: '95' });
  const rec = db.getWithdrawal(r.withdrawal.requestId);
  assert.equal(rec.status, 'pending');
  assert.equal(rec.fee, 5_000);
  assert.equal(rec.net, 95_000);
  const push = { event: 'withdrawal.completed', ...gw.store.get(rec.requestId), status: 'done', txHash: '0xabc' };
  await w.notify(push);
  await w.notify(push);
  assert.equal(rec.status, 'done');
  assert.equal(rec.txHash, '0xabc');
  assert.equal(bal(), 100_000);
  assert.ok(events.some((e) => e.ev === 'withdraw' && e.data.status === 'done'));
  assert.equal(w.history(u.id)[0].status, 'done');
});

test('提现：gwallet 返回 400（没有建单）→ 退回余额', async () => {
  const { w, u, gw, db, bal } = setup();
  gw.mode = '400';
  const r = await w.request(u.id, { chain: 'eth', to: EVM, units: 50_000 });
  assert.ok(r.ok);
  const rec = db.getWithdrawal(r.withdrawal.requestId);
  assert.equal(rec.status, 'refused');
  assert.equal(rec.reason, 'to address is invalid');
  assert.equal(bal(), 200_000);
});

test('提现：失败 / 拒绝的推送退回余额，只退一次；推送里 userId 对不上的忽略', async () => {
  const { w, u, gw, db, bal } = setup();
  gw.status = 'review';
  const r = await w.request(u.id, { chain: 'tron', to: TRON, units: 100_000 });
  const rec = db.getWithdrawal(r.withdrawal.requestId);
  assert.equal(rec.status, 'review');
  const base = gw.store.get(rec.requestId);
  await w.notify({ event: 'withdrawal.rejected', ...base, userId: '999', status: 'rejected' });
  assert.equal(rec.status, 'review', '别人的推送不算');
  await w.notify({ event: 'withdrawal.rejected', ...base, status: 'rejected', reason: '风控拒绝' });
  await w.notify({ event: 'withdrawal.rejected', ...base, status: 'rejected', reason: '风控拒绝' });
  await w.notify({ event: 'withdrawal.completed', ...base, status: 'done' }); // 最终状态不会再变
  assert.equal(rec.status, 'rejected');
  assert.equal(rec.reason, '风控拒绝');
  assert.equal(bal(), 200_000);
});

test('提现：超时不退余额；对账查不到就用同一个单号重新提交，查到了就以查询为准', async () => {
  // 1. 真的没受理
  {
    const { w, u, gw, db, bal } = setup();
    gw.mode = 'timeout';
    const r = await w.request(u.id, { chain: 'tron', to: TRON, units: 100_000 });
    const rec = db.getWithdrawal(r.withdrawal.requestId);
    assert.equal(rec.status, 'submitting');
    assert.equal(bal(), 100_000, '结果不确定，不能退');
    gw.mode = 'ok';
    await w.sync();
    assert.equal(gw.submits.length, 2);
    assert.equal(gw.submits[1].requestId, rec.requestId, '同一个单号');
    assert.equal(rec.status, 'pending');
    // 对账拿到最终结果
    gw.store.get(rec.requestId).status = 'failed';
    gw.store.get(rec.requestId).reason = 'tx reverted';
    assert.equal(await w.sync(), 1);
    assert.equal(rec.status, 'failed');
    assert.equal(bal(), 200_000);
  }
  // 2. 其实已经受理了：对账查询到，不再提交
  {
    const { w, u, gw, db } = setup();
    gw.mode = 'timeout';
    gw.landed = true;
    const r = await w.request(u.id, { chain: 'tron', to: TRON, units: 100_000 });
    const rec = db.getWithdrawal(r.withdrawal.requestId);
    assert.equal(rec.status, 'submitting');
    await w.sync();
    assert.equal(gw.submits.length, 1);
    assert.equal(rec.status, 'pending');
    assert.equal(rec.withdrawalId, 1);
  }
});

test('gwallet 客户端：提现 POST 签名发送；按单号查询 404 返回 null', async () => {
  const reqs = [];
  const fetch = async (url, opt) => {
    reqs.push({ url, opt });
    if (url.includes('requestId=wd_x')) return new Response(JSON.stringify({ code: 404, message: 'withdrawal not found' }), { status: 404 });
    return new Response(JSON.stringify({ code: 0, data: { withdrawalId: 7, requestId: 'wd_1', status: 'pending' } }), { status: 201 });
  };
  const gw = createGwallet({ baseUrl: 'https://gw.test/', appId: 'g1', appSecret: 's', fetch });
  const d = await gw.withdraw({ requestId: 'wd_1', userId: '1', chain: 'tron', token: 'USDT', to: TRON, amount: '9' });
  assert.equal(d.withdrawalId, 7);
  assert.equal(reqs[0].url, 'https://gw.test/v1/withdrawals');
  assert.equal(reqs[0].opt.method, 'POST');
  assert.equal(JSON.parse(reqs[0].opt.body).amount, '9');
  assert.equal(await gw.withdrawalByRequestId('wd_x'), null);
  const bad = createGwallet({ baseUrl: 'https://gw.test', appId: 'g1', appSecret: 's',
    fetch: async () => new Response(JSON.stringify({ code: 400, message: 'invalid amount' }), { status: 400 }) });
  await assert.rejects(bad.withdraw({}), (e) => e.status === 400 && e.gwMessage === 'invalid amount');
});

test('提现手续费按 VIP：普通~钻石 5%，星钻 4%、星耀 3%、王者 2%、传奇 1%', async () => {
  const { db, u, w, gw } = setup(1_000_000);
  for (const [vip, pct] of [[0, 5], [11, 5], [12, 5], [13, 5], [14, 4], [16, 3], [17, 2], [18, 1]]) {
    db.updateUser(u.id, { vip });
    assert.equal(w.config(u.id).feePct, pct, `VIP${vip}`);
  }
  const r = await w.request(u.id, { chain: 'tron', to: TRON, units: 100_000 });
  assert.deepEqual([r.withdrawal.fee, r.withdrawal.net], [1000, 99000]);
  assert.equal(gw.submits[0].amount, '99');
});

test('提现手续费后台可改：校验（0 ~ 50、一位小数、段位越高不能越贵、要填全）、存 meta、下一笔起生效、大厅数据带上', async () => {
  const { db, lobby, u, w } = setup(1_000_000);
  const all = (n) => Object.fromEntries(['normal', 'bronze', 'silver', 'gold', 'platinum', 'diamond', 'stardiamond', 'starglory', 'king', 'legend'].map((g) => [g, n]));
  assert.deepEqual(withdrawFees(db), { normal: 5, bronze: 5, silver: 5, gold: 5, platinum: 5, diamond: 5, stardiamond: 4, starglory: 3, king: 2, legend: 1 });
  assert.deepEqual(lobby.lobbySummary().withdrawFees, withdrawFees(db));
  for (const bad of [null, { normal: 5 }, all(-1), all(51), all(1.25), all('x'), { ...all(3), legend: 4 }, { ...all(3), normal: '' }]) {
    assert.ok(setWithdrawFees(db, bad).error, JSON.stringify(bad));
  }
  assert.equal(db.getMeta('withdrawFees'), undefined, '不合法的不存');
  const r = setWithdrawFees(db, { ...all(6), stardiamond: 4.5, starglory: '3', king: 2, legend: 0 });
  assert.deepEqual(r, { ok: true, fees: { ...all(6), stardiamond: 4.5, starglory: 3, king: 2, legend: 0 } });
  assert.deepEqual(db.getMeta('withdrawFees'), r.fees);
  assert.equal(lobby.lobbySummary().withdrawFees.normal, 6);
  assert.equal(w.config(u.id).feePct, 6);
  db.updateUser(u.id, { vip: 18 });
  assert.equal(w.config(u.id).feePct, 0, '传奇改成 0：免手续费');
  const done = await w.request(u.id, { chain: 'tron', to: TRON, units: 100_000 });
  assert.deepEqual([done.withdrawal.fee, done.withdrawal.net], [0, 100_000]);
});


test('提现审核：首次提现、单笔大额、新注册、当天笔数多的先停在 audit，不提交 gwallet；对账也不碰它', async () => {
  const { db, u, gw, w, bal } = setup(2_000_000, { audit: true });
  assert.deepEqual(w.auditRules(), { on: true, minUsdt: 500, newDays: 7, dailyCount: 3, first: true });
  db.updateUser(u.id, { createdAt: Date.now() - 30 * 86400e3 });
  const r = await w.request(u.id, { chain: 'tron', to: TRON, units: 100_000 });
  assert.equal(r.withdrawal.status, 'audit');
  assert.equal(db.getWithdrawal(r.withdrawal.requestId).auditReason, '首次提现');
  assert.equal(gw.submits.length, 0);
  assert.equal(bal(), 1_900_000, '余额已扣');
  await w.sync();
  assert.equal(gw.submits.length, 0, '对账不提交待审核的');
  // 新注册 + 大额
  db.updateUser(u.id, { createdAt: Date.now() - 86400e3 });
  const r2 = await w.request(u.id, { chain: 'tron', to: TRON, units: 500_000 });
  assert.equal(db.getWithdrawal(r2.withdrawal.requestId).auditReason, '单笔 ≥ 500 USDT；注册不满 7 天');
  // 关掉规则就直接出款；后台单独标记的玩家照样审核
  assert.match(w.setAuditRules({ on: true, minUsdt: -1 }).error, /单笔/);
  assert.ok(w.setAuditRules({ on: false, minUsdt: 500, newDays: 7, dailyCount: 3, first: true }).ok);
  const r3 = await w.request(u.id, { chain: 'tron', to: TRON, units: 100_000 });
  assert.equal(r3.withdrawal.status, 'pending');
  w.setAuditRules({ on: true, minUsdt: 0, newDays: 0, dailyCount: 0, first: false });
  db.updateUser(u.id, { withdrawAudit: true });
  assert.equal((await w.request(u.id, { chain: 'tron', to: TRON, units: 100_000 })).withdrawal.status, 'audit');
});

test('提现审核：当天第 4 笔起审核（失败退回的不算）', async () => {
  const { db, u, w } = setup(2_000_000, { audit: true });
  w.setAuditRules({ on: true, minUsdt: 0, newDays: 0, dailyCount: 3, first: false });
  for (let i = 0; i < 3; i++) assert.equal((await w.request(u.id, { chain: 'tron', to: TRON, units: 50_000 })).withdrawal.status, 'pending');
  const r = await w.request(u.id, { chain: 'tron', to: TRON, units: 50_000 });
  assert.equal(r.withdrawal.status, 'audit');
  assert.equal(db.getWithdrawal(r.withdrawal.requestId).auditReason, '当天第 4 笔起');
});

test('提现审核：通过后提交 gwallet，记下审核人；拒绝退回余额，原因带给玩家；不在待审核的不能再审', async () => {
  const { db, u, gw, w, bal, events } = setup(1_000_000, { audit: true });
  db.updateUser(u.id, { withdrawAudit: true }); // 两笔都要审核
  const a = (await w.request(u.id, { chain: 'tron', to: TRON, units: 100_000 })).withdrawal;
  const b = (await w.request(u.id, { chain: 'tron', to: TRON, units: 200_000 })).withdrawal;
  assert.equal(bal(), 700_000);
  const ok = await w.approve(a.requestId, 'admin1');
  assert.equal(ok.withdrawal.status, 'pending');
  assert.equal(gw.submits.length, 1);
  assert.equal(db.getWithdrawal(a.requestId).auditBy, 'admin1');
  assert.ok(db.getWithdrawal(a.requestId).auditAt);
  assert.match((await w.approve(a.requestId, 'admin1')).error, /不在待审核/);
  assert.match((await w.reject(b.requestId, 'admin1', '  ')).error, /原因/);
  const no = await w.reject(b.requestId, 'admin1', '地址可疑');
  assert.equal(no.withdrawal.status, 'rejected');
  assert.equal(no.withdrawal.reason, '审核未通过：地址可疑');
  assert.equal(bal(), 900_000, '拒绝的退回');
  assert.match((await w.reject(b.requestId, 'admin1', 'x')).error, /不在待审核/);
  assert.equal(bal(), 900_000, '只退一次');
  assert.equal((await w.approve('nope', 'k')).status, 404);
  assert.ok(events.some((e) => e.ev === 'withdraw' && e.data.status === 'rejected'));
});

test('提现：verify（邮箱验证码）在其他校验之后、扣余额之前调用；不通过不扣余额', async () => {
  const { w, u, gw, bal } = setup();
  let calls = 0;
  const bad = () => { calls++; return '验证码不对'; };
  // 金额不对时不调 verify（不会白白用掉验证码）
  assert.match((await w.request(u.id, { chain: 'tron', to: TRON, units: 1 }, { verify: bad })).error, /最少/);
  assert.equal(calls, 0);
  assert.match((await w.request(u.id, { chain: 'tron', to: TRON, units: 100_000 }, { verify: bad })).error, /验证码不对/);
  assert.equal(calls, 1);
  assert.equal(bal(), 200_000);
  assert.equal(gw.submits.length, 0);
  let seen = null;
  assert.ok((await w.request(u.id, { chain: 'tron', to: TRON, units: 100_000 }, { verify: (info) => { seen = info; return null; } })).ok);
  assert.equal(bal(), 100_000);
  // verify 拿到这笔提现的信息和 scope（网络 + 地址 + 数量）
  assert.equal(seen.scope, withdrawScope({ chain: 'tron', to: TRON, units: 100_000 }));
  assert.equal(seen.chainName, 'TRON (TRC20)');
  assert.deepEqual([seen.fee, seen.net], [5_000, 95_000]);
});

test('提现 check：只检查不改数据；和 request 的校验一致', () => {
  const { w, u, bal } = setup();
  assert.match(w.check(u.id, { chain: 'xx', to: TRON, units: 100_000 }).error, /网络/);
  assert.match(w.check(u.id, { chain: 'tron', to: 'abc', units: 100_000 }).error, /地址/);
  assert.match(w.check(u.id, { chain: 'tron', to: TRON, units: 300_000 }).error, /余额不足/);
  const ok = w.check(u.id, { chain: 'tron', to: ` ${TRON} `, units: 100_000 });
  assert.equal(ok.to, TRON);
  assert.equal(ok.scope, `tron|${TRON}|100000`);
  assert.equal(bal(), 200_000);
});

test('开放网络：后台关掉的链不显示、不能提现，开着的照常', async () => {
  const { db, w, u, gw, bal } = setup(200_000);
  assert.deepEqual(w.config(u.id).chains.map((c) => c.chain), ['tron', 'bsc', 'eth']);
  setChainsOpen(db, ['tron']);
  assert.deepEqual(w.config(u.id).chains, [{ chain: 'tron', name: 'TRON (TRC20)' }]);
  assert.match(w.check(u.id, { chain: 'bsc', to: EVM, units: 100_000 }).error, /BSC.*暂不支持提现/);
  assert.match((await w.request(u.id, { chain: 'eth', to: EVM, units: 100_000 })).error, /暂不支持提现/);
  assert.equal(gw.submits.length, 0);
  assert.equal(bal(), 200_000);
  const ok = await w.request(u.id, { chain: 'tron', to: TRON, units: 100_000 });
  assert.ok(ok.ok, ok.error);
  assert.equal(ok.withdrawal.chain, 'tron');
  assert.equal(bal(), 100_000);
});
