/**
 * @file VIP 等级测试：门槛表、累计流水（对局输赢绝对值 / 对赌游戏下注额，人机不算）、累计充值、
 *       只升不降、升级回调、星钻以上进大厅广播（30 分钟一次）和入座提示、老充值补进累计充值
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby, VIP_ANNOUNCE_GAP_MS } from '../src/lobby.js';
import { RechargeService } from '../src/recharge.js';
import { VIP_LEVELS, VIP_MAX, vipOf, vipTitle, vipProgress } from '../../shared/vip.js';
import { USDT_UNIT } from '../../shared/currency.js';
import { SLOT_BETS } from '../../shared/slots-rules.js';
import { fakeClock, memDB } from './helpers.js';

const U = USDT_UNIT;

function setup() {
  const db = memDB();
  const clock = fakeClock();
  const events = [];
  const lobby = new Lobby({ db, clock, tierTables: { normal: 5, mid: 3, high: 1, vip: 1 }, emitToUser: (uid, ev, data) => events.push({ uid, ev, data }), emitToLobby() {} });
  const ups = [];
  const casts = [];
  lobby.onVipUp = (uid, from, to) => ups.push({ uid, from, to });
  lobby.broadcast = (ev, data) => casts.push({ ev, data });
  clearTimeout(db.saveTimer); db.saveTimer = null;
  const users = [1, 2, 3].map((n) => db.createUser({ username: `u${n}`, nickname: `玩家${n}`, avatar: 0, coins: 100000, stats: {} }));
  return { db, clock, lobby, events, ups, casts, users };
}

test('VIP 门槛：19 级、逐级变难，两项都达到才升级', () => {
  assert.equal(VIP_LEVELS.length, 19);
  assert.equal(VIP_MAX, 18);
  for (let i = 1; i < VIP_LEVELS.length; i++) {
    assert.ok(VIP_LEVELS[i].flow > VIP_LEVELS[i - 1].flow);
    assert.ok(VIP_LEVELS[i].paid > VIP_LEVELS[i - 1].paid);
  }
  assert.deepEqual([VIP_LEVELS[18].flow, VIP_LEVELS[18].paid], [10_000_000_000, 5_000_000]);
  // 每级涨幅：VIP11 起比 VIP1~10 大，VIP16 起更大
  const step = (k, i) => VIP_LEVELS[i][k] / VIP_LEVELS[i - 1][k];
  for (const k of ['flow', 'paid']) {
    const low = Math.max(...[2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => step(k, i)));
    const mid = [11, 12, 13, 14, 15].map((i) => step(k, i));
    const high = [16, 17, 18].map((i) => step(k, i));
    assert.ok(Math.min(...mid) >= 2, k);
    assert.ok(Math.min(...high) > Math.max(...mid) * 0.99, k);
    assert.ok(low <= 2, k);
  }
  assert.equal(vipOf(0, 0), 0);
  assert.equal(vipOf(10_000, 10 * U), 1);
  assert.equal(vipOf(10_000, 9 * U), 0, '充值不够');
  assert.equal(vipOf(9_999, 1000 * U), 0, '流水不够');
  assert.equal(vipOf(1_200_000, 1200 * U), 10);
  assert.equal(vipOf(1e12, 10 * U), 1, '流水再多，充值只够 VIP1');
  assert.equal(vipOf(7e8, 80_000 * U), 14, '流水够 VIP16，充值只够 VIP14');
  assert.equal(vipOf(1e10, 5e6 * U), 18);
  assert.equal(vipTitle(14), '星钻 Ⅰ');
  assert.equal(vipTitle(17), '王者');
  assert.equal(vipTitle(0), '普通玩家');
  assert.deepEqual(vipProgress(0, 1000, 5 * U), { next: 1, flow: { have: 1000, need: 10_000 }, paid: { have: 5, need: 10 } });
  assert.equal(vipProgress(18, 0, 0), null);
});

test('VIP 流水：幸运7按押注额累计；人机对战不算', () => {
  const { db, lobby, clock, users: [a, b] } = setup();
  assert.ok(lobby.quickJoin(a.id, 'slots', 'normal').ok);
  const bet = SLOT_BETS[0];
  for (let i = 0; i < 5; i++) {
    assert.ok(lobby.act(a.id, { type: 'spin', bet }).ok);
    clock.setTimeout(() => {}, 10000); while (clock.tick());
  }
  assert.equal(db.getUser(a.id).vipFlow, 5 * bet);
  // 人机对战：一局斗地主打完也不加流水
  assert.ok(lobby.botGame(b.id, 'doudizhu').ok);
  const t = lobby.userTable.get(b.id);
  t.wallet.stat(b.id, 'doudizhu', true, 500);
  assert.equal(db.getUser(b.id).vipFlow || 0, 0);
});

test('VIP 流水：对局按输赢绝对值累计，输赢都算', () => {
  const { db, lobby, users: [a] } = setup();
  lobby.wallet.stat(a.id, 'doudizhu', false, { delta: -300, table: 1 });
  lobby.wallet.stat(a.id, 'doudizhu', true, { delta: 200, table: 1 });
  lobby.wallet.stat(a.id, 'blackjack', false, { delta: -100, turnover: 1000, table: 1 });
  assert.equal(db.getUser(a.id).vipFlow, 300 + 200 + 1000);
});

test('VIP 升级：流水和充值都够了才升，只升不降，升级回调和用户信息里带等级', async () => {
  const { db, lobby, ups, users: [a] } = setup();
  lobby.wallet.stat(a.id, 'doudizhu', true, { delta: 60_000, table: 1 });
  assert.equal(db.getUser(a.id).vip || 0, 0, '没充值不升');
  lobby.addVipPaid(a.id, 10 * U);
  assert.equal(db.getUser(a.id).vip, 1);
  assert.deepEqual(ups, [{ uid: a.id, from: 0, to: 1 }]);
  lobby.addVipPaid(a.id, 100_000 * U); // 充值很多，但流水 6 万只够 VIP3
  assert.equal(db.getUser(a.id).vip, 3);
  db.updateUser(a.id, { vipFlow: 2.5e8 });
  lobby.checkVip(a.id);
  assert.equal(db.getUser(a.id).vip, 14, '流水够 VIP15，充值 10 万只够 VIP14');
  // 只升不降：数据被改小也不降
  db.updateUser(a.id, { vipFlow: 0 });
  assert.equal(lobby.checkVip(a.id), 14);
  const pu = lobby.publicUser(db.getUser(a.id));
  assert.equal(pu.vip, 14);
  assert.equal(pu.vipPaid, 100_010 * U);
});

test('星钻以上进大厅全服广播（30 分钟内一次），入座同桌提示；低于星钻不播', () => {
  const { db, lobby, clock, events, casts, users: [a, b, c] } = setup();
  db.updateUser(a.id, { vip: 14 });
  db.updateUser(b.id, { vip: 13 });
  lobby.announceVipLobby(b.id);
  assert.equal(casts.length, 0);
  lobby.announceVipLobby(a.id);
  assert.equal(casts.length, 1);
  assert.equal(casts[0].ev, 'horn');
  assert.equal(casts[0].data.vip, 14);
  assert.match(casts[0].data.text, /星钻.*玩家1/);
  lobby.announceVipLobby(a.id);
  assert.equal(casts.length, 1, '刚播过不重复');
  clock.setTimeout(() => {}, VIP_ANNOUNCE_GAP_MS); while (clock.tick()); // 时间往前走 30 分钟
  lobby.announceVipLobby(a.id);
  assert.equal(casts.length, 2, '冷却过了再播');

  // 入座提示：c 先坐，a 后坐 → 两人都收到 vip:enter，聊天区有系统消息
  assert.ok(lobby.sit(c.id, 'doudizhu', 1, 0).ok);
  events.length = 0;
  assert.ok(lobby.sit(a.id, 'doudizhu', 1, 1).ok);
  const enters = events.filter((e) => e.ev === 'vip:enter');
  assert.deepEqual(enters.map((e) => e.uid).sort(), [a.id, c.id].sort());
  assert.ok(events.some((e) => e.ev === 'table:chat' && e.data.system && /星钻/.test(e.data.text)));
  // 牌桌状态带在座真人的等级
  assert.deepEqual(lobby.tableState(lobby.getTable('doudizhu', 1), c.id).vips, { [a.id]: 14 });
  // VIP13 入座不提示
  events.length = 0;
  assert.ok(lobby.sit(b.id, 'doudizhu', 1, 2).ok);
  assert.equal(events.filter((e) => e.ev === 'vip:enter').length, 0);
});

test('VIP 上线前的充值补进累计充值，只补一次；之后的充值到账实时累计', async () => {
  const db = memDB();
  const lobby = new Lobby({ db, clock: fakeClock(), tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser() {}, emitToLobby() {} });
  clearTimeout(db.saveTimer); db.saveTimer = null;
  const u = db.createUser({ username: 'alice', nickname: 'A', avatar: 0, coins: 100, stats: {} });
  db.putDeposit({ depositId: 1, uid: u.id, status: 'credited', beans: 30 * U });
  db.putDeposit({ depositId: 2, uid: u.id, status: 'credited', beans: 20 * U });
  db.putDeposit({ depositId: 3, uid: u.id, status: 'below_min', beans: 0 });
  const recharge = new RechargeService({ db, lobby, gw: null });
  assert.equal(recharge.initVip(), 1);
  assert.equal(db.getUser(u.id).vipPaid, 50 * U);
  assert.equal(recharge.initVip(), 0, '只做一次');
  await recharge.credit({ event: 'deposit.confirmed', depositId: 9, userId: String(u.id), chain: 'tron', token: 'USDT', amount: '12.5', txHash: '0x9', logIndex: 0 });
  assert.equal(db.getUser(u.id).vipPaid, 62.5 * U);
});

test('星钻进大厅广播：大厅没注入 clock（生产环境）也能用', () => {
  const db = memDB();
  const lobby = new Lobby({ db, tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser() {}, emitToLobby() {} });
  clearTimeout(db.saveTimer); db.saveTimer = null;
  const casts = [];
  lobby.broadcast = (ev, data) => casts.push({ ev, data });
  const u = db.createUser({ username: 'v', nickname: 'V', avatar: 0, coins: 0, stats: {}, vip: 16 });
  lobby.announceVipLobby(u.id);
  assert.equal(casts.length, 1);
  assert.match(casts[0].data.text, /星耀/);
  lobby.bots.stop?.();
});

test('启动重算：已经够格的玩家直接升级，没有累计数据的不动', () => {
  const { db, lobby, ups, users: [a, b] } = setup();
  db.updateUser(a.id, { vipFlow: 1_200_000, vipPaid: 1200 * U });
  assert.equal(lobby.recheckVip(), 1);
  assert.equal(db.getUser(a.id).vip, 10);
  assert.equal(db.getUser(b.id).vip || 0, 0);
  assert.deepEqual(ups, [{ uid: a.id, from: 0, to: 10 }]);
  assert.equal(lobby.recheckVip(), 0, '再跑一遍不重复升级');
});

// ---------- VIP 权益 ----------
import { checkin } from '../src/checkin.js';
import { updateProfile } from '../src/profile.js';
import { WithdrawService } from '../src/withdraw.js';
import { vipGiftBetween, vipPerks, hornQuota } from '../../shared/vip.js';

test('VIP 权益表：小喇叭普通 1 次、传奇 8 次，逐段不减；服务费铂金 9 折 … 传奇 4 折', () => {
  const order = ['normal', 'bronze', 'silver', 'gold', 'platinum', 'diamond', 'stardiamond', 'starglory', 'king', 'legend'];
  const levels = [0, 1, 4, 7, 10, 12, 14, 16, 17, 18];
  levels.forEach((l, i) => assert.equal(vipInfoGroup(l), order[i]));
  assert.equal(vipPerks(0).horns, 1);
  assert.equal(vipPerks(18).horns, 8);
  for (let i = 1; i < levels.length; i++) {
    const [a, b] = [vipPerks(levels[i - 1]), vipPerks(levels[i])];
    assert.ok(b.horns >= a.horns && b.checkin > a.checkin && b.hornCost <= a.hornCost && b.profileDays <= a.profileDays && b.withdrawMax >= a.withdrawMax);
  }
  assert.deepEqual(levels.map((l) => vipPerks(l).rakeOff), [0, 0, 0, 0, 10, 20, 30, 40, 50, 60]);
  assert.equal(hornQuota({ vip: 0 }).limit, 1);
});
function vipInfoGroup(l) { return VIP_LEVELS[l].group; }

test('升级礼包：跨级时每一级都给，计入送的趣豆（不能换回 USDT），写进趣豆流水', () => {
  const { db, lobby, ups, users: [a] } = setup();
  const before = db.getUser(a.id).coins;
  db.updateUser(a.id, { vipFlow: 120_000, vipPaid: 120 * U }); // 直接够 VIP5
  lobby.checkVip(a.id);
  const gift = vipGiftBetween(0, 5);
  assert.equal(gift, 500 + 800 + 1200 + 2000 + 3000);
  assert.equal(db.getUser(a.id).coins, before + gift);
  assert.equal(db.getUser(a.id).bonus, gift);
  assert.deepEqual(ups.at(-1), { uid: a.id, from: 0, to: 5 });
  assert.equal(db.data.coinLog[a.id].at(-1).kind, 'vip');
  assert.equal(lobby.checkVip(a.id), 5);
  assert.equal(db.getUser(a.id).coins, before + gift, '不重复送');
});

test('打卡加成：按段位加成，普通玩家不变', () => {
  const { db, lobby, users: [a, b] } = setup();
  db.updateUser(a.id, { emailVerified: true, vip: 18 });
  db.updateUser(b.id, { emailVerified: true });
  const ra = checkin({ db, lobby }, a.id);
  const rb = checkin({ db, lobby }, b.id);
  assert.equal(rb.amount, 100);
  assert.equal(ra.amount, 400, '传奇 +300%');
});

test('牌桌状态里我的服务费率按 VIP 折扣：普通 4%，铂金 3.6%', () => {
  const { db, lobby, users: [a, b] } = setup();
  db.updateUser(a.id, { vip: 10 });
  assert.ok(lobby.sit(a.id, 'doudizhu', 1, 0).ok);
  assert.ok(lobby.sit(b.id, 'doudizhu', 1, 1).ok);
  const t = lobby.getTable('doudizhu', 1);
  assert.equal(lobby.tableState(t, a.id).rakePct, 3.6);
  assert.equal(lobby.tableState(t, b.id).rakePct, 4);
});

test('改昵称间隔：普通 7 天，黄金 3 天，星钻 1 天', () => {
  const db = memDB();
  const u = db.createUser({ username: 'p', nickname: '甲', avatar: 0, coins: 0, stats: {} });
  const DAY = 86400e3;
  const t = 1e12;
  assert.ok(updateProfile(db, u.id, { nickname: '乙' }, t).user);
  assert.match(updateProfile(db, u.id, { nickname: '丙' }, t + 2 * DAY).error, /7 天/);
  db.updateUser(u.id, { vip: 7 });
  assert.match(updateProfile(db, u.id, { nickname: '丙' }, t + 2 * DAY).error, /3 天/);
  assert.ok(updateProfile(db, u.id, { nickname: '丙' }, t + 3 * DAY).user);
  db.updateUser(u.id, { vip: 14 });
  assert.ok(updateProfile(db, u.id, { nickname: '丁' }, t + 4 * DAY).user);
});

test('提现单笔上限：普通 1 万，星钻 5 万，王者 10 万', () => {
  const db = memDB();
  const lobby = new Lobby({ db, clock: fakeClock(), tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser() {}, emitToLobby() {} });
  clearTimeout(db.saveTimer); db.saveTimer = null;
  const w = new WithdrawService({ db, lobby, gw: {} });
  const u = db.createUser({ username: 'w', nickname: 'W', avatar: 0, coins: 0, stats: {} });
  assert.equal(w.config(u.id).max, 10000);
  db.updateUser(u.id, { vip: 14 });
  assert.equal(w.config(u.id).max, 50000);
  db.updateUser(u.id, { vip: 17 });
  assert.equal(w.config(u.id).max, 100000);
});
