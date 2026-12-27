/**
 * @file 斗地主规则单元测试
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ddzAnalyze, ddzBeats, ddzChoose, ddzFindPlays, D } from './doudizhu-rules.js';
import { makeDecks, shuffle } from './cards.js';

let uid = 5000;
/** 简写建牌：'3' '10' 'J' 'Q' 'K' 'A' '2' 'SJ'(小王) 'BJ'(大王)，花色轮流分配 */
const R = { J: 11, Q: 12, K: 13, A: 14, 2: 2, SJ: 16, BJ: 17 };
const cs = (str) => str.split(' ').map((t, i) => {
  const rank = R[t] ?? Number(t);
  return { id: uid++, suit: rank >= 16 ? 'J' : 'SHCD'[i % 4], rank };
});
const type = (s) => ddzAnalyze(cs(s)).map((p) => p.type);

test('斗地主：牌型识别', () => {
  assert.deepEqual(type('5'), [D.SINGLE]);
  assert.deepEqual(type('5 5'), [D.PAIR]);
  assert.deepEqual(type('SJ BJ'), [D.ROCKET]);
  assert.deepEqual(type('SJ SJ'), []); // 不存在两张小王
  assert.deepEqual(type('7 7 7'), [D.TRIPLE]);
  assert.deepEqual(type('7 7 7 3'), [D.TRIPLE1]);
  assert.deepEqual(type('7 7 7 3 3'), [D.TRIPLE2]);
  assert.deepEqual(type('7 7 7 7'), [D.BOMB]);
  assert.deepEqual(type('3 4 5 6 7'), [D.STRAIGHT]);
  assert.deepEqual(type('10 J Q K A'), [D.STRAIGHT]);
  assert.deepEqual(type('J Q K A 2'), []); // 顺子不能带 2
  assert.deepEqual(type('3 3 4 4 5 5'), [D.PAIRS]);
  assert.deepEqual(type('3 3 4 4'), []); // 连对至少三对
  assert.deepEqual(type('3 3 3 4 4 4'), [D.PLANE]);
  assert.deepEqual(type('3 3 3 4 4 4 9 J'), [D.PLANE1]);
  assert.deepEqual(type('3 3 3 4 4 4 9 9 J J'), [D.PLANE2]);
  assert.deepEqual(type('9 9 9 9 3 5'), [D.FOUR2]);
  assert.deepEqual(type('9 9 9 9 3 3 5 5'), [D.FOUR22]);
  assert.deepEqual(type('3 4 5 6 8'), []);
});

test('斗地主：大小比较', () => {
  const p = (s, last = null) => ddzChoose(cs(s), last);
  assert.ok(ddzBeats(p('2'), p('A')));
  assert.ok(ddzBeats(p('SJ'), p('2')));
  assert.ok(!ddzBeats(p('K K'), p('A A')));
  assert.ok(ddzBeats(p('4 5 6 7 8'), p('3 4 5 6 7')));
  assert.ok(!ddzBeats(p('4 5 6 7 8 9'), p('3 4 5 6 7'))); // 张数不同不能压
  assert.ok(ddzBeats(p('3 3 3 3'), p('A A A K')));
  assert.ok(ddzBeats(p('5 5 5 5'), p('4 4 4 4')));
  assert.ok(ddzBeats(p('SJ BJ'), p('2 2 2 2')));
  assert.equal(p('6 6', p('8 8')), null);
});

test('斗地主：提示与随机手牌', () => {
  const hand = cs('3 3 5 6 7 8 9 9 9 J Q K K 2 SJ');
  const lead = ddzFindPlays(hand, null);
  assert.equal(lead[0].play.type, D.SINGLE);
  const vsPair = ddzFindPlays(hand, ddzChoose(cs('10 10'), null));
  assert.equal(vsPair[0].play.type, D.PAIR);
  assert.equal(vsPair[0].play.key, 13); // KK
  // 跟单张：先出孤张 A，再拆对 / 三张（从小到大），拆王炸的单王最后
  const single = ddzFindPlays(cs('3 5 5 9 9 9 A SJ BJ'), ddzChoose(cs('4'), null));
  assert.deepEqual(single.map((x) => x.play.key), [14, 5, 9, 16, 17, 100], "最后是王炸本身");
  assert.ok(ddzFindPlays(hand, ddzChoose(cs('4 5 6 7 8'), null)).some((x) => x.play.type === D.STRAIGHT));
  // 随机手牌：提示给出的每一手都合法
  let s = 3;
  const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let k = 0; k < 200; k++) {
    const h = shuffle(makeDecks(1, true), rand).slice(0, 20);
    for (const x of ddzFindPlays(h, null)) {
      assert.ok(ddzAnalyze(x.cards).length, '不合法');
      assert.ok(x.cards.every((c) => h.includes(c)));
      assert.equal(new Set(x.cards.map((c) => c.id)).size, x.cards.length);
    }
  }
});
