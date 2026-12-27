/**
 * @file 双扣规则测试：牌型识别、比大小（炸弹档位）、提示、结算倍数
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dkAnalyze, dkChoose, dkBeats, dkFindPlays, dkDescribe, settleDoukou, sumPoints, K,
} from './doukou-rules.js';
import { makeDecks } from './cards.js';

let nid = 1000;
/** 造牌：c('S',5) 黑桃 5；王用 c('J',16) / c('J',17) */
const c = (suit, rank) => ({ id: nid++, suit, rank });
/** 同点的若干张（花色轮换） */
const same = (rank, n) => Array.from({ length: n }, (_, k) => c('SHCD'[k % 4], rank));
const types = (cards) => dkAnalyze(cards).map((p) => p.type);

test('双扣：基本牌型', () => {
  assert.deepEqual(types([c('S', 3)]), [K.SINGLE]);
  assert.deepEqual(types(same(2, 2)), [K.PAIR]);
  assert.deepEqual(types([c('J', 16), c('J', 16)]), [K.PAIR], '两张小王是对子');
  assert.deepEqual(types([c('J', 16), c('J', 17)]), [], '大小王不成对');
  assert.deepEqual(types(same(9, 3)), [K.TRIPLE]);
  assert.deepEqual(types([...same(9, 3), c('S', 4)]), [], '三张不能带牌');
  assert.deepEqual(types([c('S', 10), c('H', 11), c('C', 12), c('D', 13), c('S', 14)]), [K.STRAIGHT]);
  assert.deepEqual(types([c('S', 14), c('H', 2), c('C', 3), c('D', 4), c('S', 5)]), [], '顺子不能带 2');
  assert.deepEqual(types([c('S', 3), c('H', 4), c('C', 5), c('D', 6)]), [], '顺子至少 5 张');
  assert.deepEqual(types([...same(3, 2), ...same(4, 2), ...same(5, 2)]), [K.PAIRS]);
  assert.deepEqual(types([...same(3, 2), ...same(4, 2)]), [], '连对至少 3 对');
  assert.deepEqual(types([...same(7, 3), ...same(8, 3)]), [K.TRIPLES]);
  assert.deepEqual(types([...same(7, 3), ...same(9, 3)]), [], '连三张要相连');
  assert.deepEqual(types(same(6, 4)), [K.BOMB]);
  assert.deepEqual(types(same(6, 8)), [K.BOMB]);
  assert.deepEqual(types([c('J', 16), c('J', 16), c('J', 17), c('J', 17)]), [K.JOKER_BOMB]);
  assert.deepEqual(types([c('H', 5), c('H', 6), c('H', 7), c('H', 8), c('H', 9)]), [K.STRAIGHT, K.STRAIGHT_FLUSH]);
});

test('双扣：炸弹档位 4 炸 < 5 炸 < 同花顺 < 6 炸 < 8 炸 < 天王炸', () => {
  const p = (cards) => dkChoose(cards, null);
  const b4 = p(same(14, 4));
  const b5 = p(same(3, 5));
  const sf = p([c('H', 10), c('H', 11), c('H', 12), c('H', 13), c('H', 14)]);
  const sf6 = p([c('S', 3), c('S', 4), c('S', 5), c('S', 6), c('S', 7), c('S', 8)]);
  const b6 = p(same(3, 6));
  const b8 = p(same(3, 8));
  const jb = p([c('J', 16), c('J', 16), c('J', 17), c('J', 17)]);
  const order = [b4, b5, sf, sf6, b6, b8, jb];
  for (let i = 0; i < order.length; i++) {
    for (let j = 0; j < order.length; j++) {
      assert.equal(dkBeats(order[j], order[i]), j > i, `${dkDescribe(order[j])} vs ${dkDescribe(order[i])}`);
    }
  }
  // 同档位比点数；炸弹压任何非炸弹
  assert.ok(dkBeats(p(same(5, 4)), p(same(4, 4))));
  assert.ok(dkBeats(b4, p([c('J', 17), c('J', 17)])));
  assert.equal(dkDescribe(b8), '8张炸弹');
  assert.equal(dkDescribe(sf6), '6张同花顺');
});

test('双扣：非炸弹要同牌型同张数；2 比 A 大，王最大', () => {
  const p = (cards) => dkChoose(cards, null);
  assert.ok(dkBeats(p([c('S', 2)]), p([c('S', 14)])));
  assert.ok(dkBeats(p([c('J', 16)]), p([c('S', 2)])));
  assert.ok(dkBeats(p([c('J', 17)]), p([c('J', 16)])));
  const s5 = p([c('S', 3), c('H', 4), c('C', 5), c('D', 6), c('S', 7)]);
  const s6 = p([c('S', 4), c('H', 5), c('C', 6), c('D', 7), c('S', 8), c('S', 9)]);
  assert.equal(dkBeats(s6, s5), false, '张数不同不能压');
  // 跟牌时，同花连牌优先当普通顺子（不浪费同花顺）
  const flush = [c('D', 4), c('D', 5), c('D', 6), c('D', 7), c('D', 8)];
  assert.equal(dkChoose(flush, s5).type, K.STRAIGHT);
  assert.equal(dkChoose(flush, null).type, K.STRAIGHT_FLUSH);
});

test('双扣：提示列出能压过上家的牌，非炸弹在前、从小到大', () => {
  const hand = [...same(9, 2), ...same(12, 2), ...same(4, 4), c('S', 3), c('J', 17)];
  const last = dkChoose(same(8, 2), null);
  const plays = dkFindPlays(hand, last);
  assert.deepEqual(plays.map((x) => `${x.play.type}:${x.play.key}`), ['pair:9', 'pair:12', 'bomb:4']);
  for (const x of plays) assert.ok(dkBeats(x.play, last));
  // 跟单张：先出孤张 3，不拆对子，不拆炸弹
  const single = dkFindPlays(hand, dkChoose([c('S', 3)], null)).filter((x) => x.play.type === K.SINGLE);
  assert.equal(dkFindPlays(hand, dkChoose([c('H', 3)], null))[0].play.key, 17, '孤张大王（3 压不过 3）');
  assert.ok(single.findIndex((x) => x.play.key === 4) === single.length - 1, '拆炸弹的 4 排最后');
  // 首出时什么都能出
  assert.ok(dkFindPlays(hand, null).length > 5);
  // 同花顺也能被找出来
  const sfHand = [c('C', 9), c('C', 10), c('C', 11), c('C', 12), c('C', 13), c('S', 3)];
  assert.ok(dkFindPlays(sfHand, null).some((x) => x.play.type === K.STRAIGHT_FLUSH));
});

test('双扣：两副牌共 200 分', () => {
  assert.equal(sumPoints(makeDecks(2, true)), 200);
});

test('双扣：结算倍数', () => {
  assert.deepEqual(settleDoukou([0, 2, 1, 3], [0, 0]), { team: 0, multiple: 3, kind: 'double' });
  assert.deepEqual(settleDoukou([1, 0, 3, 2], [150, 50]), { team: 1, multiple: 2, kind: 'first_third' });
  assert.deepEqual(settleDoukou([0, 1, 3, 2], [60, 140]), { team: 1, multiple: 1, kind: 'points' });
  assert.deepEqual(settleDoukou([0, 1, 3, 2], [120, 80]), { team: 0, multiple: 1, kind: 'points' });
  assert.deepEqual(settleDoukou([0, 1, 3, 2], [100, 100]), { team: null, multiple: 0, kind: 'draw' });
});
