/**
 * @file 历史战绩测试：每局记一条（趣豆输赢、是否人机对战），只保留最近 HISTORY_MAX 条；内存索引；
 *       排行榜；令牌版本（改密码后旧令牌失效）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby, HISTORY_MAX, dayKey } from '../src/lobby.js';
import { signToken, verifyToken, tokenCurrent, newSession } from '../src/auth.js';
import { SLOT_BETS } from '../../shared/slots-rules.js';
import { fakeClock, seeded, memDB } from './helpers.js';

/** 测试用内存库里某个用户的战绩（同步读，新的在前） */
const hist = (db, uid) => db.data.history[uid] || [];

function setup() {
  const db = memDB();
  const clock = fakeClock();
  const lobby = new Lobby({ db, clock, tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser: () => {}, emitToLobby: () => {}, botOptions: { rand: seeded(5) } });
  const me = db.createUser({ username: 'human', nickname: '真人', avatar: 0, coins: 100000, stats: {} });
  lobby.connect(me.id);
  clearTimeout(db.saveTimer); db.saveTimer = null;
  return { db, clock, lobby, me };
}

test('战绩：幸运7每转一次记一条，输赢等于余额变化（不收入座费、服务费）', () => {
  const { db, lobby, clock, me } = setup();
  assert.ok(lobby.quickJoin(me.id, 'slots', 'normal').ok); // 10 万余额自动会进中级场，这里固定普通场
  for (let i = 0; i < 30; i++) {
    const before = db.getUser(me.id).coins;
    const r = lobby.act(me.id, { type: 'spin', bet: SLOT_BETS[0] });
    assert.ok(r.ok, JSON.stringify(r));
    const after = db.getUser(me.id).coins;
    const h = hist(db, me.id)[0];
    assert.equal(h.game, 'slots');
    assert.equal(h.delta, after - before);
    assert.equal(h.won, h.delta > 0);
    assert.ok(!h.practice);
    clock.setTimeout(() => {}, 10000); while (clock.tick()); // 时间往前走，等转轴停下
  }
  assert.equal(hist(db, me.id).length, 30);
});

test('战绩：只保留最近 HISTORY_MAX 条，新的在前', () => {
  const { db, lobby, me } = setup();
  for (let i = 0; i < HISTORY_MAX + 20; i++) lobby.wallet.stat(me.id, 'guandan', i % 2 === 0, { delta: i });
  const h = hist(db, me.id);
  assert.equal(h.length, HISTORY_MAX);
  assert.equal(h[0].delta, HISTORY_MAX + 19);
  assert.equal(db.getUser(me.id).stats.guandan.played, HISTORY_MAX + 20);
});

test('战绩：人机对战记为不结算；机器人不记历史', () => {
  const { db, lobby, clock, me } = setup();
  const res = lobby.botGame(me.id, 'doudizhu');
  assert.ok(res.ok);
  lobby.ready(me.id);
  const t = lobby.getTable('doudizhu', res.id);
  let guard = 0;
  while (!hist(db, me.id).length && guard++ < 100000) assert.ok(clock.tick());
  const h = hist(db, me.id)[0];
  assert.equal(h.game, 'doudizhu');
  assert.equal(h.practice, true);
  assert.equal(h.delta, 0);
  for (const s of t.seats) if (s?.bot) assert.equal(hist(db, s.userId).length, 0);
});

test('令牌版本：改密码（pwdVer +1）后旧令牌失效', () => {
  const user = { id: 1, pwdVer: 0 };
  const old = verifyToken(signToken({ uid: 1, v: 0 }, 's'), 's');
  assert.ok(tokenCurrent(old, user));
  assert.ok(tokenCurrent(verifyToken(signToken({ uid: 1 }, 's'), 's'), {})); // 老令牌没有 v，视为 0
  user.pwdVer = 1;
  assert.ok(!tokenCurrent(old, user));
  assert.ok(tokenCurrent(verifyToken(signToken({ uid: 1, v: 1 }, 's'), 's'), user));
});

