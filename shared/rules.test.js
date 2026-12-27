/**
 * @file 共享规则的单元测试（使用 Node 内置测试框架，运行：npm test）
 *
 * 覆盖：德州牌型识别；掼蛋各牌型识别、逢人配、大小比较、提示、进贡与升级。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bestHand } from './holdem-eval.js';
import { analyze, beats, chooseInterpretation, findPlays, T, tributeCard, upgradeFor } from './guandan-rules.js';

let uid = 1000; // 测试牌的 id 计数器，保证每张牌 id 唯一

/**
 * 用简写创建一张牌，方便写测试。
 * 写法：点数 + 花色，例如 'As'=黑桃A、'Th'=红桃10、'9c'=梅花9；'SJ'=小王，'BJ'=大王。
 * 点数 T/J/Q/K/A 分别表示 10/11/12/13/14。
 */
const c = (s) => {
  if (s === 'SJ') return { id: uid++, suit: 'J', rank: 16 };
  if (s === 'BJ') return { id: uid++, suit: 'J', rank: 17 };
  const map = { T: 10, J: 11, Q: 12, K: 13, A: 14 };
  const r = map[s[0]] ?? Number(s[0]);
  return { id: uid++, suit: s[1].toUpperCase(), rank: r };
};
/** 用空格分隔的简写一次创建多张牌，例如 cs('As Ks Qs') */
const cs = (str) => str.split(' ').map(c);

test('德州：牌型识别', () => {
  assert.equal(bestHand(cs('As Ks Qs Js Ts 2d 3c')).name, '皇家同花顺');
  assert.equal(bestHand(cs('Ah 2d 3c 4s 5h Kd Kc')).name, '顺子');
  assert.equal(bestHand(cs('Ah 2d 3c 4s 5h Kd Kc')).score[1], 5);
  assert.equal(bestHand(cs('9h 9d 9c 4s 4h Kd 2c')).name, '葫芦');
  assert.equal(bestHand(cs('9h 9d 8c 8s 4h 4d Ac')).name, '两对');
  assert.deepEqual(bestHand(cs('9h 9d 8c 8s 4h 4d Ac')).score, [2, 9, 8, 14]);
  assert.equal(bestHand(cs('2h 7h 9h Jh Kh Ad Ac')).name, '同花');
});

test('掼蛋：基本牌型（级牌2）', () => {
  const L = 2;
  assert.equal(analyze(cs('5s'), L)[0].type, T.SINGLE);
  assert.equal(analyze(cs('2s'), L)[0].key, 15); // 级牌大于A
  assert.equal(analyze(cs('5s 5d'), L)[0].type, T.PAIR);
  assert.equal(analyze(cs('SJ SJ'), L)[0].type, T.PAIR);
  assert.equal(analyze(cs('SJ BJ'), L).length, 0);
  assert.equal(analyze(cs('5s 5d 5c'), L)[0].type, T.TRIPLE);
  const fh = analyze(cs('5s 5d 5c 9h 9d'), L);
  assert.equal(fh[0].type, T.FULLHOUSE);
  assert.equal(fh[0].key, 5);
  assert.ok(analyze(cs('As 2d 3c 4s 5h'), L).some((p) => p.type === T.STRAIGHT && p.key === 5));
  assert.ok(analyze(cs('Ts Jd Qc Ks Ah'), L).some((p) => p.type === T.STRAIGHT && p.key === 14));
  assert.ok(analyze(cs('3s 3d 4c 4s 5h 5d'), L).some((p) => p.type === T.WOODEN));
  assert.ok(analyze(cs('7s 7d 7c 8s 8h 8d'), L).some((p) => p.type === T.STEEL));
  assert.equal(analyze(cs('7s 7d 7c 7s 7h'), L)[0].type, T.BOMB);
  assert.equal(analyze(cs('SJ SJ BJ BJ'), L)[0].type, T.JOKER_BOMB);
  assert.ok(analyze(cs('3s 4s 5s 6s 7s'), L).some((p) => p.type === T.STRAIGHT_FLUSH));
  assert.equal(analyze(cs('3s 4s 6s 7s 8s'), L).length, 0);
});

test('掼蛋：逢人配（红桃级牌百搭）', () => {
  const L = 2;
  assert.equal(analyze(cs('5s 2h'), L)[0].type, T.PAIR);
  assert.equal(analyze(cs('5s 2h'), L)[0].key, 5);
  assert.equal(analyze(cs('SJ 2h'), L).length, 0); // 不能配王
  assert.ok(analyze(cs('3s 4d 2h 6c 7s'), L).some((p) => p.type === T.STRAIGHT && p.key === 7));
  assert.equal(analyze(cs('9s 9d 9c 9h 2h'), L)[0].size, 5);
  const sf = chooseInterpretation(cs('9s Ts Js Qs 2h'), L, null);
  assert.equal(sf.type, T.STRAIGHT_FLUSH);
  assert.equal(sf.key, 13);
});

