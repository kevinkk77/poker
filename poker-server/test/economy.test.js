/**
 * @file 趣豆经济测试：入座不收费、真人对局赢家按盈利收服务费（场次费率 × VIP 折扣、后台可改、德州从筹码扣）、人机对战不结算、
 * 趣豆不够的只能和机器人练习、两队结算不会凭空多出趣豆
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from '../src/lobby.js';
import { formatAmount, money, MIN_SIT_COINS } from '../../shared/currency.js';
import { fakeClock, seeded, memWallet, memDB } from './helpers.js';
import { GuandanTable } from '../src/games/guandan.js';

function setup() {
  const db = memDB();
  const clock = fakeClock();
  const lobby = new Lobby({ db, clock, tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser() {}, emitToLobby() {}, botOptions: { rand: seeded(3) } });
  const mk = (n, coins = 10000) => {
    const u = db.createUser({ username: `u${n}`, nickname: `用户${n}`, avatar: 0, coins, stats: {} });
    lobby.connect(u.id);
    return u;
  };
  clearTimeout(db.saveTimer); db.saveTimer = null;
  return { db, lobby, clock, mk };
}

test('货币：金额显示', () => {
  assert.equal(MIN_SIT_COINS, 10);
  assert.equal(formatAmount(1234567), '1,234,567');
  assert.equal(money(300), '300 趣豆');
});

test('服务费：入座、开局不收费；每局赢家按净盈利 × 场次费率扣，输家不扣，总趣豆只少了服务费', () => {
  const { lobby, db, clock, mk } = setup();
  const sent = [];
  lobby.emitToUser = (uid, ev, d) => { if (ev === 'table:rake') sent.push([uid, d]); };
  const [a, b] = [mk(1, 100000), mk(2, 100000)];
  assert.ok(lobby.sit(a.id, 'niuniu', 1, 0).ok);
  assert.ok(lobby.sit(b.id, 'niuniu', 1, 1).ok);
  const t = lobby.getTable('niuniu', 1);
  const total = () => db.getUser(a.id).coins + db.getUser(b.id).coins;
  let rake = 0;
  for (let hand = 0; hand < 6; hand++) {
    lobby.ready(a.id);
    lobby.ready(b.id);
    let guard = 0;
    while (t.phase !== 'handEnd' && guard++ < 1000) clock.tick(); // 都超时：按默认结算
    const hs = [a, b].map((u) => db.data.history[u.id]?.[0]);
    for (const h of hs) {
      if (h.delta > 0) {
        const r = h.rake || 0; // 盈利太少时服务费取整为 0，不记
        assert.equal(r, Math.floor((h.delta + r) * 4 / 100), '普通场 4%');
        assert.equal(h.tier, 'normal');
        rake += r;
      } else assert.ok(!h.rake, '输家不扣');
    }
    while (t.phase === 'handEnd' && guard++ < 2000) clock.tick();
  }
  assert.ok(rake > 0);
  assert.equal(total(), 200000 - rake, '没有入座费，只少了服务费');
  assert.equal(sent.length > 0, true);
  const [uid, d] = sent[0];
  assert.equal(d.game, 'niuniu');
  assert.equal(d.rake, Math.floor(d.profit * 4 / 100));
  assert.ok([a.id, b.id].includes(uid));
});

test('趣豆不足 10 不能进和平台对赌的游戏；德州有多少带多少（不再留入座费）', () => {
  const { lobby, db, clock, mk } = setup();
  const poor = mk(1, 5);
  assert.match(lobby.sit(poor.id, 'blackjack', 1, null).error, /趣豆不足/);
  const a = mk(2, 1000);
  const b = mk(3, 10000);
  assert.ok(lobby.sit(a.id, 'holdem', 1, 0).ok);
  assert.ok(lobby.sit(b.id, 'holdem', 1, 1).ok);
  assert.equal(db.getUser(a.id).coins, 0); // 带入 1000
  clock.tick(); // 开第一手
  assert.equal(db.getUser(b.id).coins, 10000 - 2000);
});

test('和平台对赌的游戏：不收入座费，也不收服务费', () => {
  const { lobby, db, mk } = setup();
  const a = mk(1);
  const r = lobby.quickJoin(a.id, 'slots');
  assert.ok(r.ok);
  const t = lobby.getTable('slots', r.id);
  assert.equal(lobby.tableState(t, a.id).rakePct, 0);
  const bet = t.cfg.bets[0];
  for (let i = 0; i < 30; i++) {
    const before = db.getUser(a.id).coins;
    t.lastSpinAt = -1e9;
    assert.ok(lobby.act(a.id, { type: 'spin', bet }).ok);
    assert.equal(db.getUser(a.id).coins, before - bet + t.last.total);
  }
  assert.ok((db.data.history[a.id] || []).every((h) => !h.rake));
});

test('服务费率：场次基础费率 × VIP 折扣（铂金 9 折 … 传奇 4 折）；后台改费率立即生效并存进 meta', () => {
  const { lobby, db, mk } = setup();
  const a = mk(1, 1e8);
  const normal = lobby.tables.doudizhu.find((t) => t.tier === 'normal');
  const mid = lobby.tables.doudizhu.find((t) => t.tier === 'mid');
  const high = lobby.tables.doudizhu.find((t) => t.tier === 'high');
  const vip = lobby.tables.doudizhu.find((t) => t.tier === 'vip');
  assert.deepEqual([normal, mid, high, vip].map((t) => lobby.rakeFor(t, a.id)), [4, 2, 1, 0]);
  db.updateUser(a.id, { vip: 10 });
  assert.deepEqual([normal, mid, high, vip].map((t) => lobby.rakeFor(t, a.id)), [3.6, 1.8, 0.9, 0]);
  db.updateUser(a.id, { vip: 18 });
  assert.deepEqual([normal, mid, high, vip].map((t) => lobby.rakeFor(t, a.id)), [1.6, 0.8, 0.4, 0]);
  assert.equal(lobby.rakeFor(lobby.tables.blackjack[0], a.id), 0, '和平台对赌的不收');
  assert.ok(lobby.setRakeRates({ normal: 5, mid: 2.5, high: 1, vip: 0.5 }).ok);
  assert.deepEqual(db.getMeta('rakeRates'), { normal: 5, mid: 2.5, high: 1, vip: 0.5 });
  assert.equal(lobby.rakeFor(normal, a.id), 2);
  assert.deepEqual(lobby.lobbySnapshot().rake, { normal: 5, mid: 2.5, high: 1, vip: 0.5 });
  for (const bad of [{ normal: 21, mid: 1, high: 1, vip: 1 }, { normal: -1, mid: 1, high: 1, vip: 1 }, { normal: 1.234, mid: 1, high: 1, vip: 1 }, { normal: 1 }]) {
    assert.ok(lobby.setRakeRates(bad).error, JSON.stringify(bad));
  }
  // 重启后从 meta 读回
  const lobby2 = new Lobby({ db, clock: fakeClock(), tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser() {}, emitToLobby() {} });
  assert.equal(lobby2.rakeRates.normal, 5);
});

test('德州服务费：从这手净赢的筹码里扣，战绩记净输赢和服务费，钱包不动；全下进筹码的人不算“没钱练习”的', () => {
  const { lobby, db, clock, mk } = setup();
  lobby.setRakeRates({ normal: 20, mid: 4, high: 2, vip: 1 }); // 盲注小，费率调高好算
  lobby.setRakeFree(0); // 这里只测扣法；免服务费门槛见下面的测试
  const a = mk(1, 2000);
  const b = mk(2, 2000);
  lobby.sit(a.id, 'holdem', 1, 0);
  lobby.sit(b.id, 'holdem', 1, 1);
  assert.equal(db.getUser(a.id).coins, 0, '全部带入');
  const c = mk(3);
  assert.ok(lobby.sit(c.id, 'holdem', 1, 2).ok, '钱都在筹码里的不算“只能和机器人练习”');
  lobby.leave(c.id);
  const t = lobby.getTable('holdem', 1);
  clock.tick();
  const actor = t.seats[t.turn];
  const winner = t.seats.find((s) => s && s !== actor);
  lobby.act(actor.userId, { type: 'fold' });
  const h = db.data.history[winner.userId][0];
  const gross = h.delta + h.rake;
  assert.ok(h.rake > 0);
  assert.equal(h.rake, Math.floor(gross * 20 / 100));
  assert.equal(winner.stack, winner.handStart + h.delta, '筹码里扣掉了服务费');
  assert.equal(t.result.winners[0].rake, h.rake);
  assert.equal(db.getUser(winner.userId).coins, 0, '钱包不动');
  assert.ok(!db.data.history[actor.userId][0].rake);
});

test('免服务费门槛：本局开始前趣豆（钱包 + 桌上）少于门槛的赢家不收；门槛后台可改、存 meta、大厅和牌桌数据带上', () => {
  const { lobby, db, clock, mk } = setup();
  assert.equal(lobby.rakeFreeBelow, 50000, '默认 5 万');
  assert.equal(lobby.lobbySummary().rakeFreeBelow, 50000);
  const [a, b] = [mk(1, 49000), mk(2, 100000)];
  assert.ok(lobby.sit(a.id, 'niuniu', 1, 0).ok);
  assert.ok(lobby.sit(b.id, 'niuniu', 1, 1).ok);
  const t = lobby.getTable('niuniu', 1);
  // 牌桌数据：a 低于门槛显示免服务费、费率 0；b 照常
  assert.equal(lobby.tableState(t, a.id).rakeFree, 50000);
  assert.equal(lobby.tableState(t, a.id).rakePct, 0);
  assert.equal(lobby.tableState(t, b.id).rakeFree, 0);
  assert.equal(lobby.tableState(t, b.id).rakePct, 4);
  let free = 0, paid = 0;
  for (let hand = 0; hand < 12; hand++) {
    lobby.ready(a.id);
    lobby.ready(b.id);
    let guard = 0;
    while (t.phase !== 'handEnd' && guard++ < 1000) clock.tick();
    for (const u of [a, b]) {
      const h = db.data.history[u.id]?.[0];
      if (!(h.delta > 0)) continue;
      const before = db.getUser(u.id).coins - h.delta; // 本局开始前的趣豆
      if (before < 50000) { assert.ok(!h.rake, `本局前 ${before} 不收`); free++; }
      else { assert.equal(h.rake || 0, Math.floor((h.delta + (h.rake || 0)) * 4 / 100)); paid++; }
    }
    while (t.phase === 'handEnd' && guard++ < 2000) clock.tick();
  }
  assert.ok(free > 0 && paid > 0, `免收 ${free} 局、收了 ${paid} 局`);
  // 后台改门槛：校验、存 meta、立即生效；0 = 不免
  for (const bad of [-1, 1.5, 'x', 2e12]) assert.ok(lobby.setRakeFree(bad).error, String(bad));
  assert.deepEqual(lobby.setRakeFree(0), { ok: true, freeBelow: 0 });
  assert.equal(db.getMeta('rakeFreeBelow'), 0);
  assert.equal(lobby.tableState(t, a.id).rakeFree, 0);
  assert.equal(lobby.rakeFor(t, a.id, 1), 4, '门槛为 0 时都收');
  lobby.setRakeFree(200000);
  assert.equal(lobby.rakeFor(t, b.id, 150000), 0);
  assert.equal(lobby.rakeFor(t, b.id, 200000), 4, '等于门槛要收');
  // 所有场次都按门槛：在中级场从 10 万输到门槛以下，之后赢的局也免
  const mid = lobby.tables.niuniu.find((x) => x.tier === 'mid');
  assert.equal(lobby.rakeFor(mid, b.id, 150000), 0, '中级场低于门槛也免');
  assert.equal(lobby.rakeFor(mid, b.id, 250000), 2);
  const lobby2 = new Lobby({ db, clock: fakeClock(), tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser() {}, emitToLobby() {} });
  assert.equal(lobby2.rakeFreeBelow, 200000, '重启后从 meta 读回');
});

test('免服务费门槛（德州）：按钱包 + 这手开始时的筹码判断', () => {
  const { lobby, db, clock, mk } = setup();
  lobby.setRakeRates({ normal: 20, mid: 4, high: 2, vip: 1 });
  const a = mk(1, 2000);
  const b = mk(2, 2000);
  lobby.sit(a.id, 'holdem', 1, 0);
  lobby.sit(b.id, 'holdem', 1, 1);
  const t = lobby.getTable('holdem', 1);
  clock.tick();
  const actor = t.seats[t.turn];
  const winner = t.seats.find((s) => s && s !== actor);
  lobby.act(actor.userId, { type: 'fold' });
  const h = db.data.history[winner.userId][0];
  assert.ok(h.delta > 0 && !h.rake, '一共 2000 趣豆，低于 5 万不收');
  assert.equal(winner.stack, winner.handStart + h.delta);
  assert.equal(t.result.winners[0].rake, undefined);
});

test('大厅游戏顺序：默认掼蛋、德州、斗地主、双扣、升级、炸金花、牛牛在前；后台可调、存 meta、重启保留', () => {
  const { lobby, db } = setup();
  const poker = (l) => l.filter((g) => g.category === 'poker').map((g) => g.key);
  assert.deepEqual(poker(lobby.lobbySummary().games), ['guandan', 'holdem', 'doudizhu', 'doukou', 'shengji', 'zhajinhua', 'niuniu']);
  assert.deepEqual(poker(lobby.adminGames()), poker(lobby.lobbySummary().games), '后台列表同样的顺序');
  const mj = lobby.lobbySummary().games.filter((g) => g.category === 'mahjong').map((g) => g.key);
  assert.deepEqual(mj, ['mahjong', 'hzmahjong', 'scmahjong'], '其他分类不变');
  // 只传一部分：传的排最前，其余保持原来的相对顺序
  const r = lobby.setGameOrder(['holdem', 'niuniu']);
  assert.ok(r.ok);
  assert.equal(r.order.length, lobby.adminGames().length, '结果包含全部游戏');
  assert.deepEqual(poker(lobby.lobbySummary().games), ['holdem', 'niuniu', 'guandan', 'doudizhu', 'doukou', 'shengji', 'zhajinhua']);
  assert.deepEqual(db.getMeta('gameOrder'), r.order);
  for (const bad of [null, 'holdem', ['nope'], ['holdem', 'holdem']]) assert.ok(lobby.setGameOrder(bad).error, JSON.stringify(bad));
  const lobby2 = new Lobby({ db, clock: fakeClock(), tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser() {}, emitToLobby() {} });
  assert.deepEqual(poker(lobby2.lobbySummary().games)[0], 'holdem', '重启后从 meta 读回');
});

test('人机对战：输赢不结算，也不收服务费', () => {
  const { lobby, db, clock, mk } = setup();
  for (const game of ['doudizhu', 'mahjong', 'guandan']) {
    const me = mk(`${game}-me`);
    const r = lobby.botGame(me.id, game);
    assert.ok(r.ok);
    const t = lobby.getTable(game, r.id);
    assert.ok(t.practice);
    assert.ok(lobby.tableState(t, me.id).practice);
    let guard = 0;
    while ((t.handNo ?? t.roundNo) < 3 && guard++ < 300000) clock.tick();
    assert.ok((t.handNo ?? t.roundNo) >= 3, `${game} 没打满 3 局`);
    assert.equal(db.getUser(me.id).coins, 10000, `${game} 人机对战不应结算、不收服务费`);
    lobby.leave(me.id);
    for (let i = 0; i < 30 && clock.tick(); i++);
  }
});

test('人机对战（德州）：移除全部机器人后筹码恢复成带入数', () => {
  const { lobby, db, clock, mk } = setup();
  const me = mk(1);
  const r = lobby.botGame(me.id, 'holdem');
  const t = lobby.getTable('holdem', r.id);
  const my = () => t.seats[t.seatOf(me.id)];
  let guard = 0;
  while (t.handNo < 5 && guard++ < 100000) {
    if (t.seats[t.turn]?.userId === me.id && t.phase !== 'showdown') {
      const legal = t.legalActions(t.turn);
      lobby.act(me.id, { type: legal.canCheck ? 'check' : 'call' });
    } else clock.tick();
  }
  // 等到两手之间，把机器人都请走
  while (t.phase !== 'waiting' && guard++ < 100000) {
    if (t.seats[t.turn]?.userId === me.id && t.phase !== 'showdown') lobby.act(me.id, { type: 'fold' });
    else clock.tick();
  }
  for (let i = 0; i < t.maxSeats; i++) if (t.seats[i]?.bot) assert.ok(lobby.removeBot(me.id, i).ok);
  assert.ok(!t.practice);
  assert.equal(my().stack, 2000);
  assert.equal(db.getUser(me.id).coins, 10000 - 2000, '人机对战期间钱包不动');
});

test('趣豆太少（不足 10）：只能坐空桌和机器人练习；别的真人不能和他同桌', () => {
  const { lobby, db, clock, mk } = setup();
  const poor = mk('poor');
  db.updateUser(poor.id, { coins: 0 });
  const rich = mk('rich');
  // 和平台对赌的游戏没有机器人：照样提示趣豆不足
  assert.match(lobby.sit(poor.id, 'blackjack', 1, null).error, /趣豆不足/);
  // 有真人的桌子不能坐
  assert.ok(lobby.sit(rich.id, 'doudizhu', 1, null).ok);
  assert.match(lobby.sit(poor.id, 'doudizhu', 1, null).error, /和机器人练习/);
  lobby.leave(rich.id);
  // 空桌可以坐，别的真人不能坐过来；快速开始也不会把人分到这桌
  assert.ok(lobby.sit(poor.id, 'doudizhu', 1, null).ok);
  assert.match(lobby.sit(rich.id, 'doudizhu', 1, null).error, /练习/);
  const q = lobby.quickJoin(rich.id, 'doudizhu');
  assert.ok(q.ok);
  assert.notEqual(q.id, 1);
  lobby.leave(rich.id);
  // 叫机器人坐满开打，打几局也不扣钱
  assert.ok(lobby.fillBots(poor.id).ok);
  const t = lobby.getTable('doudizhu', 1);
  let guard = 0;
  while (t.handNo < 2 && guard++ < 300000) clock.tick();
  assert.equal(db.getUser(poor.id).coins, 0);
  // 快速开始：没钱的只分到空桌
  lobby.leave(poor.id);
  for (let i = 0; i < 30 && clock.tick(); i++);
  assert.ok(lobby.sit(rich.id, 'mahjong', 1, null).ok);
  const q2 = lobby.quickJoin(poor.id, 'mahjong');
  assert.ok(q2.ok);
  assert.notEqual(q2.id, 1);
});

test('两队结算：赢方平分输方实际付的，输方没钱时赢方也拿不到（不会凭空多出趣豆）', () => {
  const wallet = memWallet(0);
  const t = new GuandanTable({ id: 1, wallet, clock: fakeClock(), rand: seeded(1) });
  wallet.give(3, 100); wallet.give(4, 30); // 输方：一个有 100，一个只有 30
  const net = t.settleTeams([1, 2], [3, 4], 50);
  assert.deepEqual([...net.entries()].sort((a, b) => a[0] - b[0]), [[1, 40], [2, 40], [3, -50], [4, -30]]);
  assert.equal([1, 2, 3, 4].reduce((a, u) => a + wallet.balance(u), 0), 130, '总量不变');
  // 输方都没钱：赢方什么也拿不到
  const net2 = t.settleTeams([1, 2], [5, 6], 500);
  assert.deepEqual([net2.get(1), net2.get(2)], [0, 0]);
  // 除不尽的零头给赢方第一人
  wallet.give(7, 101);
  const net3 = t.settleTeams([1, 2], [7], 101);
  assert.deepEqual([net3.get(1), net3.get(2)], [51, 50]);
});

test('好友房：开了邀请只有带邀请码的真人能坐，快速开始不分过去；真人都走了自动关闭', () => {
  const { lobby, clock, mk } = setup();
  const host = mk('host');
  const friend = mk('friend');
  const other = mk('other');
  assert.match(lobby.invite(host.id).error, /先入座/);
  assert.ok(lobby.sit(host.id, 'doudizhu', 1, null).ok);
  const inv = lobby.invite(host.id);
  assert.ok(inv.ok);
  assert.equal(lobby.invite(host.id).code, inv.code, '再点一次还是同一个码');
  assert.equal(lobby.tableState(lobby.getTable('doudizhu', 1), host.id).invite, inv.code);
  assert.ok(lobby.lobbySnapshot().tables.doudizhu.find((t) => t.id === 1).locked);
  assert.match(lobby.sit(other.id, 'doudizhu', 1, null).error, /好友房/);
  assert.match(lobby.sit(other.id, 'doudizhu', 1, null, 'wrong').error, /好友房/);
  assert.notEqual(lobby.quickJoin(other.id, 'doudizhu').id, 1);
  assert.ok(lobby.sit(friend.id, 'doudizhu', 1, null, inv.code).ok);
  // 有真人时不能叫机器人；先走一个真人
  lobby.leave(friend.id);
  lobby.leave(host.id);
  for (let i = 0; i < 30 && clock.tick(); i++);
  assert.ok(!lobby.getTable('doudizhu', 1).invite, '真人都走了，好友房关闭');
  assert.ok(!lobby.lobbySnapshot().tables.doudizhu.find((t) => t.id === 1).locked);
  // 人机对战的桌子不能邀请
  const r = lobby.botGame(host.id, 'doudizhu');
  assert.match(lobby.invite(host.id).error, /人机对战/);
  assert.ok(r.ok);
});
