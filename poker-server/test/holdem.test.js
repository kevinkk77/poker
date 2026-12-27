/**
 * @file 德州扑克牌桌测试
 *
 * 用假时钟驱动牌桌（clock.tick() 立即触发下一个计时器），无需真实等待。
 * 覆盖：盲注与行动顺序、弃牌结算、全下边池、离桌退筹码，以及 300 手随机模拟（检查筹码守恒、无异常）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HoldemTable } from '../src/games/holdem.js';
import { fakeClock, memWallet, seeded, user } from './helpers.js';

/**
 * 创建一张德州牌桌并让 n 个玩家依次坐到 0..n-1 号座位。
 * @param {number} n 人数
 * @param {number} [seed] 洗牌随机种子
 * @param {number} [startCoins] 每个玩家初始趣豆
 */
function setup(n, seed = 1, startCoins = 10000) {
  const clock = fakeClock();
  const wallet = memWallet(startCoins);
  const t = new HoldemTable({ id: 1, wallet, clock, rand: seeded(seed) });
  for (let u = 1; u <= n; u++) assert.ok(t.sit(user(u), u - 1).ok);
  return { t, clock, wallet };
}

/**
 * 系统中的筹码总量 = 所有钱包余额 + 桌上筹码 + 底池。
 * 摊牌阶段底池已分配到各人 stack，total 只是记录，不能重复计算。
 * 这个总量在任何时刻都应保持不变（筹码守恒）。
 */
const totalChips = (t, wallet) =>
  Object.values(wallet.coins).reduce((a, b) => a + b, 0) +
  t.seats.reduce((a, s) => a + (s ? s.stack + s.total * (t.phase === 'showdown' ? 0 : 1) : 0), 0);

test('德州：盲注与基本流程', () => {
  const { t, clock } = setup(3);
  clock.tick(); // 开局
  assert.equal(t.phase, 'preflop');
  const sb = t.seats[t.sbSeat];
  const bb = t.seats[t.bbSeat];
  assert.equal(sb.bet, 10);
  assert.equal(bb.bet, 20);
  // 三人局，翻牌前由按钮位行动（大盲之后）
  assert.equal(t.turn, t.button);
  t.act(t.seats[t.turn].userId, { type: 'call' });
  t.act(t.seats[t.turn].userId, { type: 'call' });
  assert.equal(t.turn, t.bbSeat);
  assert.ok(t.legalActions(t.bbSeat).canCheck);
  t.act(t.seats[t.turn].userId, { type: 'check' });
  assert.equal(t.phase, 'flop');
  assert.equal(t.board.length, 3);
  assert.equal(t.pot, undefined);
  assert.equal(t.potTotal(), 60);
  for (const street of ['turn', 'river', 'showdown']) {
    for (let k = 0; k < 3; k++) t.act(t.seats[t.turn].userId, { type: 'check' });
    assert.equal(t.phase, street);
  }
  assert.ok(t.result.winners.length >= 1);
  const stacks = t.seats.reduce((a, s) => a + (s ? s.stack : 0), 0);
  assert.equal(stacks, 6000);
});

test('德州：弃牌后底池归剩余玩家', () => {
  const { t, clock } = setup(2);
  clock.tick();
  // 两人局：按钮位是小盲，先行动
  assert.equal(t.turn, t.sbSeat);
  t.act(t.seats[t.turn].userId, { type: 'raise', amount: 100 });
  t.act(t.seats[t.turn].userId, { type: 'fold' });
  assert.equal(t.phase, 'showdown');
  assert.equal(t.seats[t.sbSeat].stack, 2020);
  assert.equal(t.seats[t.bbSeat].stack, 1980);
});

test('德州：全下与边池', () => {
  const clock = fakeClock();
  const wallet = memWallet(10000);
  wallet.coins[1] = 500; wallet.coins[2] = 1000; wallet.coins[3] = 2000; // 有多少带多少
  const t = new HoldemTable({ id: 1, wallet, clock, rand: seeded(7) });
  t.sit(user(1), 0); t.sit(user(2), 1); t.sit(user(3), 2);
  clock.tick();
  while (t.phase !== 'showdown') {
    const s = t.seats[t.turn];
    if (s && t.turn >= 0) t.act(s.userId, { type: 'allin' });
    else clock.tick();
  }
  const pots = t.buildPots();
  assert.equal(pots.length, 3); // 主池 1500、边池 1000、未被跟注的 1000 只属于自己
  const sum = t.seats.reduce((a, s) => a + (s ? s.stack : 0), 0);
  assert.equal(sum, 3500);
});

test('德州：随机模拟 300 手，筹码守恒且不报错', () => {
  const { t, clock, wallet } = setup(6, 99, 1e7);
  const rand = seeded(123);
  const initial = 6 * 1e7;
  let hands = 0;
  let guard = 0;
  while (hands < 300 && guard++ < 200000) {
    // 有人需要行动：随机选一个操作（弃牌 15%、过牌/跟注 45%、加注 30%、全下 10%）
    if (t.turn >= 0 && t.seats[t.turn] && t.phase !== 'showdown') {
      const i = t.turn;
      const legal = t.legalActions(i);
      const r = rand();
      let res;
      if (r < 0.15) res = t.act(t.seats[i].userId, { type: 'fold' });
      else if (r < 0.6) res = t.act(t.seats[i].userId, { type: legal.canCheck ? 'check' : 'call' });
      else if (r < 0.9 && legal.canRaise) res = t.act(t.seats[i].userId, { type: 'raise', amount: legal.minRaiseTo + Math.floor(rand() * 100) });
      else res = t.act(t.seats[i].userId, { type: 'allin' });
      assert.ok(res.ok, JSON.stringify(res));
    } else {
      // 无人需要行动：快进到下一个计时器（发牌、结算、开下一手等）
      const before = t.handNo;
      if (!clock.tick()) {
        // 人数不足，补人
        for (let u = 1; u <= 6; u++) {
          if (t.seatOf(u) < 0) t.sit(user(u), null);
        }
      }
      if (t.handNo > before) hands++;
    }
    assert.equal(totalChips(t, wallet), initial);
  }
  assert.ok(hands >= 300, `只完成了 ${hands} 手`);
});

test('德州：离桌返还筹码', () => {
  const { t, clock, wallet } = setup(3);
  clock.tick();
  const leaver = t.seats[t.turn].userId;
  t.leave(leaver);
  assert.ok(wallet.coins[leaver] >= 10000 - 20);
  assert.equal(t.seatOf(leaver), -1);
});
