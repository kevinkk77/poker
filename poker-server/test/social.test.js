/**
 * @file 消息中心：好友申请 / 同意 / 拒绝 / 删除、陌生人私信只能发一条（对方回复后放开）、未读数、系统消息
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from '../src/lobby.js';
import { SocialService, unreadOf } from '../src/social.js';
import { Notifier } from '../src/notify.js';
import { RechargeService } from '../src/recharge.js';
import { ReferralService } from '../src/referral.js';
import { fakeClock, memDB } from './helpers.js';

function setup() {
  const db = memDB();
  const events = [];
  const lobby = new Lobby({ db, clock: fakeClock(), tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser: (uid, ev, data) => events.push({ uid, ev, data }), emitToLobby() {} });
  let t = 1_800_000_000_000;
  const social = new SocialService({ db, lobby, extraWords: () => ['卖号'], now: () => t });
  const mk = (name, extra = {}) => db.createUser({ username: name, nickname: name.toUpperCase(), avatar: 1, coins: 0, stats: {}, ...extra });
  const a = mk('alice');
  const b = mk('bob');
  const c = mk('carol');
  return { db, lobby, social, events, a, b, c, mk, tick: (ms) => { t += ms; }, u: (x) => db.getUser(x.id) };
}

test('找人：只按用户名（不能按 ID 试出人数）；机器人、自己、不存在的找不到；只返回昵称头像', () => {
  const { social, a, b, mk } = setup();
  assert.deepEqual(social.find(a.id, 'bob').user, { id: b.id, nickname: 'BOB', avatar: 1, vip: 0, friend: false, online: false });
  assert.equal(social.find(a.id, 'BOB').user.id, b.id, '用户名不区分大小写');
  assert.match(social.find(a.id, String(b.id)).error, /找不到/, '按数字 ID 找不到');
  assert.match(social.find(a.id, 'alice').error, /你自己/);
  assert.match(social.find(a.id, 'nobody').error, /找不到/);
  const bot = mk('#bot', { bot: true });
  assert.match(social.find(a.id, String(bot.id)).error, /找不到/);
  assert.equal(social.find(a.id, '').error, '请输入对方的用户名');
});

test('好友：申请 → 对方收到（未读 +1、推送）→ 同意后双方都是好友；重复申请报错；对方也申请过时直接成为好友', () => {
  const { social, events, a, b, c, u } = setup();
  assert.ok(social.requestFriend(a.id, b.id, '一起打牌').ok);
  assert.match(social.requestFriend(a.id, b.id).error, /已经申请过/);
  assert.equal(unreadOf(u(b)).friend, 1);
  assert.deepEqual(events.find((e) => e.ev === 'friend' && e.uid === b.id).data, { type: 'request', user: { id: a.id, nickname: 'ALICE', avatar: 1, vip: 0 }, text: '一起打牌' });
  const fb = social.friends(b.id);
  assert.equal(fb.incoming[0].id, a.id);
  assert.equal(fb.incoming[0].text, '一起打牌');
  assert.deepEqual(social.friends(a.id).outgoing.map((x) => x.id), [b.id]);
  assert.ok(social.acceptFriend(b.id, a.id).ok);
  assert.deepEqual([u(a).friends, u(b).friends], [[b.id], [a.id]]);
  assert.deepEqual([u(a).friendOut, u(b).friendIn], [[], []]);
  assert.equal(unreadOf(u(b)).friend, 0);
  assert.ok(events.some((e) => e.ev === 'friend' && e.uid === a.id && e.data.type === 'accepted'));
  assert.match(social.requestFriend(a.id, b.id).error, /已经是好友/);
  // 互相申请：后申请的直接成为好友
  social.requestFriend(c.id, a.id);
  assert.equal(social.requestFriend(a.id, c.id).friend, true);
  assert.ok(social.isFriend(c.id, a.id));
});

test('好友：拒绝后可以再申请；删除好友双方都删；附言有敏感词不能发；同意失效的申请报错', () => {
  const { social, a, b, c, u } = setup();
  social.requestFriend(a.id, b.id);
  assert.ok(social.rejectFriend(b.id, a.id).ok);
  assert.deepEqual([u(b).friendIn, u(a).friendOut], [[], []]);
  assert.match(social.acceptFriend(b.id, a.id).error, /失效/);
  assert.ok(social.requestFriend(a.id, b.id).ok, '拒绝后能再申请');
  social.acceptFriend(b.id, a.id);
  assert.ok(social.removeFriend(b.id, a.id).ok);
  assert.deepEqual([u(a).friends, u(b).friends], [[], []]);
  assert.match(social.removeFriend(b.id, a.id).error, /不是好友/);
  assert.match(social.requestFriend(a.id, c.id, '加我 vx').error, /不允许/);
  assert.match(social.requestFriend(a.id, c.id, '字'.repeat(31)).error, /30/);
  assert.match(social.requestFriend(a.id, a.id).error, /自己/);
});

test('私信：陌生人只能发一条，对方回复后双方都能继续发；好友随便发；会话列表和未读数', async () => {
  const { social, events, a, b, u, tick } = setup();
  const m1 = social.send(a.id, b.id, '  你好  ');
  assert.equal(m1.message.text, '你好');
  const no = social.send(a.id, b.id, '在吗');
  assert.equal(no.need, 'friend');
  assert.match(no.error, /只能发一条/);
  assert.equal(unreadOf(u(b)).chat, 1);
  assert.ok(events.some((e) => e.ev === 'msg:chat' && e.uid === b.id && e.data.message.text === '你好'));
  // b 看会话：标为已读；b 可以回复
  const h = await social.history(b.id, a.id);
  assert.deepEqual(h.list.map((m) => m.text), ['你好']);
  assert.equal(h.can.ok, true);
  assert.equal(unreadOf(u(b)).chat, 0);
  tick(1000);
  assert.ok(social.send(b.id, a.id, '你好呀').ok);
  tick(1000);
  assert.ok(social.send(a.id, b.id, '一起玩吗').ok, '对方回复后可以继续发');
  assert.ok(social.send(a.id, b.id, '斗地主').ok);
  const list = social.chats(a.id);
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].id, list[0].friend, list[0].last.text, list[0].unread], [b.id, false, '斗地主', 1], '对方的回复还没看');
  assert.equal(social.chats(b.id)[0].unread, 2);
  const h2 = await social.history(a.id, b.id);
  assert.deepEqual(h2.list.map((m) => m.text), ['斗地主', '一起玩吗', '你好呀', '你好'], '新的在前');
  assert.ok(h2.list[0].id > h2.list[1].id, 'id 递增');
});

test('私信：好友之间不限条数；内容校验；不能发给机器人、自己、封禁的；发太快限频', () => {
  const { social, a, b, c, mk, db } = setup();
  social.requestFriend(a.id, b.id);
  social.acceptFriend(b.id, a.id);
  for (let i = 0; i < 5; i++) assert.ok(social.send(a.id, b.id, `第${i}条`).ok);
  assert.match(social.send(a.id, b.id, '   ').error, /请输入/);
  assert.match(social.send(a.id, b.id, '字'.repeat(201)).error, /200/);
  assert.match(social.send(a.id, b.id, '加我微信 abc').error, /不允许/);
  assert.match(social.send(a.id, b.id, '低价卖号').error, /卖号/, '后台加的词也拦');
  const bot = mk('#b', { bot: true });
  assert.ok(social.send(a.id, bot.id, 'hi').error);
  assert.ok(social.send(a.id, a.id, 'hi').error);
  db.updateUser(c.id, { banned: true });
  assert.match(social.send(a.id, c.id, 'hi').error, /不可用/);
  let err = null;
  for (let i = 0; i < 30 && !err; i++) err = social.send(a.id, b.id, `x${i}`).error;
  assert.match(err, /太快/);
});

test('系统消息：充值到账、返佣到账各发一条站内消息，未读数 +1；打开后清零；列表新的在前', async () => {
  const { db, lobby, social, a, b, c, u } = setup();
  const notifier = new Notifier({ db, mailer: { enabled: false }, social });
  const referral = new ReferralService({ db, lobby, notifier });
  const recharge = new RechargeService({ db, lobby, gw: null, referral, notifier });
  db.updateUser(b.id, { referrer: a.id });
  await recharge.credit({ depositId: 1, userId: String(b.id), chain: 'tron', token: 'USDT', amount: '100', txHash: '0x1' });
  assert.equal(unreadOf(u(b)).sys, 1);
  assert.equal(unreadOf(u(a)).sys, 1);
  const lb = await social.sysList(b.id);
  assert.equal(lb.list[0].title, '充值到账 100 USDT');
  assert.ok(lb.list[0].body.includes('当前 USDT 余额：100'));
  const la = await social.sysList(a.id);
  assert.equal(la.list[0].kind, 'referral');
  assert.ok(la.list[0].body.includes('直属伙伴 BOB 充值了 100 USDT，你获得 3% 返佣'));
  // 二级：写明是哪个直属伙伴邀请的
  db.updateUser(a.id, { referrer: c.id });
  await recharge.credit({ depositId: 2, userId: String(b.id), chain: 'tron', token: 'USDT', amount: '50', txHash: '0x2' });
  const lc = await social.sysList(c.id);
  assert.ok(lc.list[0].body.includes('你的二级伙伴 B*B（直属伙伴 ALICE 邀请）充值了 50 USDT，你获得 1% 返佣'), lc.list[0].body);
  notifier.banChanged(b.id, false);
  const lb2 = await social.sysList(b.id);
  assert.deepEqual(lb2.list.map((m) => m.title), ['账号已解封', '充值到账 50 USDT', '充值到账 100 USDT']);
  social.sysRead(b.id);
  assert.equal(unreadOf(u(b)).sys, 0);
  assert.equal(lobby.publicUser(u(b)).unread.sys, 0);
});
