/**
 * @file “提示”排序用的拆牌代价（掼蛋、双扣、斗地主共用）
 *
 * 提示要给出“刚好能压过、又尽量不拆牌”的出法：例如上家出单张，手里有一张孤 9 和一对 4，
 * 应该先提示 9 而不是拆开对 4。代价按轻重分三档，排序时依次比较：
 *   1. 拆炸弹：用了某个点数的一部分，而这个点数在手里有 4 张及以上；或拆开了王炸 / 天王炸；
 *   2. 拆组合：用了某个点数的一部分（拆对子、三张），每拆一个点数记 1；用掉一张百搭（逢人配）也记 1；
 *   3. 牌的大小（由调用方比较）。
 */
import { SMALL_JOKER, BIG_JOKER } from './cards.js';

/**
 * 计算一手牌的拆牌代价。
 * @param {object[]} hand 手牌
 * @param {object[]} cards 要出的牌
 * @param {object} opts
 * @param {(c:object)=>number} opts.rankOf 牌 → 分组用的点数（斗地主、双扣用牌力）
 * @param {(c:object)=>boolean} [opts.isWild] 百搭判断（掼蛋的逢人配）
 * @param {number} opts.jokerBomb 王炸需要的王数：斗地主 2（一大一小），掼蛋 / 双扣 4（两大两小）
 * @returns {{bomb:number, split:number}}
 */
export function splitCost(hand, cards, { rankOf, isWild = () => false, jokerBomb }) {
  const have = {};
  for (const c of hand) if (!isWild(c)) have[rankOf(c)] = (have[rankOf(c)] || 0) + 1;
  const used = {};
  let wilds = 0;
  for (const c of cards) {
    if (isWild(c)) wilds++;
    else used[rankOf(c)] = (used[rankOf(c)] || 0) + 1;
  }
  let bomb = 0;
  let split = wilds;
  for (const [r, n] of Object.entries(used)) {
    if (n >= have[r]) continue;
    if (have[r] >= 4) bomb++;
    else split++;
  }
  // 王炸：手里凑得出，但这手只用了其中一部分王
  const isJoker = (c) => c.rank === SMALL_JOKER || c.rank === BIG_JOKER;
  const small = hand.filter((c) => c.rank === SMALL_JOKER).length;
  const big = hand.filter((c) => c.rank === BIG_JOKER).length;
  const need = jokerBomb / 2;
  if (small >= need && big >= need) {
    const u = cards.filter(isJoker).length;
    if (u > 0 && u < jokerBomb) bomb++;
  }
  return { bomb, split };
}

/**
 * 提示排序比较：先比拆炸弹，再比拆组合。返回 0 表示代价相同，由调用方继续比较牌的大小。
 */
export function compareCost(a, b) {
  return a.bomb - b.bomb || a.split - b.split;
}
