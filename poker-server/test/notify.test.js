/**
 * @file 通知邮件：充值到账、提现提交 / 到账 / 失败退回、改密码、换绑邮箱、后台重置密码、解绑邮箱、封禁解封；
 * 默认只发站内消息（NOTIFY_EMAIL=1 才发邮件，下面的用例都打开了）；没验证邮箱、没开邮件服务不发；发送失败不影响业务
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { Lobby } from '../src/lobby.js';
import { Notifier, bjTime } from '../src/notify.js';
import { RechargeService } from '../src/recharge.js';
import { WithdrawService } from '../src/withdraw.js';
import { EmailService } from '../src/email-auth.js';
import { createInternalRouter } from '../src/internal-api.js';
import { NoticeService } from '../src/notices.js';
import { fakeClock, memDB } from './helpers.js';

const TRON = 'TEkxiTehnzSmSe2XqrBj4w32RUN966rdz8';
/** 等“发了就不管”的邮件发完 */
const settle = () => new Promise((r) => setImmediate(r));

function setup({ enabled = true, fail = false, email = true } = {}) {
  const db = memDB();
  const mails = [];
  const mailer = {
    enabled,
    async send(m) {
      if (fail) throw new Error('SMTP down');
      mails.push(m);
    },
  };
  const lobby = new Lobby({ db, clock: fakeClock(), tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser() {}, emitToLobby() {} });
  const notify = new Notifier({ db, mailer, email, now: () => Date.UTC(2026, 11, 5, 4) });
  const u = db.createUser({ username: 'alice', nickname: '小A', avatar: 0, coins: 0, stats: {}, usdt: 0, email: 'alice@x.com', emailVerified: true });
  return { db, lobby, notify, mailer, mails, u };
}

/** 假 gwallet：mode = ok（受理）/ 400（不受理） */
function fakeGw() {
  const gw = {
    mode: 'ok',
    async withdraw(body) {
      if (gw.mode === '400') throw Object.assign(new Error('400'), { status: 400, gwMessage: 'to address is invalid' });
      return { withdrawalId: 1, requestId: body.requestId, status: 'pending' };
    },
    async withdrawalByRequestId() { return null; },
  };
  return gw;
}

test('充值到账发一封邮件：金额、网络、交易哈希、余额、北京时间；没入账的不发', async () => {
  const { db, lobby, notify, mails, u } = setup();
  const recharge = new RechargeService({ db, lobby, gw: null, notifier: notify });
  await recharge.credit({ depositId: 1, userId: String(u.id), chain: 'tron', token: 'USDT', amount: '12.5', txHash: '0xabc' });
  await recharge.credit({ depositId: 2, userId: String(u.id), chain: 'tron', token: 'USDC', amount: '5', txHash: '0xdef' });
  await recharge.credit({ depositId: 1, userId: String(u.id), chain: 'tron', token: 'USDT', amount: '12.5', txHash: '0xabc' }); // 重复推送
  await settle();
  assert.equal(mails.length, 1);
  assert.equal(mails[0].to, 'alice@x.com');
  assert.equal(mails[0].subject, '【趣玩游戏大厅】充值到账 12.5 USDT');
  for (const s of ['小A，你好', '到账金额：12.5 USDT', 'TRON (TRC20)', '交易哈希：0xabc', '当前 USDT 余额：12.5', '北京时间 2026-12-05 12:00:00', '账号：alice']) {
    assert.ok(mails[0].text.includes(s), s);
  }
  assert.ok(!mails[0].text.includes('ID'), '邮件里不写用户 ID');
  assert.equal(bjTime(Date.UTC(2026, 0, 1, 16)), '2026-01-02 00:00:00');
});

test('提现：提交后发“已提交”，到账发“已到账”；当场不受理的只发一封“未成功、已退回”', async () => {
  const { db, lobby, notify, mails, u } = setup();
  db.updateUser(u.id, { usdt: 200_000 });
  const gw = fakeGw();
  db.setMeta('withdrawAudit', { on: false }); // 这里只测通知，不走审核
  const w = new WithdrawService({ db, lobby, gw, notifier: notify });
  const r = await w.request(u.id, { chain: 'tron', to: TRON, units: 100_000 });
  await settle();
  assert.deepEqual(mails.map((m) => m.subject), ['【趣玩游戏大厅】提现申请已提交 100 USDT']);
  for (const s of ['手续费：5 USDT', '实际到账：95 USDT', TRON, '不是你本人的操作']) assert.ok(mails[0].text.includes(s), s);
  await w.notify({ event: 'withdrawal.completed', requestId: r.withdrawal.requestId, userId: String(u.id), status: 'done', txHash: '0xfeed' });
  await w.notify({ event: 'withdrawal.completed', requestId: r.withdrawal.requestId, userId: String(u.id), status: 'done', txHash: '0xfeed' }); // 重复推送
  await settle();
  assert.equal(mails.length, 2);
  assert.equal(mails[1].subject, '【趣玩游戏大厅】提现已到账 95 USDT');
  assert.ok(mails[1].text.includes('交易哈希：0xfeed'));

  gw.mode = '400';
  await w.request(u.id, { chain: 'tron', to: TRON, units: 50_000 });
  await settle();
  assert.equal(mails.length, 3, '不受理的不发“已提交”');
  assert.equal(mails[2].subject, '【趣玩游戏大厅】提现未成功，50 USDT 已退回余额');
  for (const s of ['提现申请未被受理', '原因：to address is invalid', '当前 USDT 余额：100']) assert.ok(mails[2].text.includes(s), s);
});