test('单点登录：令牌带会话号 s，用户换了新会话（在别的设备登录）后旧令牌失效；没有会话号的老用户不检查', () => {
  const tok = (p) => verifyToken(signToken(p, 's'), 's');
  const user = { id: 1, pwdVer: 0 };
  const legacy = tok({ uid: 1, v: 0 }); // 上线前签发的，没有 s
  assert.ok(tokenCurrent(legacy, user)); // 用户还没有 sess：照常有效
  const a = newSession();
  user.sess = a;
  const devA = tok({ uid: 1, v: 0, s: a });
  assert.ok(tokenCurrent(devA, user));
  assert.ok(!tokenCurrent(legacy, user)); // 登录过一次之后，没有 s 的老令牌也失效
  user.sess = newSession(); // 手机上又登录了一次
  assert.notEqual(user.sess, a);
  assert.ok(!tokenCurrent(devA, user)); // 电脑上的令牌失效
  assert.ok(tokenCurrent(tok({ uid: 1, v: 0, s: user.sess }), user));
  user.pwdVer = 1; // 改密码：同一会话的令牌也要换新的
  assert.ok(!tokenCurrent(tok({ uid: 1, v: 0, s: user.sess }), user));
});

test('当日赢豆榜：只算今天（北京时间）真人对局的净输赢，输的和持平的不上榜', () => {
  const { db, lobby, me } = setup();
  const a = db.createUser({ username: 'aaa', nickname: 'A', avatar: 1, coins: 1000, stats: {} });
  const b = db.createUser({ username: 'bbb', nickname: 'B', avatar: 2, coins: 1000, stats: {} });
  const c = db.createUser({ username: 'ccc', nickname: 'C', avatar: 3, coins: 1000, stats: {} });
  const w = lobby.wallet;
  w.stat(me.id, 'doudizhu', true, { delta: 300 });
  w.stat(me.id, 'doudizhu', false, { delta: -100 }); // 净赢 200
  w.stat(a.id, 'guandan', true, { delta: 500 });
  w.stat(a.id, 'guandan', true, { delta: 9999, practice: true }); // 人机对战不算
  w.stat(b.id, 'holdem', false, { delta: -50 }); // 输的不上榜
  w.stat(c.id, 'holdem', true, { delta: 80 });
  w.stat(c.id, 'holdem', false, { delta: -80 }); // 持平不上榜
  assert.deepEqual(lobby.dailyWinners().map((u) => [u.nickname, u.net]), [['A', 500], ['真人', 200]]);
  // 总赢豆榜：同样只算真人对局，跨天累计
  assert.deepEqual(lobby.totalWinners().map((u) => [u.nickname, u.net]), [['A', 500], ['真人', 200]]);
  // 第二天清零
  assert.deepEqual(lobby.dailyWinners(Date.now() + 86400e3), []);
  // 昨天的累计不会带到今天
  db.updateUser(a.id, { dayNet: { day: dayKey(Date.now() - 86400e3), net: 777 } });
  w.stat(a.id, 'guandan', true, { delta: 10 });
  assert.equal(db.getUser(a.id).dayNet.net, 10);
  // 北京时间：UTC 16:00 已经是第二天
  assert.equal(dayKey(Date.UTC(2026, 11, 3, 16, 0)), '2026-12-04');
  assert.equal(dayKey(Date.UTC(2026, 11, 3, 15, 59)), '2026-12-03');
});

