/**
 * @file 双扣牌桌测试：发牌、随机模拟整局（牌数 / 分数 / 趣豆守恒、结算倍数）、接风拿分、中途离开、机器人整局
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DoukouTable } from '../src/games/doukou.js';
import { Lobby } from '../src/lobby.js';
import { dkFindPlays, dkChoose, settleDoukou, sumPoints } from '../../shared/doukou-rules.js';
import { fakeClock, memWallet, seeded, user, memDB } from './helpers.js';

function setup(seed) {
  const clock = fakeClock();
  const wallet = memWallet(100000);
  const t = new DoukouTable({ id: 1, wallet, clock, rand: seeded(seed) });
  for (let u = 1; u <= 4; u++) { wallet.balance(u); assert.ok(t.sit(user(u), u - 1).ok); }
  return { t, clock, wallet };
}

test('双扣：四人准备后发牌，每人 27 张', () => {
  const { t } = setup(1);
  for (let u = 1; u <= 3; u++) t.ready(u);
  assert.equal(t.phase, 'waiting');
  t.ready(4);
  assert.equal(t.phase, 'playing');
  assert.deepEqual(t.seats.map((s) => s.hand.length), [27, 27, 27, 27]);
  const ids = t.seats.flatMap((s) => s.hand.map((c) => c.id));
  assert.equal(new Set(ids).size, 108);
  // 别人只看得到张数
  const view = t.stateFor(1);
  assert.equal(view.hand.length, 27);
  assert.equal(view.seats[1].hand, undefined);
  assert.equal(view.seats[1].cardCount, 27);
  assert.ok(t.act(1, { type: 'pass' }).error || t.turn !== 0);
});

/** 随机打完一局：随机出牌或不出，返回结束时的状态 */
function playHand(t, rand) {
  let guard = 0;
  while (t.phase === 'playing' && guard++ < 5000) {
    const i = t.turn;
    const s = t.seats[i];
    const plays = dkFindPlays(s.hand, t.lastPlay?.play || null);
    let res;
    if (t.lastPlay && (!plays.length || rand() < 0.4)) res = t.act(s.userId, { type: 'pass' });
    else if (plays.length) {
      const pick = rand() < 0.7 ? plays[0] : plays[Math.floor(rand() * plays.length)];
      res = t.act(s.userId, { type: 'play', cardIds: pick.cards.map((c) => c.id) });
    } else res = t.act(s.userId, { type: 'play', cardIds: [s.hand[0].id] });
    assert.ok(res.ok, `${JSON.stringify(res)} seat=${i}`);
    // 牌数守恒：手里 + 已出的不超过 108，且不重复
    const all = t.seats.flatMap((x) => x.hand.map((c) => c.id));
    assert.equal(new Set(all).size, all.length);
  }
  assert.equal(t.phase, 'handEnd');
}

test('双扣：随机模拟多局，分数、趣豆守恒，结算倍数正确', () => {
  const kinds = new Set();
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
    const { t, clock, wallet } = setup(seed);
    const rand = seeded(seed * 7);
    for (let u = 1; u <= 4; u++) t.ready(u);
    for (let h = 0; h < 3; h++) {
      const before = [1, 2, 3, 4].map((u) => wallet.balance(u));
      playHand(t, rand);
      const r = t.result;
      kinds.add(r.kind);
      // 名次完整
      assert.deepEqual(r.finishOrder.slice().sort(), [0, 1, 2, 3]);
      // 抓分 + 末游剩余 = 200（双扣提前结束时，没出完的两人手里还有分）
      const unplayed = r.hands.reduce((n, hand, i) => n + (i === r.leftSeat ? 0 : sumPoints(hand)), 0);
      assert.equal(r.teamPoints[0] + r.teamPoints[1] + unplayed, 200);
      assert.equal(r.seatPoints.reduce((a, b) => a + b, 0) + r.leftPoints + unplayed, 200);
      // 倍数和 settleDoukou 一致
      assert.deepEqual({ team: r.team, multiple: r.multiple, kind: r.kind }, settleDoukou(r.finishOrder, r.teamPoints));
      // 趣豆：赢方每人 +50×倍数，输方每人 -50×倍数
      const after = [1, 2, 3, 4].map((u) => wallet.balance(u));
      const delta = after.map((x, i) => x - before[i]);
      assert.deepEqual(delta, r.delta);
      for (let i = 0; i < 4; i++) {
        const exp = r.team === null ? 0 : (i % 2 === r.team ? 1 : -1) * 50 * r.multiple;
        assert.equal(delta[i], exp);
      }
      // 下一局由头游先出
      const first = r.finishOrder[0];
      clock.tick();
      assert.equal(t.phase, 'playing');
      assert.equal(t.turn, first);
    }
  }
  assert.ok(kinds.has('double') && kinds.has('first_third') && kinds.has('points'), [...kinds].join());
});

