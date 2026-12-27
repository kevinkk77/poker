/**
 * @file 升级规则测试：牌序、对子与拖拉机、甩牌、跟牌规则、比大小、计分、亮主
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cardValue, isTrump, findRuns, decompose, analyzeLead, checkThrow, validateFollow, trickWinner,
  scoreResult, kittyMultiplier, legalFollow, availableDeclarations, sumPoints, suggestBury,
} from './shengji-rules.js';
import { makeDecks } from './cards.js';

let nextId = 1000;
/** 造牌：c('H', 14) 红桃 A；c('J', 17) 大王 */
const c = (suit, rank) => ({ id: nextId++, suit, rank });
const ctx = { level: 5, trump: 'H' };

test('升级：主牌牌序（打 5，红桃主）', () => {
  const big = c('J', 17), small = c('J', 16), h5 = c('H', 5), s5 = c('S', 5), hA = c('H', 14), h2 = c('H', 2);
  const vals = [big, small, h5, s5, hA, h2].map((x) => cardValue(x, ctx));
  assert.deepEqual(vals, [15, 14, 13, 12, 11, 0]);
  assert.ok([big, small, h5, s5, hA, h2].every((x) => isTrump(x, ctx)));
  assert.ok(!isTrump(c('S', 14), ctx));
  // 无主：级牌都一样大，王在上面
  const nt = { level: 5, trump: null };
  assert.equal(cardValue(c('S', 5), nt), cardValue(c('D', 5), nt));
  assert.equal(cardValue(c('J', 17), nt), 14);
  assert.ok(!isTrump(c('H', 14), nt));
});

test('升级：拖拉机跳过级牌，主牌里副级牌对 + 主级牌对能连', () => {
  // 打 5：♠6 对 + ♠4 对 是拖拉机
  const cards = [c('S', 6), c('S', 6), c('S', 4), c('S', 4)];
  assert.equal(findRuns(cards, ctx)[0].len, 2);
  const lead = analyzeLead(cards, ctx);
  assert.equal(lead.kind, 'tractor');
  // ♥A 对 + ♠5 对 + ♥5 对 + 小王对
  const t = [c('H', 14), c('H', 14), c('S', 5), c('S', 5), c('H', 5), c('H', 5), c('J', 16), c('J', 16)];
  assert.equal(analyzeLead(t, ctx).comps[0].len, 4);
  // 两种花色的副级牌对一样大，不能连
  assert.equal(analyzeLead([c('S', 5), c('S', 5), c('D', 5), c('D', 5)], ctx).kind, 'throw');
});

test('升级：首家必须同一门；甩牌被管住时改出最小的一手', () => {
  assert.ok(analyzeLead([c('S', 14), c('C', 14)], ctx).error);
  const lead = analyzeLead([c('S', 14), c('S', 13), c('S', 13)], ctx); // ♠A + ♠K 对
  assert.equal(lead.kind, 'throw');
  // 别人有 ♠A 对 → 管得住 K 对；单张 A 没人管得住
  const fail = checkThrow(lead, [[c('S', 14), c('S', 14)], [c('D', 3)], [c('S', 2)]], ctx);
  assert.equal(fail.type, 'pair');
  assert.equal(fail.cards[0].rank, 13);
  // 没人管得住：甩牌成功
  assert.equal(checkThrow(lead, [[c('S', 2), c('S', 3)], [c('D', 3)], [c('H', 3)]], ctx), null);
});

test('升级：跟牌规则', () => {
  const lead = analyzeLead([c('S', 9), c('S', 9)], ctx);
  const s3a = c('S', 3), s3b = c('S', 3), s8 = c('S', 8), d2 = c('D', 2), hK = c('H', 13);
  const hand = [s3a, s3b, s8, d2, hK];
  assert.match(validateFollow(hand, [s8, d2], lead, ctx), /跟/); // 有 ♠ 必须跟 ♠
  assert.match(validateFollow(hand, [s8, s3a], lead, ctx), /对子/); // 有对子必须跟对子
  assert.equal(validateFollow(hand, [s3a, s3b], lead, ctx), null);
  // ♠ 只有一张：跟出这一张，另一张随便
  assert.equal(validateFollow([s8, d2, hK], [s8, hK], lead, ctx), null);
  assert.ok(validateFollow([s8, d2, hK], [d2, hK], lead, ctx));
  // 拖拉机：有拖拉机必须跟拖拉机
  const tl = analyzeLead([c('S', 9), c('S', 9), c('S', 8), c('S', 8)], ctx);
  const a = [c('S', 3), c('S', 3), c('S', 2), c('S', 2), c('S', 12), c('S', 12)];
  assert.match(validateFollow(a, [a[0], a[1], a[4], a[5]], tl, ctx), /拖拉机/);
  assert.equal(validateFollow(a, a.slice(0, 4), tl, ctx), null);
  // 托管给出的跟牌总是合法
  assert.equal(validateFollow(a, legalFollow(a, tl, ctx), tl, ctx), null);
  assert.equal(validateFollow(hand, legalFollow(hand, lead, ctx), lead, ctx), null);
});