test('提现失败 / 拒绝的推送：发“未成功、已退回”', async () => {
  const { db, lobby, notify, mails, u } = setup();
  db.updateUser(u.id, { usdt: 50_000 });
  db.setMeta('withdrawAudit', { on: false }); // 这里只测通知，不走审核
  const w = new WithdrawService({ db, lobby, gw: fakeGw(), notifier: notify });
  const r = await w.request(u.id, { chain: 'tron', to: TRON, units: 50_000 });
  await w.notify({ event: 'withdrawal.rejected', requestId: r.withdrawal.requestId, userId: String(u.id), status: 'rejected', reason: '风控' });
  await settle();
  assert.equal(mails.at(-1).subject, '【趣玩游戏大厅】提现未成功，50 USDT 已退回余额');
  assert.ok(mails.at(-1).text.includes('审核未通过'));
  assert.ok(mails.at(-1).text.includes('原因：风控'));
});

test('没验证邮箱、没开邮件服务、机器人都不发；发送失败不抛错，返回 false', async () => {
  const a = setup();
  a.db.updateUser(a.u.id, { emailVerified: false });
  assert.equal(await a.notify.banChanged(a.u.id, true), false);
  const bot = a.db.createUser({ username: '#b', nickname: 'b', bot: true, avatar: 0, coins: 0, stats: {}, email: 'b@x.com', emailVerified: true });
  assert.equal(await a.notify.banChanged(bot.id, true), false);
  assert.equal(a.mails.length, 0);
  const off = setup({ enabled: false });
  assert.equal(await off.notify.banChanged(off.u.id, true), false);
  const bad = setup({ fail: true });
  assert.equal(await bad.notify.banChanged(bad.u.id, true), false);
});

test('换绑邮箱通知旧邮箱（第一次绑定不发）；邮箱找回密码后发通知', async () => {
  const { db, notify, mails, u } = setup();
  let code = '';
  const mail = new EmailService({ db, notifier: notify, genCode: () => code, mailer: { enabled: true, async send(m) { mails.push(m); } } });
  code = '123456';
  await mail.sendBindCode(u.id, 'new@x.com');
  assert.ok(mail.bind(u.id, 'new@x.com', '123456').user);
  await settle();
  const notice = mails.find((m) => m.subject.includes('绑定邮箱已更换'));
  assert.equal(notice.to, 'alice@x.com', '发到旧邮箱');
  assert.ok(notice.text.includes('ne***@x.com'));

  const v = db.createUser({ username: 'bob', nickname: 'B', avatar: 0, coins: 0, stats: {} });
  code = '654321';
  mail.sent.clear();
  await mail.sendBindCode(v.id, 'bob@x.com');
  mail.bind(v.id, 'bob@x.com', '654321');
  await settle();
  assert.ok(!mails.some((m) => m.to === 'bob@x.com' && m.subject.includes('更换')), '第一次绑定不发更换通知');

  code = '777777';
  await mail.sendResetCode('alice', 'new@x.com');
  assert.ok(mail.reset('alice', 'new@x.com', '777777', 'newpass123').user);
  await settle();
  const pw = mails.at(-1);
  assert.equal(pw.to, 'new@x.com');
  assert.equal(pw.subject, '【趣玩游戏大厅】登录密码已修改');
  assert.ok(pw.text.includes('通过邮箱验证码重设'));
});

test('后台：封禁 / 解封（状态没变不发）、重置密码、解绑邮箱（发到被解绑的邮箱）都发通知', async (t) => {
  const { db, lobby, notify, mails, u } = setup();
  const app = express();
  app.use(express.json());
  const notices = new NoticeService({ db, lobby, emit() {} });
  app.use('/internal', createInternalRouter({ key: 'k', db, lobby, notices, notifier: notify, kick() {} }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => { server.closeAllConnections(); server.close(); clearTimeout(db.saveTimer); });
  const post = (p, body) => fetch(`http://127.0.0.1:${server.address().port}/internal${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-internal-key': 'k' }, body: JSON.stringify(body || {}),
  });
  await post(`/users/${u.id}/ban`, { banned: true });
  await post(`/users/${u.id}/ban`, { banned: true });
  await post(`/users/${u.id}/ban`, { banned: false });
  await post(`/users/${u.id}/password`);
  await post(`/users/${u.id}/email/unbind`);
  await post(`/users/${u.id}/ban`, { banned: true }); // 邮箱解绑了，不发
  await settle();
  assert.deepEqual(mails.map((m) => m.subject.replace('【趣玩游戏大厅】', '')), ['账号已被封禁', '账号已解封', '登录密码已修改', '绑定邮箱已解除']);
  assert.ok(!mails[2].text.includes('临时密码：'), '邮件里不放临时密码');
  assert.equal(mails[3].to, 'alice@x.com');
});

test('通知邮件默认关闭：只发站内消息，不发邮件', async () => {
  const db = memDB();
  const mails = [];
  const sys = [];
  const mailer = { enabled: true, async send(m) { mails.push(m); } };
  const social = { system: (uid, kind, title, text) => sys.push({ uid, kind, title, text }) };
  const notify = new Notifier({ db, mailer, social });
  const u = db.createUser({ username: 'bob', nickname: 'B', avatar: 0, coins: 0, stats: {}, usdt: 0, email: 'bob@x.com', emailVerified: true });
  assert.equal(await notify.passwordChanged(u.id, 'self'), false);
  assert.equal(await notify.banChanged(u.id, true), false);
  await settle();
  assert.equal(mails.length, 0);
  assert.deepEqual(sys.map((m) => m.title), ['登录密码已修改', '账号已被封禁']);
});
