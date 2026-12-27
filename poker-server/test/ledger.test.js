/**
 * @file 个人中心「财富」页的流水：趣豆流水、USDT 流水（分页、筛选、给玩家看的口径）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from '../src/lobby.js';
import { RechargeService } from '../src/recharge.js';
import { ReferralService } from '../src/referral.js';
import { LedgerService } from '../src/ledger.js';
import { fakeClock, memDB } from './helpers.js';

function setup() {
  const db = memDB();
  const lobby = new Lobby({ db, clock: fakeClock(), tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser() {}, emitToLobby() {} });
  const referral = new ReferralService({ db, lobby });
  const recharge = new RechargeService({ db, lobby, gw: null, referral });
  const ledger = new LedgerService({ db });
  const mk = (name, extra = {}) => db.createUser({ username: name, nickname: name, avatar: 0, coins: 0, stats: {}, ...extra });
  const dep = (depositId, uid, amount) => ({ depositId, userId: String(uid), chain: 'tron', token: 'USDT', amount, txHash: `0x${depositId}` });
  return { db, lobby, recharge, ledger, mk, dep };
}

test('趣豆流水：真人对局（人机、输赢 0 不算）+ 其他变动，新的在前；后台调整不给原因；按类型筛选、分页', async () => {
  const { db, lobby, ledger, mk } = setup();
  const u = mk('alice');
  db.addHistory(u.id, { game: 'doudizhu', won: true, delta: 300, table: 2, at: 1000 });
  db.addHistory(u.id, { game: 'doudizhu', won: false, delta: -50, practice: true, at: 1100 });
  db.addHistory(u.id, { game: 'holdem', won: false, delta: 0, at: 1200 });
  db.addCoinLog(u.id, { kind: 'checkin', delta: 100, balance: 400, note: '连签第 1 天', at: 2000 });
  db.addCoinLog(u.id, { kind: 'admin', delta: 500, balance: 900, note: '内部原因：补偿 BUG', at: 3000 });
  const all = await ledger.coins(u.id);
  assert.equal(all.total, 3);
  assert.deepEqual(all.list.map((e) => [e.kind, e.delta, e.note]), [['admin', 500, null], ['checkin', 100, '连签第 1 天'], ['game', 300, null]]);
  assert.deepEqual([all.list[2].game, all.list[2].table, all.list[2].won], ['doudizhu', 2, true]);
  assert.deepEqual((await ledger.coins(u.id, { filter: 'game' })).list.map((e) => e.kind), ['game']);
  assert.deepEqual((await ledger.coins(u.id, { filter: 'welfare' })).list.map((e) => e.kind), ['checkin']);
  assert.equal((await ledger.coins(u.id, { filter: 'horn' })).total, 0);
  for (let i = 0; i < 25; i++) lobby.logCoins(u.id, 'horn', -200, `第${i}条`);
  const p2 = await ledger.coins(u.id, { page: 2 });
  assert.deepEqual([p2.total, p2.page, p2.list.length], [28, 2, 8]);
  assert.equal(LedgerService.page('abc'), 1);
  assert.equal(LedgerService.page('99999'), 500);
});

test('USDT 流水：充值（低于最低的不算变动）、提现（退回的不算支出）、兑换、返佣（二级伙伴脱敏、不带 ID）', async () => {
  const { db, recharge, ledger, mk, dep } = setup();
  const a = mk('aaa');
  const b = mk('bobby', { referrer: a.id });
  const c = mk('carol', { referrer: b.id });
  await recharge.credit(dep(1, a.id, '50'));
  await recharge.credit(dep(2, a.id, '0.5'));
  await recharge.credit(dep(3, c.id, '100')); // a 拿 1% 二级返佣
  await recharge.exchange(a.id, 10000);
  db.putWithdrawal({ requestId: 'wd1', uid: a.id, chain: 'tron', token: 'USDT', to: 'Taddr', units: 20000, fee: 2000, net: 18000, status: 'failed', refunded: true, createdAt: Date.now() + 10 });
  db.putWithdrawal({ requestId: 'wd2', uid: a.id, chain: 'tron', token: 'USDT', to: 'Taddr', units: 10000, fee: 1000, net: 9000, status: 'done', createdAt: Date.now() + 20 });
  const r = await ledger.usdt(a.id);
  const by = (t) => r.list.filter((e) => e.type === t);
  assert.deepEqual(by('deposit').map((e) => [e.amount, e.status, e.delta]).sort(), [['0.5', 'below_min', 0], ['50', 'credited', 50000]]);
  assert.deepEqual(by('withdraw').map((e) => [e.status, e.delta]), [['done', -10000], ['failed', 0]]);
  assert.deepEqual(by('exchange').map((e) => e.delta), [-10000]);
  const com = by('commission')[0];
  assert.equal(com.delta, 1000);
  assert.equal(com.note, '二级伙伴 c***l（直属伙伴 bobby 邀请）充值 100 USDT，返佣 1%');
  assert.ok(!JSON.stringify(r).includes(`ID ${c.id}`), '看不到二级伙伴的 ID');
  assert.deepEqual((await ledger.usdt(a.id, { filter: 'commission' })).list.map((e) => e.type), ['commission']);
  assert.deepEqual((await ledger.usdt(a.id, { filter: 'withdraw' })).total, 2);
  assert.deepEqual((await ledger.usdt(a.id, { filter: 'exchange' })).list.map((e) => e.type), ['exchange']);
});