test('升级：比大小——同门比大小、主牌毙、牌型不同管不上', () => {
  const lead = analyzeLead([c('S', 9), c('S', 9)], ctx);
  const plays = [
    { seat: 0, cards: [c('S', 9), c('S', 9)] },
    { seat: 1, cards: [c('S', 12), c('S', 12)] }, // 同门更大的对子
    { seat: 2, cards: [c('H', 2), c('H', 3)] }, // 主牌但不是对子：管不上
    { seat: 3, cards: [c('S', 14), c('S', 13)] }, // 不是对子
  ];
  assert.equal(trickWinner(plays, lead, ctx), 1);
  plays[2].cards = [c('H', 2), c('H', 2)]; // 主牌对：毙
  assert.equal(trickWinner(plays, lead, ctx), 2);
  plays[3].cards = [c('H', 3), c('H', 3)]; // 更大的主牌对：盖毙
  assert.equal(trickWinner(plays, lead, ctx), 3);
  // 副级牌一样大：先出的赢
  const l2 = analyzeLead([c('S', 5)], ctx);
  assert.equal(trickWinner([{ seat: 0, cards: [c('S', 5)] }, { seat: 1, cards: [c('D', 5)] }], l2, ctx), 0);
});

test('升级：计分与升级', () => {
  assert.deepEqual(scoreResult(0), { winner: 'dealer', steps: 3 });
  assert.deepEqual(scoreResult(35), { winner: 'dealer', steps: 2 });
  assert.deepEqual(scoreResult(75), { winner: 'dealer', steps: 1 });
  assert.deepEqual(scoreResult(80), { winner: 'defender', steps: 0 });
  assert.deepEqual(scoreResult(125), { winner: 'defender', steps: 1 });
  assert.deepEqual(scoreResult(200), { winner: 'defender', steps: 3 });
  assert.equal(kittyMultiplier(analyzeLead([c('S', 3)], ctx)), 2);
  assert.equal(kittyMultiplier(analyzeLead([c('S', 3), c('S', 3)], ctx)), 4);
  assert.equal(kittyMultiplier(analyzeLead([c('S', 3), c('S', 3), c('S', 4), c('S', 4)], ctx)), 8);
  // 两副牌一共 200 分
  assert.equal(sumPoints(makeDecks(2, true)), 200);
});

test('升级：亮主强度与反主、加固', () => {
  const hand = [c('S', 5), c('S', 5), c('H', 5), c('J', 16), c('J', 16)];
  const all = availableDeclarations(hand, 5, 0, null);
  assert.deepEqual(all.map((o) => `${o.suit}${o.count}`), ['S1', 'S2', 'H1', 'NT2']);
  // 别人亮了单张：只能用对子或王反
  const after = availableDeclarations(hand, 5, 0, { seat: 1, suit: 'D', strength: 1 });
  assert.deepEqual(after.map((o) => `${o.suit}${o.count}`), ['S2', 'NT2']);
  // 自己亮了 ♠ 单张：只能加固成 ♠ 对
  const mine = availableDeclarations(hand, 5, 0, { seat: 0, suit: 'S', strength: 1 });
  assert.deepEqual(mine.map((o) => `${o.suit}${o.count}`), ['S2']);
});

test('升级：扣底建议不扣主牌和分', () => {
  const hand = [...Array(8)].map((_, i) => c('S', [2, 3, 4, 6, 7, 8, 9, 11][i])).concat([c('J', 17), c('H', 2), c('S', 13), c('D', 10)]);
  const b = suggestBury(hand, ctx);
  assert.equal(b.length, 8);
  assert.ok(b.every((x) => !isTrump(x, ctx) && sumPoints([x]) === 0));
  assert.equal(decompose(hand, ctx).length > 0, true);
});