test('双扣：一轮里最后出牌的人拿分；出完牌后由对家接风', () => {
  const { t } = setup(3);
  for (let u = 1; u <= 4; u++) t.ready(u);
  const lead = t.turn;
  // 手动布置：首家只剩一张 K（10 分），其余人随便
  const k = { id: 9001, suit: 'S', rank: 13 };
  const five = { id: 9002, suit: 'H', rank: 5 };
  t.seats[lead].hand = [k];
  const nextSeat = (lead + 1) % 4;
  t.seats[nextSeat].hand = [five, ...t.seats[nextSeat].hand.filter((c) => c.rank === 3)].slice(0, 5);
  if (t.seats[nextSeat].hand.length < 2) t.seats[nextSeat].hand.push({ id: 9003, suit: 'D', rank: 3 });
  assert.ok(t.act(lead + 1, { type: 'play', cardIds: [k.id] }).ok);
  assert.equal(t.seats[lead].finished, 1);
  assert.equal(t.trickPoints, 10);
  // 其余三家都不出：K 的 10 分归头游，对家接风
  for (let n = 0; n < 3; n++) assert.ok(t.act(t.seats[t.turn].userId, { type: 'pass' }).ok);
  assert.equal(t.seats[lead].points, 10);
  assert.equal(t.teamPoints[lead % 2], 10);
  assert.equal(t.turn, (lead + 2) % 4, '对家接风');
  assert.equal(t.lastPlay, null);
});

test('双扣：出牌中离开罚款并作废；结算画面离开不罚款', () => {
  const { t, wallet } = setup(4);
  for (let u = 1; u <= 4; u++) t.ready(u);
  const b = wallet.balance(2);
  assert.ok(t.leave(2).ok);
  assert.equal(wallet.balance(2), b - t.cfg.escapePenalty);
  assert.equal(t.phase, 'waiting');
  assert.equal(t.seats.filter((s) => s && s.ready).length, 0);

  const s2 = setup(5);
  for (let u = 1; u <= 4; u++) s2.t.ready(u);
  playHand(s2.t, seeded(11));
  const b3 = s2.wallet.balance(3);
  assert.ok(s2.t.leave(3).ok);
  assert.equal(s2.wallet.balance(3), b3);
  assert.equal(s2.t.phase, 'waiting');
});

test('双扣：选的牌压不过上家时报错', () => {
  const { t } = setup(6);
  for (let u = 1; u <= 4; u++) t.ready(u);
  const lead = t.turn;
  const hand = t.seats[lead].hand;
  const plays = dkFindPlays(hand, null).filter((p) => p.play.type === 'single');
  const top = plays[plays.length - 1];
  assert.ok(t.act(lead + 1, { type: 'play', cardIds: top.cards.map((c) => c.id) }).ok);
  const nx = t.turn;
  const small = t.seats[nx].hand.find((c) => !dkChoose([c], t.lastPlay.play));
  if (small) assert.ok(t.act(nx + 1, { type: 'play', cardIds: [small.id] }).error);
  assert.ok(t.act(nx + 1, { type: 'play', cardIds: [] }).error);
});

test('双扣：人机对战，机器人能把一局打完，真人超时托管', () => {
  const db = memDB();
  const clock = fakeClock();
  const lobby = new Lobby({ db, clock, tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser: () => {}, emitToLobby: () => {}, botOptions: { rand: seeded(3) } });
  const me = db.createUser({ username: 'human', nickname: '真人', avatar: 0, coins: 100000, stats: {} });
  lobby.connect(me.id);
  clearTimeout(db.saveTimer); db.saveTimer = null;
  const r = lobby.botGame(me.id, 'doukou');
  assert.ok(r.ok, JSON.stringify(r));
  const t = lobby.getTable('doukou', r.id);
  assert.equal(t.phase, 'playing');
  let guard = 0;
  while (t.handNo < 3 && guard++ < 200000) assert.ok(clock.tick(), `卡住了 phase=${t.phase}`);
  assert.ok(t.handNo >= 3);
  const u = db.getUser(me.id);
  assert.ok(u.stats.doukou.played >= 2);
  assert.ok(db.data.history[me.id].every((h) => h.practice && h.delta === 0), '人机对战不结算');
});
