/**
 * @file 系统公告（最多 10 条、老数据转换）和小喇叭（扣豆、每天 5 次、撤回）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from '../src/lobby.js';
import { NoticeService } from '../src/notices.js';
import { fakeClock, memDB } from './helpers.js';
import { HORN_COST, HORN_DAILY, ANNOUNCE_MAX } from '../../shared/currency.js';
import { hornQuota } from '../../shared/vip.js';

const hornsLeft = (u, now) => hornQuota(u, now).left;

function setup(coins = 3000) {
  const db = memDB();
  const lobby = new Lobby({ db, clock: fakeClock(), tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser() {}, emitToLobby() {} });
  const sent = [];
  const clock = { t: Date.UTC(2026, 11, 5, 4) }; // 北京时间 12 点
  const n = new NoticeService({ db, lobby, emit: (ev, d) => sent.push([ev, d]), now: () => clock.t });
  const u = db.createUser({ username: 'alice', nickname: '小A', avatar: 3, coins, stats: {} });
  return { db, lobby, n, sent, clock, u };
}

test('公告：最多 10 条，新的在前；老版本的单条公告启动时转成列表', () => {
  const { n, db, lobby } = setup();
  for (let i = 0; i < ANNOUNCE_MAX; i++) assert.ok(n.addAnnouncement({ text: `第${i}条` }).ok);
  assert.match(n.addAnnouncement({ text: '多一条' }).error, /最多/);
  assert.equal(n.announcements()[0].text, `第${ANNOUNCE_MAX - 1}条`);
  assert.match(n.addAnnouncement({ text: 'x'.repeat(301) }).error, /300/);

  const db2 = memDB();
  db2.setMeta('announcement', { text: '老公告', level: 'warn', at: 5, by: 'k' });
  const n2 = new NoticeService({ db: db2, lobby });
  assert.equal(n2.announcements().length, 1);
  assert.equal(n2.announcements()[0].level, 'warn');
  assert.equal(db2.getMeta('announcement'), null);
  assert.ok(db);
});

test('小喇叭：扣 200 趣豆并推给所有人；每天 5 次，过了北京时间 0 点重置', () => {
  // 趣豆刚好够发 HORN_DAILY + 1 次：第二天再发一次正好用完
  const start = HORN_COST * (HORN_DAILY + 1);
  const { n, db, sent, clock, u } = setup(start);
  const r = n.sendHorn(u.id, '  大家好\n来玩  ');
  assert.equal(r.ok, true);
  assert.equal(r.horn.text, '大家好 来玩');
  assert.equal(r.horn.name, '小A');
  assert.equal(db.getUser(u.id).coins, start - HORN_COST);
  assert.deepEqual(sent[0], ['horn', r.horn]);
  assert.equal(r.left, HORN_DAILY - 1);
  for (let i = 1; i < HORN_DAILY; i++) assert.ok(n.sendHorn(u.id, `第${i}次`).ok);
  assert.equal(hornsLeft(db.getUser(u.id), clock.t), 0);
  assert.match(n.sendHorn(u.id, '再来').error, /用完/);
  assert.equal(db.getUser(u.id).coins, start - HORN_COST * HORN_DAILY);
  // 北京时间第二天
  clock.t += 12 * 3600e3;
  assert.equal(hornsLeft(db.getUser(u.id), clock.t), HORN_DAILY);
  assert.ok(n.sendHorn(u.id, '新的一天').ok, '剩下的刚好够一次');
  assert.equal(db.getUser(u.id).coins, 0);
  assert.match(n.sendHorn(u.id, '又一条').error, /用完/);
  clock.t += 24 * 3600e3;
  assert.match(n.sendHorn(u.id, '没钱了').error, /趣豆不足/);
});

test('小喇叭按 VIP：普通 1 次 200；钻石 4 次半价；星耀起免费，传奇 8 次', () => {
  const { n, db, u } = setup(10_000);
  db.updateUser(u.id, { vip: 12 });
  for (let i = 0; i < 4; i++) assert.ok(n.sendHorn(u.id, `钻石${i}`).ok);
  assert.match(n.sendHorn(u.id, '第五条').error, /4 次/);
  assert.equal(db.getUser(u.id).coins, 10_000 - 4 * (HORN_COST / 2));
  db.updateUser(u.id, { vip: 18, hornCount: 0 });
  const before = db.getUser(u.id).coins;
  for (let i = 0; i < 8; i++) assert.ok(n.sendHorn(u.id, `传奇${i}`).ok);
  assert.ok(n.sendHorn(u.id, '第九条').error);
  assert.equal(db.getUser(u.id).coins, before, '免费');
});

test('小喇叭：内容不能空、不能超过 50 字；趣豆不够不扣；机器人、封禁不能发', () => {
  const { n, db, u } = setup(HORN_COST - 1);
  assert.match(n.sendHorn(u.id, '   ').error, /请输入/);
  assert.match(n.sendHorn(u.id, '字'.repeat(51)).error, /50/);
  assert.ok(n.sendHorn(u.id, '😀'.repeat(50)).error.includes('趣豆不足'), 'emoji 按一个字算');
  assert.equal(db.getUser(u.id).coins, HORN_COST - 1);
  const bot = db.createUser({ username: '#b', nickname: 'b', bot: true, avatar: 0, coins: 9999, stats: {} });
  assert.ok(n.sendHorn(bot.id, 'hi').error);
  db.updateUser(u.id, { banned: true, coins: 9999 });
  assert.match(n.sendHorn(u.id, 'hi').error, /封禁/);
});

test('小喇叭：只保留最近 50 条；后台撤回推送 horn:remove，不退趣豆', () => {
  const { n, db, sent, u } = setup(10_000_000);
  const h = n.sendHorn(u.id, 'hello').horn;
  assert.equal(n.horns()[0].id, h.id);
  assert.ok(n.removeHorn(h.id, 'admin1').ok);
  assert.deepEqual(sent.at(-1), ['horn:remove', { id: h.id }]);
  assert.equal(n.horns().length, 0);
  assert.equal(n.removeHorn(h.id).status, 404);
  assert.equal(db.getUser(u.id).coins, 10_000_000 - HORN_COST);
});

test('小喇叭敏感词：内置词和后台加的词都拦，拦下不扣趣豆；常见绕过写法也能识别', () => {
  const { n, db, u, sent } = setup();
  db.updateUser(u.id, { vip: 18 }); // 一天要发好几条
  for (const t of ['加我 V X 详聊', '微 信 abc123', 'ＷＸ：aa', 'qq 12345678', '看 www.x.com', '傻 逼', 'F U C K']) {
    assert.ok(n.sendHorn(u.id, t).error?.includes('不允许'), t);
  }
  for (const t of ['今晚上分', '我赢了100000趣豆', '妈妈的生日', '树立威信', 'vxworks']) assert.ok(n.sendHorn(u.id, t).ok, t);
  db.updateUser(u.id, { coins: 3000, hornCount: 0 });
  n.setHornWords(' 卖号 \n卖号\n刷单, ', 'admin1');
  assert.deepEqual(n.hornWords(), ['卖号', '刷单']);
  const r = n.sendHorn(u.id, '低价 卖 号');
  assert.equal(r.word, '卖号');
  assert.equal(db.getUser(u.id).coins, 3000);
  assert.equal(sent.filter((x) => x[0] === 'horn').length, 5);
});

test('小喇叭禁言：期间不能发（不扣豆），到期自动解除；永久禁言；后台解除', () => {
  const { n, db, u, clock } = setup();
  assert.match(n.muteHorn(u.id, { days: 2 }).error, /天数/);
  n.muteHorn(u.id, { days: 1, reason: '刷广告', by: 'admin1' });
  const r = n.sendHorn(u.id, 'hi');
  assert.match(r.error, /禁止使用小喇叭，到北京时间 2026-12-06 12:00，原因：刷广告/);
  assert.equal(db.getUser(u.id).coins, 3000);
  clock.t += 86400e3 + 1;
  assert.ok(n.sendHorn(u.id, 'hi').ok, '到期自动解除');
  n.muteHorn(u.id, { days: 0 });
  clock.t += 3650 * 86400e3;
  assert.match(n.sendHorn(u.id, 'hi').error, /永久/);
  n.muteHorn(u.id, { days: null });
  assert.equal(db.getUser(u.id).hornMute, null);
  assert.ok(n.sendHorn(u.id, 'hi').ok);
});

test('小喇叭记一条趣豆流水，备注是内容', () => {
  const { n, db, u } = setup();
  n.sendHorn(u.id, '大家好');
  assert.deepEqual(db.data.coinLog[u.id], [{ kind: 'horn', delta: -HORN_COST, balance: 3000 - HORN_COST, note: '大家好', at: db.data.coinLog[u.id][0].at }]);
});
