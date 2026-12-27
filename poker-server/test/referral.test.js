/**
 * @file 推荐与两级返佣测试：推荐码生成 / 查找、充值返佣 3% + 1%（基础提现费率 5%，按充值人费率 6:2:2）、重复推送不重复返佣、推荐页只露出直接上级
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from '../src/lobby.js';
import { RechargeService } from '../src/recharge.js';
import { ReferralService, refRates } from '../src/referral.js';
import { setWithdrawFees } from '../src/withdraw.js';
import { fakeClock, seeded, memDB } from './helpers.js';

function setup() {
  const db = memDB();
  const events = [];
  const lobby = new Lobby({ db, clock: fakeClock(), tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser: (uid, ev, data) => events.push({ uid, ev, data }), emitToLobby() {} });
  const referral = new ReferralService({ db, lobby, rand: seeded(3) });
  const recharge = new RechargeService({ db, lobby, gw: null, referral });
  const mk = (name, referrer) => db.createUser({ username: name, nickname: name, avatar: 0, coins: 100, stats: {}, createdAt: Date.now(), ...(referrer ? { referrer } : {}) });
  return { db, lobby, events, referral, recharge, mk };
}

const dep = (depositId, uid, amount) => ({ depositId, userId: String(uid), chain: 'tron', token: 'USDT', amount, txHash: `0x${depositId}` });

test('推荐码：首次生成后固定，大小写不敏感查找，不重复', () => {
  const { referral, mk } = setup();
  const a = mk('a');
  const b = mk('b');
  const ca = referral.codeOf(a.id);
  assert.match(ca, /^[A-HJ-NP-Z2-9]{8}$/);
  assert.equal(referral.codeOf(a.id), ca, '再取还是同一个');
  assert.notEqual(referral.codeOf(b.id), ca);
  assert.equal(referral.findByCode(ca.toLowerCase()).id, a.id);
  assert.equal(referral.check(''), null, '不填推荐码可以注册');
  assert.ok(referral.check('NOPE1234').error);
  assert.equal(referral.check(` ${ca} `).user.id, a.id);
});

test('返佣：充值 100 USDT，直接上级 +3，上级的上级 +1，再往上不发；重复推送不重复返佣', async () => {
  const { db, events, recharge, mk } = setup();
  assert.deepEqual(refRates(), [3, 1], '基础提现费率 5% 时 3% / 1%');
  const top = mk('top');
  const a = mk('a', top.id);
  const b = mk('b', a.id);
  const c = mk('c', b.id); // 链：top ← a ← b ← c
  await recharge.credit(dep(1, c.id, '100'));
  assert.equal(db.getUser(c.id).usdt, 100000, '充值人自己全额到账');
  assert.equal(db.getUser(b.id).usdt, 3000, '直接上级 3 USDT');
  assert.equal(db.getUser(a.id).usdt, 1000, '上级的上级 1 USDT');
  assert.equal(db.getUser(top.id).usdt || 0, 0, '第三级不返佣');
  // 重复推送
  await recharge.credit(dep(1, c.id, '100'));
  assert.equal(db.getUser(b.id).usdt, 3000);
  assert.equal(db.getUser(a.id).usdt, 1000);
  // 流水和累计
  const lb = db.getUser(b.id).refLog;
  assert.equal(lb.length, 1);
  assert.deepEqual({ level: lb[0].level, fromId: lb[0].fromId, fromName: lb[0].fromName, deposit: lb[0].deposit, amount: lb[0].amount },
    { level: 1, fromId: c.id, fromName: 'c', deposit: 100000, amount: 3000 });
  const la = db.getUser(a.id).refLog[0];
  assert.deepEqual([la.level, la.viaId, la.viaName], [2, b.id, 'b'], '二级返佣记下是哪个直属伙伴邀请的');
  assert.equal(lb[0].viaId, undefined, '一级返佣不用记');
  assert.equal(db.getUser(b.id).refEarned, 3000);
  assert.deepEqual(db.getUser(b.id).refContrib, { [c.id]: 3000 });
  assert.equal(db.getUser(a.id).refContrib, undefined, '二级返佣不算直属伙伴贡献');
  // USDT 流水：每个拿到返佣的上级一条，带变动后余额
  assert.deepEqual(db.data.usdtLog[b.id].map((x) => [x.kind, x.delta, x.balance, x.note]),
    [['commission', 3000, 3000, `直属伙伴 c（ID ${c.id}）充值 100 USDT，返佣 3%`]]);
  assert.equal(db.data.usdtLog[a.id][0].note, `二级伙伴 c（ID ${c.id}，直属伙伴 b（ID ${b.id}）邀请）充值 100 USDT，返佣 1%`);
  assert.equal(db.data.usdtLog[top.id], undefined);
  // 上级收到推送
  assert.ok(events.some((e) => e.ev === 'referral' && e.uid === b.id && e.data.amount === 3000));
  // 零头：1.1 USDT 的 3% = 0.033、1% = 0.011
  await recharge.credit(dep(2, c.id, '1.1'));
  assert.equal(db.getUser(b.id).usdt, 3033);
  assert.equal(db.getUser(a.id).usdt, 1011);
  // 低于最低充值 1 USDT：不入账，也不返佣
  assert.equal((await recharge.credit(dep(4, c.id, '0.999'))).status, 'below_min');
  assert.equal(db.getUser(b.id).usdt, 3033);
  assert.equal(db.getUser(a.id).usdt, 1011);
  // 没有上级的用户充值，不发返佣
  await recharge.credit(dep(3, top.id, '50'));
  assert.equal(db.getUser(top.id).usdt, 50000);
});

test('推荐页：只显示直接上级，不显示上级的上级；我的团队（直属伙伴 + 脱敏的二级伙伴）；返佣流水', async () => {
  const { referral, recharge, mk } = setup();
  const top = mk('top');
  const a = mk('a', top.id);
  const b = mk('bobby', a.id);
  const b2 = mk('bella', a.id);
  const c = mk('carol', b.id);
  await recharge.credit(dep(1, b.id, '10'));
  await recharge.credit(dep(2, c.id, '100'));
  const va = referral.view(a.id);
  assert.equal(va.upline.id, top.id);
  assert.deepEqual(Object.keys(va.upline).sort(), ['avatar', 'id', 'nickname']);
  assert.deepEqual(va.downlines.map((d) => d.id).sort(), [b.id, b2.id].sort(), '只有直属伙伴');
  assert.equal(va.downlines.find((d) => d.id === b.id).contributed, 300);
  assert.equal(va.earned, 300 + 1000);
  assert.equal(va.log.length, 2);
  assert.equal(va.log[0].depositId, undefined);
  // 我的团队：二级伙伴只有脱敏昵称、头像、注册时间、贡献，没有 ID
  assert.deepEqual(va.downlines.find((d) => d.id === b.id).team, [{ nickname: 'c***l', avatar: 0, createdAt: c.createdAt, contributed: 1000 }]);
  assert.deepEqual(va.downlines.find((d) => d.id === b2.id).team, []);
  // 二级返佣流水：充值人脱敏、没有 ID；邀请他的直属伙伴照常显示
  const l2 = va.log.find((e) => e.level === 2);
  assert.deepEqual([l2.fromName, l2.fromId, l2.viaName, l2.viaId], ['c***l', undefined, 'bobby', b.id]);
  assert.ok(!JSON.stringify(va).includes(`:${c.id},`) && !JSON.stringify(va).includes(`:${c.id}}`), 'a 拿不到 c 的 ID');
  assert.equal(referral.db.getUser(a.id).refLog.find((e) => e.level === 2).fromId, c.id, '存的是完整的（后台用）');
  // top 的团队：a 和 a 的下级（脱敏）
  const vt = referral.view(top.id);
  assert.deepEqual(vt.downlines[0].team.map((x) => x.nickname).sort(), ['b***a', 'b***y']);
  assert.equal(vt.downlines[0].team.find((x) => x.nickname === 'b***y').contributed, 100, '二级贡献记在 refContrib2');
  const vb = referral.view(b.id);
  assert.equal(vb.upline.id, a.id, 'b 只看到 a');
  assert.ok(!JSON.stringify(vb).includes('"top"'), '看不到上级的上级');
  assert.equal(vt.upline, null);
});

test('返佣按充值人的提现费率 6:2:2 分：上级 60% / 上上级 20% / 平台 20%；按这笔充值升级后的等级算', async () => {
  const { db, recharge, referral, mk } = setup();
  const top = mk('top');
  const a = mk('a', top.id);
  const b = mk('b', a.id);
  db.updateUser(b.id, { vip: 18, vipFlow: 100e8, vipPaid: 5_000_000_000 }); // 传奇：提现费率 1%
  await recharge.credit(dep(1, b.id, '100'));
  assert.equal(db.getUser(a.id).usdt, 600, '上级 0.6%');
  assert.equal(db.getUser(top.id).usdt, 200, '上上级 0.2%');
  assert.equal(db.getUser(a.id).refLog[0].rate, 0.6);
  assert.match(db.data.usdtLog[a.id][0].note, /返佣 0\.6%/);
  assert.deepEqual(referral.view(a.id).log[0].rate, 0.6);
  // 流水够星钻，充值这笔刚好升到星钻（VIP14，费率 4%）：按升级后的 4% 返
  const c = mk('c', a.id);
  db.updateUser(c.id, { vipFlow: 6500e4 });
  await recharge.credit(dep(2, c.id, '40000'));
  assert.equal(db.getUser(c.id).vip, 14);
  assert.equal(db.getUser(a.id).usdt - 600, 40000 * 1000 * 0.024, '上级 2.4%');
});

test('提现手续费后台改了，返佣跟着按新费率 6:2:2 分；推荐页的说明也按新费率', async () => {
  const { db, recharge, referral, mk } = setup();
  const top = mk('top');
  const a = mk('a', top.id);
  const b = mk('b', a.id);
  assert.deepEqual(referral.view(a.id).rates, [3, 1]);
  assert.deepEqual(referral.view(a.id).low, { fee: 1, rates: [0.6, 0.2] }, '传奇 1% 的例子');
  assert.ok(setWithdrawFees(db, { normal: 10, bronze: 10, silver: 10, gold: 10, platinum: 10, diamond: 8, stardiamond: 7, starglory: 6, king: 5, legend: 2.5 }).ok);
  await recharge.credit(dep(1, b.id, '100'));
  assert.equal(db.getUser(a.id).usdt, 6000, '基础费率改成 10%：上级 6%');
  assert.equal(db.getUser(top.id).usdt, 2000, '上上级 2%');
  assert.deepEqual(referral.view(a.id).rates, [6, 2]);
  assert.deepEqual(referral.view(a.id).low, { fee: 2.5, rates: [1.5, 0.5] });
});
