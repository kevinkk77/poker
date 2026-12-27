/**
 * @file 牛牛规则测试：牌型判断、比大小、输赢数额
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NN, nnEvaluate, nnCompare, nnAmount, nnPotential } from './niuniu-rules.js';

/** 'KS QH 10D 3C 7S' → 牌对象 */
const R = { A: 14, J: 11, Q: 12, K: 13 };
const h = (str) => str.split(' ').map((x) => ({ rank: R[x.slice(0, -1)] ?? Number(x.slice(0, -1)), suit: x.slice(-1) }));

test('牛牛：牌型判断', () => {
  assert.equal(nnEvaluate(h('AS 2H AD 3C 2S')).type, NN.WUXIAO); // 1+2+1+3+2 = 9
  assert.equal(nnEvaluate(h('4S 4H AD 3C 2S')).name, '牛四'); // 4+4+2=10，剩 1+3
  assert.equal(nnEvaluate(h('9S 9H 9D 9C KS')).type, NN.BOMB);
  assert.equal(nnEvaluate(h('JS QH KD JC QS')).type, NN.WUHUA);
  assert.equal(nnEvaluate(h('KS QH 10D 5C 5S')).type, NN.NIUNIU);
  const n9 = nnEvaluate(h('KS QH 10D 4C 5S'));
  assert.deepEqual([n9.type, n9.niu, n9.mult, n9.name], [NN.NIU, 9, 3, '牛九']);
  assert.equal(nnEvaluate(h('KS 3H 7D 4C 4S')).mult, 2); // 3+7+K=20，剩 8 → 牛八 ×2
  assert.equal(nnEvaluate(h('KS 3H 4D 9C 2S')).name, '无牛');
});

test('牛牛：比大小', () => {
  const nn = nnEvaluate(h('KS QH 10D 5C 5S'));
  const n9 = nnEvaluate(h('KH QD 10C 4C 5H'));
  assert.ok(nnCompare(nn, n9) > 0);
  // 同为无牛比最大牌：K♠ > K♥
  const a = nnEvaluate(h('KS 3H 4D 9C 2S'));
  const b = nnEvaluate(h('KH 3D 4C 9H 2D'));
  assert.ok(nnCompare(a, b) > 0);
  // 炸弹牛比四张
  assert.ok(nnCompare(nnEvaluate(h('9S 9H 9D 9C KS')), nnEvaluate(h('8S 8H 8D 8C KH'))) > 0);
  assert.ok(nnCompare(nnEvaluate(h('AS 2H AD 3C 2S')), nnEvaluate(h('9S 9H 9D 9C KS'))) > 0); // 五小牛最大
});

test('牛牛：输赢数额按赢家牌型倍数', () => {
  const nn = nnEvaluate(h('KS QH 10D 5C 5S')); // ×4
  const none = nnEvaluate(h('KH 3D 4C 9H 2D')); // ×1
  assert.equal(nnAmount(20, 2, 3, nn, none), 20 * 2 * 3 * 4);
  assert.equal(nnAmount(20, 0, 1, none, nn), -20 * 1 * 1 * 4); // 不抢当庄按 1 倍
});

test('牛牛：4 张牌的潜力', () => {
  assert.ok(nnPotential(h('KS QH 10D 5C')) > nnPotential(h('AS 2H 6D 9C')));
});
