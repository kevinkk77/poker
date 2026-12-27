/**
 * @file 一局结束后的“离开牌局 / 进入下一局”：
 *   所有真人都点了立即开下一局；倒计时（5 秒）到了自动开；等待中有人离开 / 掉线就作废回到等待；
 *   掼蛋、升级整场结束后离开不算逃跑。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DoudizhuTable } from '../src/games/doudizhu.js';
import { GuandanTable } from '../src/games/guandan.js';
import { ShengjiTable } from '../src/games/shengji.js';
import { NEXT_ROUND_MS } from '../src/games/base-table.js';
import { fakeClock, memWallet, seeded, user } from './helpers.js';

/** 三人斗地主，靠超时托管打到结算画面 */
function ddzAtHandEnd(seed = 3) {
  const clock = fakeClock();
  const wallet = memWallet(100000);
  const t = new DoudizhuTable({ id: 1, wallet, clock, rand: seeded(seed) });
  for (let u = 1; u <= 3; u++) { wallet.balance(u); assert.ok(t.sit(user(u), u - 1).ok); }
  for (let u = 1; u <= 3; u++) t.ready(u);
  let guard = 0;
  while (t.phase !== 'handEnd' && guard++ < 10000) assert.ok(clock.tick(), `卡住了 phase=${t.phase}`);
  assert.equal(t.phase, 'handEnd');
  return { t, clock, wallet };
}

test('进入下一局：结算画面显示倒计时，全部真人点了立即开下一局', () => {
  const { t } = ddzAtHandEnd();
  const hand = t.handNo;
  const view = t.stateFor(1).next;
  assert.deepEqual(view, { ms: NEXT_ROUND_MS, votes: [] });
  assert.equal(t.deadline - t.clock.now(), NEXT_ROUND_MS);
  assert.ok(t.ready(1).ok);
  assert.ok(t.ready(1).ok, '重复点不报错');
  assert.ok(t.ready(2).ok);
  assert.equal(t.phase, 'handEnd', '还有人没点，继续等');
  assert.deepEqual(t.stateFor(3).next.votes, [0, 1]);
  assert.ok(t.ready(3).ok);
  assert.equal(t.phase, 'bidding');
  assert.equal(t.handNo, hand + 1);
  assert.equal(t.stateFor(1).next, null);
  assert.ok(t.ready(1).error, '开局后不能再点');
});

test('进入下一局：没人点，倒计时到了自动开下一局', () => {
  const { t, clock } = ddzAtHandEnd(4);
  const hand = t.handNo;
  assert.ok(t.ready(2).ok);
  clock.tick();
  assert.equal(t.phase, 'bidding');
  assert.equal(t.handNo, hand + 1);
});

test('进入下一局：等待中有人离开，回到等待，不会再自动开局', () => {
  const { t, clock, wallet } = ddzAtHandEnd(5);
  const before = wallet.balance(2);
  assert.ok(t.ready(1).ok);
  assert.ok(t.leave(2).ok);
  assert.equal(wallet.balance(2), before, '结算画面离开不罚款');
  assert.equal(t.phase, 'waiting');
  assert.equal(t.stateFor(1).next, null);
  assert.equal(clock.tick(), false, '没有残留的计时器');
  assert.equal(t.phase, 'waiting');
  // 回到等待后，ready 恢复成普通的“准备”
  assert.ok(t.ready(1).ok);
  assert.equal(t.seats[0].ready, true);
});

test('进入下一局：等待中有人掉线，倒计时到了回到等待', () => {
  const { t, clock } = ddzAtHandEnd(6);
  t.setOnline(3, false); // 结算画面不算牌局进行中：掉线直接离桌
  assert.equal(t.seatOf(3), -1);
  assert.equal(t.phase, 'waiting');
  clock.tick();
  assert.equal(t.phase, 'waiting');
});

for (const [name, Table] of [['掼蛋', GuandanTable], ['升级', ShengjiTable]]) {
  test(`进入下一局：${name}整场结束后离开不罚款，局间离开照常罚款`, () => {
    const clock = fakeClock();
    const wallet = memWallet(100000);
    const t = new Table({ id: 1, wallet, clock, rand: seeded(1) });
    for (let u = 1; u <= 4; u++) { wallet.balance(u); assert.ok(t.sit(user(u), u - 1).ok); }
    for (let u = 1; u <= 4; u++) t.ready(u);
    // 直接模拟整场结束的结算画面
    t.phase = 'matchEnd';
    t.waitNext(() => t.startMatch());
    assert.ok(t.stateFor(1).next);
    const before = wallet.balance(1);
    assert.ok(t.leave(1).ok);
    assert.equal(wallet.balance(1), before);
    assert.equal(t.phase, 'waiting');
    assert.equal(clock.tick(), false);

    // 局间（roundEnd）离开：比赛还没打完，算逃跑
    assert.ok(t.sit(user(1), 0).ok);
    for (let u = 1; u <= 4; u++) t.ready(u);
    t.phase = 'roundEnd';
    t.waitNext(() => t.startRound());
    const b2 = wallet.balance(2);
    assert.ok(t.leave(2).ok);
    assert.equal(wallet.balance(2), b2 - t.cfg.escapePenalty);
  });

  test(`进入下一局：${name}整场结束后都点了，开新的一场从 2 打起`, () => {
    const clock = fakeClock();
    const wallet = memWallet(100000);
    const t = new Table({ id: 1, wallet, clock, rand: seeded(2) });
    for (let u = 1; u <= 4; u++) { wallet.balance(u); assert.ok(t.sit(user(u), u - 1).ok); }
    for (let u = 1; u <= 4; u++) t.ready(u);
    t.teamLevels = [14, 9];
    t.phase = 'matchEnd';
    t.waitNext(() => t.startMatch());
    for (let u = 1; u <= 4; u++) assert.ok(t.ready(u).ok);
    assert.notEqual(t.phase, 'matchEnd');
    assert.notEqual(t.phase, 'waiting');
    assert.deepEqual(t.teamLevels, [2, 2]);
  });
}

test('进入下一局：开始等待时会推送状态（前端才能显示按钮）', () => {
  const { t } = ddzAtHandEnd(7);
  let pushed = null;
  t.onChange = () => { pushed = t.stateFor(1).next; };
  t.waitNext(() => {});
  assert.deepEqual(pushed, { ms: NEXT_ROUND_MS, votes: [] });
});
