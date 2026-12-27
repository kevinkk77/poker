/**
 * @file 幸运7规则测试：赔付计算与精确返还率
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slotEvaluate, linePay, exactRTP, slotGrid, SLOT_REELS } from './slots-rules.js';

test('幸运7：单线赔率', () => {
  assert.equal(linePay('seven', 'seven', 'seven'), 300);
  assert.equal(linePay('cherry', 'cherry', 'lemon'), 5);
  assert.equal(linePay('cherry', 'lemon', 'cherry'), 2);
  assert.equal(linePay('lemon', 'cherry', 'cherry'), 0);
  assert.equal(linePay('bell', 'bell', 'bar'), 0);
});

test('幸运7：5 条线结算', () => {
  const grid = [
    ['cherry', 'bell', 'seven'],
    ['seven', 'seven', 'seven'],
    ['lemon', 'lemon', 'lemon'],
  ];
  const r = slotEvaluate(grid, 100); // 每线 20
  // 中线 777 ×300 = 6000；上线樱桃 ×2 = 40；下线柠檬 ×16 = 320；↗ 斜线 lemon-seven-seven 不中；↘ cherry-seven-lemon ×2 = 40
  assert.equal(r.total, 6000 + 40 + 320 + 40);
  assert.deepEqual(r.wins.map((w) => w.line).sort(), [0, 1, 2, 3]);
});

test('幸运7：精确返还率 96.42%', () => {
  const { rtp, hitRate } = exactRTP();
  assert.ok(Math.abs(rtp - 0.96422) < 0.00001, `返还率 ${rtp}`);
  assert.ok(hitRate > 0.4 && hitRate < 0.42);
  // 可见区域由停止位置决定
  const g = slotGrid([0, 0, 0]);
  assert.equal(g[1][0], SLOT_REELS[0][0]);
  assert.equal(g[0][0], SLOT_REELS[0][SLOT_REELS[0].length - 1]);
});
