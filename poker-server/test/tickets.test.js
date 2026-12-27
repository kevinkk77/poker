/**
 * @file 客服工单：每人同时最多一个没结束的工单、提交 / 回复 / 结束、客服回复和结束、超时自动结束、
 * 玩家看不到管理员用户名、内部接口
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { TicketService } from '../src/tickets.js';
import { createInternalRouter } from '../src/internal-api.js';
import { TICKET_AUTO_CLOSE_DAYS, TICKET_USER_MSGS_MAX } from '../../shared/tickets.js';
import { memDB } from './helpers.js';

function setup() {
  const db = memDB();
  let t = Date.UTC(2026, 11, 1);
  const now = () => t;
  const tick = (ms) => { t += ms; };
  const emitted = [];
  const sys = [];
  const lobby = { emitToUser: (uid, ev, d) => emitted.push({ uid, ev, d }) };
  const social = { system: (uid, kind, title, body) => sys.push({ uid, kind, title, body }) };
  const svc = new TicketService({ db, lobby, social, now });
  const u = db.createUser({ username: 'alice', nickname: '小A', avatar: 0, coins: 0, stats: {} });
  const v = db.createUser({ username: 'bob', nickname: 'B', avatar: 0, coins: 0, stats: {} });
  return { db, svc, u, v, tick, emitted, sys };
}

const NEW = { category: 'withdraw', title: '提现一直没到账', text: '昨天晚上提现了 100 USDT，到现在还没到账。' };

test('提交工单：没结束之前不能再提交；结束后可以提交新的', async () => {
  const { db, svc, u } = setup();
  const r = svc.create(u.id, NEW);
  assert.ok(r.ticket, r.error);
  assert.equal(r.ticket.status, 'open');
  assert.equal(db.getUser(u.id).ticket, r.ticket.id);

  const again = svc.create(u.id, { ...NEW, title: '另一个问题' });
  assert.match(again.error, /还有一个工单没有结束/);
  assert.equal(again.active.id, r.ticket.id);

  assert.ok(svc.close(u.id, r.ticket.id).ticket);
  assert.equal(db.openTicket(r.ticket.id), null, '结束后移出内存');
  assert.equal(db.getUser(u.id).ticket, null);
  const t2 = svc.create(u.id, { ...NEW, title: '另一个问题' });
  assert.ok(t2.ticket, t2.error);

  const mine = await svc.mine(u.id);
  assert.equal(mine.active.id, t2.ticket.id);
  assert.deepEqual(mine.list.map((x) => x.status), ['open', 'closed']);
});

test('输入检查：类型、标题、内容长度', () => {
  const { svc, u } = setup();
  assert.match(svc.create(u.id, { ...NEW, category: 'xx' }).error, /问题类型/);
  assert.match(svc.create(u.id, { ...NEW, title: 'a' }).error, /标题/);
  assert.match(svc.create(u.id, { ...NEW, title: 'x'.repeat(41) }).error, /标题/);
  assert.match(svc.create(u.id, { ...NEW, text: '没到账' }).error, /至少/);
  assert.match(svc.create(u.id, { ...NEW, text: 'x'.repeat(1001) }).error, /最多/);
  assert.equal(svc.active(u.id), null, '都没提交成功');
});

test('只能看、回复、结束自己的工单', async () => {
  const { svc, u, v } = setup();
  const { ticket } = svc.create(u.id, NEW);
  assert.equal((await svc.detail(v.id, ticket.id)).error, '工单不存在');
  assert.ok(svc.reply(v.id, ticket.id, '我也是').error);
  assert.ok(svc.close(v.id, ticket.id).error);
  assert.ok(svc.active(u.id), '别人动不了');
});

test('客服回复：状态变成已回复，玩家收到站内消息和推送；玩家只看到“客服”，看不到管理员用户名', async () => {
  const { svc, u, emitted, sys } = setup();
  const { ticket } = svc.create(u.id, NEW);
  const r = svc.adminReply(ticket.id, { text: '请提供交易哈希', admin: 'kefu01' });
  assert.equal(r.ticket.status, 'replied');
  assert.equal(sys.at(-1).kind, 'ticket');
  assert.match(sys.at(-1).title, /客服回复/);
  assert.deepEqual(emitted.at(-1), { uid: u.id, ev: 'ticket', d: { id: ticket.id, status: 'replied' } });

  const d = await svc.detail(u.id, ticket.id);
  assert.deepEqual(d.messages.map((m) => m.from), ['user', 'staff']);
  assert.ok(!JSON.stringify(d).includes('kefu01'), '玩家看不到管理员用户名');
  assert.equal(d.ticket.lastFrom, 'staff');

  // 玩家再回复：变回等待客服处理
  assert.equal(svc.reply(u.id, ticket.id, '0xabc').ticket.status, 'open');
});

test('客服回复并结束、直接结束：结束后不能再回复，玩家可以提交新工单', async () => {
  const { db, svc, u, sys } = setup();
  const a = svc.create(u.id, NEW).ticket;
  const r = svc.adminReply(a.id, { text: '已经到账了', admin: 'kefu01', close: true });
  assert.equal(r.ticket.status, 'closed');
  assert.equal(r.ticket.closedBy, 'kefu01');
  assert.match(sys.at(-1).title, /处理完毕/);
  assert.ok(svc.reply(u.id, a.id, '谢谢').error, '结束后不能再回复');
  assert.equal(svc.adminReply(a.id, { text: 'x', admin: 'k' }).status, 404);
  const d = await svc.detail(u.id, a.id);
  assert.equal(d.ticket.closedBy, 'staff', '玩家看到的是“客服结束”');

  const b = svc.create(u.id, NEW).ticket;
  assert.equal(svc.adminClose(b.id, { admin: 'kefu02' }).ticket.status, 'closed');
  assert.equal(db.getUser(u.id).ticket, null);
});

test('客服回复后 7 天玩家没回应自动结束；等客服处理的不会自动结束', async () => {
  const { svc, u, v, tick, sys } = setup();
  const a = svc.create(u.id, NEW).ticket;
  const b = svc.create(v.id, NEW).ticket;
  svc.adminReply(a.id, { text: '请提供交易哈希', admin: 'k' });
  tick(TICKET_AUTO_CLOSE_DAYS * 86400e3 - 1000);
  assert.equal(svc.sweep(), 0);
  tick(2000);
  assert.equal(svc.sweep(), 1);
  assert.equal(svc.active(u.id), null);
  assert.equal(svc.active(v.id).id, b.id, '等客服处理的不动');
  const d = await svc.detail(u.id, a.id);
  assert.equal(d.ticket.closedBy, 'auto');
  assert.equal(d.messages.at(-1).from, 'system');
  assert.match(sys.at(-1).title, /自动结束/);
});

test('限频：每天最多提交 5 个；一个工单里玩家消息有上限', () => {
  const { svc, u, tick } = setup();
  for (let i = 0; i < 5; i++) {
    const r = svc.create(u.id, NEW);
    assert.ok(r.ticket, r.error);
    svc.close(u.id, r.ticket.id);
  }
  assert.match(svc.create(u.id, NEW).error, /太多/);
  tick(86400e3 + 1);
  const { ticket } = svc.create(u.id, NEW);
  for (let i = 1; i < TICKET_USER_MSGS_MAX; i++) {
    if (i % 10 === 0) tick(61_000); // 每分钟最多 10 条
    assert.ok(svc.reply(u.id, ticket.id, `补充 ${i}`).ticket);
  }
  tick(61_000);
  assert.match(svc.reply(u.id, ticket.id, '再补充').error, /太多/);
});

test('内部接口：客服回复、结束（带管理员用户名）', async (t) => {
  const { db, svc, u } = setup();
  const app = express();
  app.use(express.json());
  app.use('/internal', createInternalRouter({ key: 'k', db, lobby: {}, notices: {}, tickets: svc, kick() {} }));
  const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const post = (p, body) => fetch(`http://127.0.0.1:${server.address().port}/internal${p}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-internal-key': 'k' }, body: JSON.stringify(body || {}),
  });
  const { ticket } = svc.create(u.id, NEW);
  let r = await post(`/tickets/${ticket.id}/reply`, { text: '处理中', admin: 'kefu01' });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).ticket.status, 'replied');
  r = await post(`/tickets/${ticket.id}/reply`, { text: '', admin: 'kefu01' });
  assert.equal(r.status, 400);
  r = await post(`/tickets/${ticket.id}/close`, { admin: 'kefu01' });
  assert.equal((await r.json()).ticket.closedBy, 'kefu01');
  r = await post(`/tickets/${ticket.id}/close`, { admin: 'kefu01' });
  assert.equal(r.status, 404);
  const msgs = await db.getTicketMessages(ticket.id);
  assert.deepEqual(msgs.map((m) => [m.sender, m.admin]), [['user', null], ['admin', 'kefu01']]);
});