test('排行榜最多 10 人；总赢豆榜跨天累计', () => {
  const { db, lobby } = setup();
  const w = lobby.wallet;
  const users = [];
  for (let i = 0; i < 15; i++) users.push(db.createUser({ username: `r${i}`, nickname: `R${i}`, avatar: 0, coins: 1000 + i, stats: {} }));
  users.forEach((u, i) => w.stat(u.id, 'holdem', true, { delta: 10 + i }));
  assert.equal(lobby.leaderboard().length, 10);
  assert.equal(lobby.dailyWinners().length, 10);
  assert.equal(lobby.totalWinners().length, 10);
  assert.equal(lobby.totalWinners()[0].nickname, 'R14');
  // 昨天的输赢不在今日榜，但还在总榜
  db.updateUser(users[0].id, { dayNet: { day: dayKey(Date.now() - 86400e3), net: 999 }, totalNet: 999 });
  assert.ok(!lobby.dailyWinners().some((u) => u.id === users[0].id));
  assert.deepEqual([lobby.totalWinners()[0].nickname, lobby.totalWinners()[0].net], ['R0', 999]);
  // 总的输了就下榜
  w.stat(users[0].id, 'holdem', false, { delta: -2000 });
  assert.ok(!lobby.totalWinners().some((u) => u.id === users[0].id));
});

test('排行榜：rankings() 缓存 10 秒，排名和逐个排序的结果一致（分数相同时 id 小的在前）', () => {
  const { db, lobby, me } = setup();
  const r = seeded(9);
  for (let i = 0; i < 300; i++) db.createUser({ username: `p${i}`, nickname: `P${i}`, avatar: 0, coins: Math.floor(r() * 50) * 100, stats: {}, totalNet: Math.floor(r() * 20) - 5 });
  const expect = db.allUsers().filter((u) => !u.bot).sort((a, b) => b.coins - a.coins || a.id - b.id).slice(0, 10).map((u) => u.id);
  assert.deepEqual(lobby.leaderboard().map((u) => u.id), expect);
  const expectTotal = db.allUsers().filter((u) => u.totalNet > 0).sort((a, b) => b.totalNet - a.totalNet || a.id - b.id).slice(0, 10).map((u) => u.id);
  assert.deepEqual(lobby.totalWinners().map((u) => u.id), expectTotal);
  const t0 = 1_000_000;
  const first = lobby.rankings(t0);
  db.updateUser(me.id, { coins: 10 ** 9 });
  assert.equal(lobby.rankings(t0 + 9_999), first, '10 秒内用缓存');
  assert.equal(lobby.rankings(t0 + 10_000).list[0].id, me.id, '过期后重新计算');
});

test('内存索引：用户名、推荐码、邮箱、下级、机器人，改字段后跟着更新', () => {
  const { db } = setup();
  const a = db.createUser({ username: 'Alice', nickname: 'a', refCode: 'AAA111' });
  const b = db.createUser({ username: 'bob', nickname: 'b', referrer: a.id, email: 'b@x.com' });
  const bot = db.createUser({ username: '#bot01', nickname: 'x', bot: true });
  assert.equal(db.findByUsername('ALICE'), a);
  assert.equal(db.findByUsername('nobody'), null);
  assert.equal(db.findByRefCode('AAA111'), a);
  assert.deepEqual(db.downlinesOf(a.id), [b]);
  assert.deepEqual(db.usersByEmail('B@X.com'), [b]);
  assert.ok(db.bots().includes(bot));
  db.updateUser(a.id, { refCode: 'BBB222' });
  db.updateUser(b.id, { email: 'new@x.com' });
  assert.equal(db.findByRefCode('AAA111'), null);
  assert.equal(db.findByRefCode('BBB222'), a);
  assert.deepEqual(db.usersByEmail('b@x.com'), []);
  assert.deepEqual(db.usersByEmail('new@x.com'), [b]);
  db.putDeposit({ depositId: 1, uid: b.id, status: 'credited' });
  db.putWithdrawal({ requestId: 'w1', uid: b.id, status: 'done' });
  assert.equal(db.depositsOf(b.id).length, 1);
  assert.equal(db.withdrawalsOf(b.id).length, 1);
  assert.deepEqual(db.depositsOf(a.id), []);
});
