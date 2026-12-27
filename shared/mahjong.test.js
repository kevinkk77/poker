/**
 * @file 麻将规则单元测试：胡牌判定、向听数、吃牌、番型
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canHu, shanten, toCounts, waitingTiles, chowOptions, scoreHand } from './mahjong-rules.js';

let uid = 9000;
/** 简写建牌：'123m 456p 11z'，数字后跟花色 m/p/s/z */
const ts = (str) => str.split(' ').flatMap((tok) => {
  const suit = tok.at(-1);
  return [...tok.slice(0, -1)].map((d) => ({ id: uid++, suit, rank: Number(d) }));
});

test('麻将：胡牌判定', () => {
  assert.ok(canHu(ts('123m 456p 789s 11z 555z')));
  assert.ok(canHu(ts('1122m 3344p 5566s 77z'))); // 七对
  assert.ok(canHu(ts('11122233344455m'))); // 清一色
  assert.ok(!canHu(ts('123m 456p 789s 12z 555z')));
  assert.ok(canHu(ts('123m 456p 55s'), 2)); // 两组副露
  assert.ok(!canHu(ts('1122m 3344p 5566s'), 1)); // 有副露不能七对（张数也不对）
});

test('麻将：向听数与听牌', () => {
  assert.equal(shanten(toCounts(ts('123m 456p 789s 11z 555z'))), -1);
  assert.equal(shanten(toCounts(ts('123m 456p 789s 11z 55z'))), 0); // 听 1z/5z
  assert.deepEqual(waitingTiles(toCounts(ts('123m 456p 789s 11z 55z'))).sort(), [27, 31]);
  assert.equal(waitingTiles(toCounts(ts('1112345678999m'))).length, 9); // 九莲宝灯听 9 种
  assert.ok(shanten(toCounts(ts('1357m 2468p 1357s 1z'))) >= 3);
});

test('麻将：吃牌组合', () => {
  const hand = ts('3456m 7z');
  const opts = chowOptions(hand, { id: 1, suit: 'm', rank: 4 });
  assert.equal(opts.length, 2); // 3-4-5（用 35），4-5-6（用 56）；2-3-4 缺 2
  assert.equal(chowOptions(hand, { id: 2, suit: 'z', rank: 1 }).length, 0); // 字牌不能吃
});

test('麻将：番型', () => {
  const names = (r) => r.fans.filter((f) => f.fan).map((f) => f.name);
  assert.deepEqual(names(scoreHand(ts('123m 456p 789s 11z 555z'), [])), ['门前清']);
  assert.deepEqual(names(scoreHand(ts('11122233344455m'), [])), ['清一色', '碰碰胡', '门前清']); // 也能看成四刻一将
  assert.deepEqual(names(scoreHand(ts('12345678999m 111p'), [])), ['门前清']);
  assert.deepEqual(names(scoreHand(ts('1122m 3344m 5566m 77z'), [])), ['混一色', '七对']);
  const pung = { type: 'pung', tiles: ts('999p') };
  assert.deepEqual(names(scoreHand(ts('111m 222s 333p 55z'), [pung])), ['碰碰胡']);
  assert.deepEqual(names(scoreHand(ts('111z 222z 333z 444z 55z'), [])), ['字一色', '碰碰胡', '门前清']);
  const chow = { type: 'chow', tiles: ts('123m') };
  const r = scoreHand(ts('456p 789s 11z 555z'), [chow], { selfDraw: true, afterKong: true });
  assert.deepEqual(names(r), ['杠上开花']);
  assert.equal(scoreHand(ts('456p 789s 11z 555z'), [chow]).total, 1); // 平胡
});
