/**
 * @file 炸金花规则测试：牌型、比大小、235 吃豹子
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ZJH, zjhEvaluate, zjhCompare } from './zjh-rules.js';

const R = { A: 14, J: 11, Q: 12, K: 13 };
const h = (str) => zjhEvaluate(str.split(' ').map((x) => ({ rank: R[x.slice(0, -1)] ?? Number(x.slice(0, -1)), suit: x.slice(-1) })));

test('炸金花：牌型', () => {
  assert.equal(h('AS AH AD').type, ZJH.LEOPARD);
  assert.equal(h('QS KS AS').type, ZJH.STRAIGHT_FLUSH);
  assert.equal(h('2S 9S KS').type, ZJH.FLUSH);
  assert.equal(h('AS 2H 3D').type, ZJH.STRAIGHT); // A23
  assert.equal(h('KS AH 2D').type, ZJH.HIGH); // KA2 不是顺子
  assert.equal(h('9S 9H KD').type, ZJH.PAIR);
  assert.equal(h('2S 3H 5D').special235, true);
  assert.equal(h('2S 3S 5S').special235, false); // 同花的 235 是金花
});

test('炸金花：比大小', () => {
  const order = ['AS AH AD', 'QS KS AS', 'AS 2S 3S', '2S 9S KS', 'QS KH AD', 'AS 2H 3D', 'AS AH KD', '2S 2H 3D', 'AS KH JD', '2S 3H 5D'];
  for (let i = 0; i + 1 < order.length; i++) assert.ok(zjhCompare(h(order[i]), h(order[i + 1])) > 0, `${order[i]} > ${order[i + 1]}`);
  assert.equal(zjhCompare(h('AS KH JD'), h('AH KD JC')), 0); // 点数一样
  assert.ok(zjhCompare(h('9S 9H KD'), h('9C 9D QD')) > 0); // 对子一样比单张
  assert.ok(zjhCompare(h('AS KH 3D'), h('AH QD JC')) > 0);
});

test('炸金花：235 只吃豹子', () => {
  assert.ok(zjhCompare(h('2S 3H 5D'), h('AS AH AD')) > 0);
  assert.ok(zjhCompare(h('2S 3H 5D'), h('2H 2D 4C')) < 0); // 碰到对子还是最小的单张
});
