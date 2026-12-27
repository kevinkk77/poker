/**
 * @file 21 点规则测试
 *
 * 逐条检查点数、黑杰克、分牌和基本策略；按基本策略模拟返还率的测试在 poker-server/test/casino.test.js。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bjValue, isBlackjack, canSplitCards, basicStrategy, dealerShouldHit } from './blackjack-rules.js';

const card = (rank, suit = 'S') => ({ id: Math.random(), rank, suit });

test('21点：点数、黑杰克、分牌', () => {
  assert.deepEqual(bjValue([card(14), card(6)]), { total: 17, soft: true });
  assert.deepEqual(bjValue([card(14), card(6), card(10)]), { total: 17, soft: false });
  assert.deepEqual(bjValue([card(14), card(14), card(9)]), { total: 21, soft: true });
  assert.ok(isBlackjack([card(14), card(12)]));
  assert.ok(!isBlackjack([card(14), card(12)], true)); // 分牌后不算黑杰克
  assert.ok(canSplitCards([card(12), card(10)]));
  assert.ok(!canSplitCards([card(9), card(10)]));
  assert.ok(dealerShouldHit([card(10), card(6)]));
  assert.ok(!dealerShouldHit([card(14), card(6)])); // 软 17 停
});

test('21点：基本策略抽查', () => {
  const all = { canDouble: true, canSplit: true };
  const bs = (a, b, up) => basicStrategy([card(a), card(b)], card(up), all);
  assert.equal(bs(14, 14, 10), 'split');
  assert.equal(bs(8, 8, 14), 'split');
  assert.equal(bs(10, 10, 6), 'stand');
  assert.equal(bs(6, 5, 6), 'double');
  assert.equal(bs(10, 6, 10), 'hit');
  assert.equal(bs(10, 6, 6), 'stand');
  assert.equal(bs(10, 2, 3), 'hit');
  assert.equal(bs(14, 7, 9), 'hit');
  assert.equal(bs(14, 7, 7), 'stand');
  assert.equal(basicStrategy([card(6), card(5)], card(6), { canDouble: false, canSplit: false }), 'hit');
});
