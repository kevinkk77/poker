/**
 * @file 分区维护的计划（纯函数，不需要 MySQL）：提前建好后面几个月的分区，删掉整个过期的分区
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planPartitions } from '../src/partitions.js';

const names = (ds) => ds.map((d) => `p${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}01`);

test('分区计划：从 pmax 拆出到本月 + 2 个月；已有的不重复建', () => {
  const now = new Date(2026, 11, 7); // 2026-12-07
  const p = planPartitions(['p20261201', 'pmax'], { now, keepDays: 180 });
  assert.deepEqual(names(p.add), ['p20270101', 'p20270201', 'p20270301']);
  assert.deepEqual(p.drop, []);
  const again = planPartitions(['p20261201', 'p20270101', 'p20270201', 'p20270301', 'pmax'], { now, keepDays: 180 });
  assert.deepEqual(again.add, []);
});

test('分区计划：上界不晚于“现在 − 保留天数”的整个删掉，至少留一个；0 天不删；没有 pmax 不拆', () => {
  const list = ['p20261201', 'p20270101', 'p20270201', 'p20270301', 'pmax'];
  const now = new Date(2027, 7, 15); // 2027-08-15，180 天前是 2027-02-16
  assert.deepEqual(planPartitions(list, { now, keepDays: 180 }).drop, ['p20261201', 'p20270101', 'p20270201']);
  assert.deepEqual(planPartitions(list, { now, keepDays: 0 }).drop, []);
  assert.deepEqual(planPartitions(list, { now: new Date(2030, 0, 1), keepDays: 1 }).drop, ['p20261201', 'p20270101', 'p20270201']); // 最后一个留着
  assert.deepEqual(planPartitions(['p20261201'], { now, keepDays: 180 }).add, []);
});
