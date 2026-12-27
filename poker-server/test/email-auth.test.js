/**
 * @file 邮箱：绑定要验证码、已绑定邮箱唯一、忘记密码只认绑定的邮箱、验证码过期 / 次数 / 限频
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyPassword } from '../src/auth.js';
import { EmailService, normalizeEmail, maskEmail } from '../src/email-auth.js';
import { memDB } from './helpers.js';

function setup() {
  const db = memDB();
  const mails = [];
  let t = 1_800_000_000_000;
  let n = 0;
  const svc = new EmailService({
    db, now: () => t, genCode: () => String(111111 * (++n % 9 || 9)),
    mailer: { enabled: true, async send(m) { mails.push(m); } },
  });
  const a = db.createUser({ username: 'alice', nickname: 'A', avatar: 0, coins: 0, stats: {}, salt: 's', hash: 'h', pwdVer: 0 });
  const b = db.createUser({ username: 'bob', nickname: 'B', avatar: 0, coins: 0, stats: {}, email: 'bob@x.com', emailVerified: true });
  return { db, svc, mails, a, b, tick: (ms) => { t += ms; } };
}
const lastCode = (mails) => /验证码是 (\d{6})/.exec(mails.at(-1).text)[1];

test('邮箱格式、打码', () => {
  assert.equal(normalizeEmail(' Foo.Bar@QQ.com '), 'foo.bar@qq.com');
  assert.equal(normalizeEmail('foo@bar'), null);
  assert.equal(normalizeEmail('a b@x.com'), null);
  assert.equal(maskEmail('alice@qq.com'), 'al***@qq.com');
});

test('绑定邮箱：发验证码 → 填对才保存；验证码一次性；错 5 次作废；60 秒限频', async () => {
  const { svc, mails, a, db, tick } = setup();
  assert.ok((await svc.sendBindCode(a.id, 'Alice@QQ.com')).ok);
  assert.equal(mails[0].to, 'alice@qq.com');
  assert.match((await svc.sendBindCode(a.id, 'alice@qq.com')).error, /秒后再试/);
  assert.match(svc.bind(a.id, 'alice@qq.com', '000000').error, /验证码不对/);
  assert.match(svc.bind(a.id, 'other@qq.com', lastCode(mails)).error, /过期/, '换了邮箱不行');
  const u = svc.bind(a.id, 'alice@qq.com', lastCode(mails)).user;
  assert.equal(u.email, 'alice@qq.com');
  assert.equal(u.emailVerified, true);
  assert.ok(svc.bind(a.id, 'alice@qq.com', lastCode(mails)).error, '同一个码不能用两次');
  // 错太多次
  tick(61e3);
  await svc.sendBindCode(a.id, 'new@qq.com');
  for (let i = 0; i < 5; i++) svc.bind(a.id, 'new@qq.com', '000000');
  assert.match(svc.bind(a.id, 'new@qq.com', lastCode(mails)).error, /太多/);
  // 过期
  tick(61e3);
  await svc.sendBindCode(a.id, 'new@qq.com');
  tick(10 * 60e3 + 1);
  assert.match(svc.bind(a.id, 'new@qq.com', lastCode(mails)).error, /过期/);
  assert.equal(db.getUser(a.id).email, 'alice@qq.com');
  // 别人已经验证过的邮箱不能绑
  const { svc: s2, a: a2 } = setup();
  assert.match((await s2.sendBindCode(a2.id, 'bob@x.com')).error, /已被其他账号绑定/);
});

test('忘记密码：用户名和绑定的邮箱对得上才发码；对不上也提示成功；填对后重设密码、pwdVer+1', async () => {
  const { svc, mails, b, db, tick } = setup();
  assert.ok((await svc.sendResetCode('bob', 'wrong@x.com')).ok);
  assert.ok((await svc.sendResetCode('nobody', 'bob@x.com')).ok);
  assert.equal(mails.length, 0, '对不上不发');
  // 对不上也照样限频（不暴露邮箱对不对）
  assert.match((await svc.sendResetCode('nobody', 'x@x.com')).error, /秒后再试/);
  assert.match((await svc.sendResetCode('Bob', 'bob@x.com')).error, /秒后再试/);
  tick(61e3);
  assert.ok((await svc.sendResetCode('BOB', 'Bob@X.com')).ok);
  assert.equal(mails.length, 1);
  const code = lastCode(mails);
  assert.match(svc.reset('bob', 'bob@x.com', code, '1234567').error, /至少 8 位/);
  assert.match(svc.reset('bob', 'bob@x.com', '000000', 'k9mz2q7w!').error, /验证码不对/);
  const u = svc.reset('bob', 'bob@x.com', code, 'k9mz2q7w!').user;
  assert.ok(verifyPassword('k9mz2q7w!', u.salt, u.hash));
  assert.equal(u.pwdVer, 1);
  // 没验证过的邮箱不能用来找回
  db.updateUser(b.id, { emailVerified: false });
  tick(61e3);
  const before = mails.length;
  assert.ok((await svc.sendResetCode('bob', 'bob@x.com')).ok);
  assert.equal(mails.length, before, '未验证的邮箱不发');
  assert.ok(svc.reset('bob', 'bob@x.com', code, 'k9mz2q7w!').error, '验证码只能用一次');
});

test('邮件服务没配置：绑定和找回都提示未开启', async () => {
  const { db, a } = setup();
  const svc = new EmailService({ db, mailer: { enabled: false, async send() { throw new Error('x'); } } });
  assert.match((await svc.sendBindCode(a.id, 'a@x.com')).error, /未开启/);
  assert.match((await svc.sendResetCode('alice', 'a@x.com')).error, /未开启/);
});

const W = { scope: 'tron|TXYZ|100000', chainName: 'TRON (TRC20)', to: 'TXYZ', amount: '100', fee: '10', net: '90' };

test('提现验证码：没绑定邮箱要先绑定；邮件写明网络、地址、数量；对了才通过、只能用一次；空验证码不消耗次数', async () => {
  const { svc, mails, a, b, tick } = setup();
  const r0 = await svc.sendWithdrawCode(a.id, W);
  assert.equal(r0.needEmail, true);
  assert.match(svc.checkWithdrawCode(a.id, '123456', W.scope), /请先绑定邮箱/);

  const r = await svc.sendWithdrawCode(b.id, W);
  assert.ok(r.ok);
  assert.equal(r.email, 'bo***@x.com');
  const m = mails.at(-1);
  assert.equal(m.to, 'bob@x.com');
  assert.match(m.subject, /提现验证码/);
  assert.match(m.text, /网络：TRON \(TRC20\)/);
  assert.match(m.text, /收款地址：TXYZ/);
  assert.match(m.text, /提现数量：100 USDT（手续费 10 USDT，实际到账 90 USDT）/);
  assert.match(m.text, /立即修改登录密码/);
  assert.match((await svc.sendWithdrawCode(b.id, W)).error, /秒后再试/);
  const code = lastCode(mails);
  for (let i = 0; i < 6; i++) assert.match(svc.checkWithdrawCode(b.id, '', W.scope), /请输入邮箱验证码/);
  assert.match(svc.checkWithdrawCode(b.id, '000000', W.scope), /验证码不对/);
  assert.equal(svc.checkWithdrawCode(b.id, code, W.scope), null);
  assert.match(svc.checkWithdrawCode(b.id, code, W.scope), /重新获取/, '只能用一次');
  // 绑定邮箱的验证码不能拿来提现
  tick(61_000);
  await svc.sendBindCode(b.id, 'new@x.com');
  assert.match(svc.checkWithdrawCode(b.id, lastCode(mails), W.scope), /重新获取/);
});

test('提现验证码只对获取时的那一笔有效：改了网络、地址或数量都不行', async () => {
  const { svc, mails, b } = setup();
  await svc.sendWithdrawCode(b.id, W);
  const code = lastCode(mails);
  assert.match(svc.checkWithdrawCode(b.id, code, 'tron|TOTHER|100000'), /不一致/);
  assert.match(svc.checkWithdrawCode(b.id, code, 'tron|TXYZ|200000'), /不一致/);
  assert.equal(svc.checkWithdrawCode(b.id, code, W.scope), null);
});

test('提现验证码：邮件服务没开时不能发', async () => {
  const { db, b } = setup();
  const svc = new EmailService({ db, mailer: { enabled: false, async send() {} } });
  assert.match((await svc.sendWithdrawCode(b.id, W)).error, /邮件服务未开启/);
});
