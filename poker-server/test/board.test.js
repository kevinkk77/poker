/**
 * @file 棋类牌桌测试：开局、轮流走、每局 100 趣豆结算、认输、求和、超时、离开判负、交换先手
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GomokuTable, XiangqiTable } from '../src/games/board-table.js';
import { fakeClock, memWallet, seeded, user } from './helpers.js';

function setup(Cls = GomokuTable) {
  const clock = fakeClock();
  const wallet = memWallet(1000);
  const t = new Cls({ id: 1, wallet, clock, rand: seeded(1) });
  t.sit(user(1), 0);
  t.sit(user(2), 1);
  t.ready(1);
  t.ready(2);
  return { t, clock, wallet };
}

/** 五子棋：先手在第 7 行连五，后手在第 8 行陪下 */
function playFive(t, firstUid, secondUid) {
  for (let k = 0; k < 4; k++) {
    assert.ok(t.act(firstUid, { type: 'move', move: { x: 3 + k, y: 7 } }).ok);
    assert.ok(t.act(secondUid, { type: 'move', move: { x: 3 + k, y: 8 } }).ok);
  }
  assert.ok(t.act(firstUid, { type: 'move', move: { x: 7, y: 7 } }).ok);
}

test('棋类：两人准备开局，轮流走；五连获胜，输家付 100 趣豆；下一局交换先手', () => {
  const { t, clock, wallet } = setup();
  assert.equal(t.phase, 'playing');
  assert.equal(t.turnSeat, 0);
  assert.ok(t.act(2, { type: 'move', move: { x: 0, y: 0 } }).error, '没轮到后手');
  playFive(t, 1, 2);
  assert.equal(t.phase, 'gameEnd');
  assert.equal(t.result.winSeat, 0);
  assert.deepEqual(t.result.delta, [100, -100]);
  assert.equal(wallet.coins[1], 1100);
  assert.equal(wallet.coins[2], 900);
  assert.deepEqual(wallet.stats.map((s) => s.won), [true, false]);
  // 结算画面：两人都点“进入下一局”，先手换成 2 号
  t.ready(1);
  t.ready(2);
  assert.equal(t.phase, 'playing');
  assert.equal(t.gameNo, 2);
  assert.equal(t.turnSeat, 1);
  assert.equal(t.stateFor(2).mySide, 0);
  playFive(t, 2, 1);
  assert.equal(wallet.coins[1], 1000);
  // 倒计时到了也会自动开下一局
  clock.tick();
  assert.equal(t.gameNo, 3);
});

test('棋类：认输、和棋（提出 → 对方同意）、走棋视为拒绝和棋', () => {
  const { t, wallet } = setup();
  assert.ok(t.act(1, { type: 'draw' }).ok);
  assert.equal(t.drawOffer, 0);
  t.act(2, { type: 'move', move: { x: 1, y: 1 } }); // 不是 2 号走，报错，不影响
  assert.ok(t.act(1, { type: 'move', move: { x: 5, y: 5 } }).ok);
  assert.equal(t.drawOffer, 0, '自己走棋不撤回');
  assert.ok(t.act(2, { type: 'move', move: { x: 6, y: 6 } }).ok);
  assert.equal(t.drawOffer, null, '对方走棋视为拒绝');
  t.act(2, { type: 'draw' });
  t.act(1, { type: 'draw' });
  assert.equal(t.phase, 'gameEnd');
  assert.equal(t.result.winSeat, null);
  assert.equal(wallet.balance(1), 1000);
  t.ready(1); t.ready(2);
  t.act(2, { type: 'resign' });
  assert.equal(t.result.winSeat, 0);
  assert.equal(wallet.coins[1], 1100);
});

test('棋类：步时到了判负；对局中离开判负', () => {
  const { t, clock, wallet } = setup(XiangqiTable);
  assert.equal(t.deadline, 60000);
  clock.tick();
  assert.equal(t.phase, 'gameEnd');
  assert.equal(t.result.winSeat, 1);
  assert.match(t.result.reason, /超时/);
  t.ready(1); t.ready(2);
  assert.equal(t.phase, 'playing');
  t.leave(1);
  assert.equal(wallet.coins[1], 900 - 100);
  assert.equal(wallet.coins[2], 1100 + 100);
  assert.equal(t.phase, 'waiting');
  assert.equal(t.playerCount(), 1);
});

test('棋类：输家余额不足 100 时有多少付多少', () => {
  const { t, wallet } = setup();
  wallet.coins[2] = 30;
  t.act(2, { type: 'resign' });
  assert.equal(wallet.coins[1], 1030);
  assert.equal(wallet.coins[2], 0);
  assert.deepEqual(t.result.delta, [30, -30]);
});