test('掼蛋：大小比较', () => {
  const L = 2;
  const p = (s, last) => chooseInterpretation(cs(s), L, last);
  const bomb4 = p('7s 7d 7c 7h');
  const bomb5 = p('3s 3d 3c 3h 3s');
  const sf = p('3s 4s 5s 6s 7s');
  const bomb6 = p('4s 4d 4c 4h 4s 4d');
  const jb = p('SJ SJ BJ BJ');
  assert.ok(beats(bomb5, bomb4));
  assert.ok(beats(sf, bomb5));
  assert.ok(beats(bomb6, sf));
  assert.ok(beats(jb, bomb6));
  assert.ok(beats(bomb4, p('As Ad')));
  assert.ok(!beats(p('Ks Kd'), p('As Ad')));
  assert.ok(beats(p('2s 2d'), p('As Ad'))); // 级牌对子大于A对
  assert.ok(!beats(p('5s 5d 5c'), p('As Ad')));
  assert.equal(p('6s 6d', p('Ks Kh')), null);
});

test('掼蛋：提示', () => {
  const L = 2;
  const hand = cs('3s 3d 5c 6s 7h 8d 9c Ks Kd Kc Kh 2h');
  const last = chooseInterpretation(cs('4s 4d'), L, null);
  const plays = findPlays(hand, L, last);
  assert.ok(plays.length > 0);
  assert.equal(plays[0].play.type, T.PAIR);
  assert.equal(plays[0].play.key, 5); // 5 + 百搭
  assert.ok(plays.some((x) => x.play.type === T.BOMB));
  const lead = findPlays(hand, L, null);
  assert.equal(lead[0].play.type, T.SINGLE);
  assert.equal(lead[0].play.key, 5, '首出单张不拆对 3，出孤张 5');
  // 跟单张：先出孤张，不拆对子，也不拆 4 个 K 的炸弹
  const single = findPlays(hand, L, chooseInterpretation(cs('4h'), L, null));
  assert.equal(single[0].play.key, 5);
  assert.ok(single.findIndex((x) => x.play.type === T.SINGLE && x.play.key === 13) > single.findIndex((x) => x.play.key === 9));
  for (const x of lead) assert.ok(chooseInterpretation(x.cards, L, null));
});

test('掼蛋：进贡与升级', () => {
  const L = 5;
  assert.equal(tributeCard(cs('3s 5h 5d As'), L).rank, 5); // 5h 为百搭不贡，5d 是级牌最大
  assert.deepEqual(upgradeFor([0, 2, 1, 3]), { team: 0, steps: 3, partnerPos: 1 });
  assert.equal(upgradeFor([1, 0, 3, 2]).steps, 2);
  assert.equal(upgradeFor([1, 0, 2, 3]).steps, 1);
});

test('掼蛋：一键理牌', async () => {
  const { arrangeHand } = await import('./guandan-rules.js');
  const { makeDecks, shuffle } = await import('./cards.js');
  const L = 2;
  // 指定手牌：一个炸弹、一个顺子、一个三连对、对子、单张、逢人配、天王炸
  const hand = cs('9s 9d 9c 9h 3s 4d 5c 6s 7h Js Jd Qc Qs Kd Kh As 8d SJ SJ BJ BJ 2h');
  const groups = arrangeHand(hand, L);
  const types = groups.map((g) => g.type);
  assert.deepEqual(types.slice(0, 2), ['joker_bomb', 'bomb']);
  assert.ok(types.includes('wooden'), JSON.stringify(types)); // JJQQKK
  assert.ok(types.includes('straight')); // 34567
  assert.ok(types.includes('wild'));
  const wooden = groups.find((g) => g.type === 'wooden');
  assert.deepEqual(wooden.cards.map((c) => c.rank), [13, 13, 12, 12, 11, 11]);

  // 随机手牌的性质检查：牌不多不少，每组（单张、逢人配除外）都是一手合法的牌
  const rand = (() => { let s = 7; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();
  for (let k = 0; k < 300; k++) {
    const level = 2 + (k % 13);
    const h = shuffle(makeDecks(2, true), rand).slice(0, 27);
    const gs = arrangeHand(h, level);
    const ids = gs.flatMap((g) => g.cards.map((c) => c.id)).sort((a, b) => a - b);
    assert.deepEqual(ids, h.map((c) => c.id).sort((a, b) => a - b));
    for (const g of gs) {
      if (g.type === 'single' || g.type === 'wild') continue;
      const types2 = analyze(g.cards, level).map((p) => p.type);
      assert.ok(types2.includes(g.type), `${g.type} 不合法: ${g.cards.map((c) => c.suit + c.rank).join(' ')}`);
    }
  }
});
