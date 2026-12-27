/**
 * @file 炸金花规则（前后端共享）
 *
 * 一副牌去掉大小王，每人 3 张。牌型从大到小：
 *   豹子（三张一样）> 顺金（同花顺）> 金花（同花）> 顺子 > 对子 > 单张
 *   顺子里 A 可以当 1：A23 最小，QKA 最大（KA2 不算顺子）。
 *   特殊：不同花色的 2、3、5 能吃豹子（只对豹子有效，碰到别的牌型就是最小的单张）。
 *
 * 同牌型比点数：
 *   豹子比点数；顺子、顺金比最大的一张（A23 算 3 最大）；
 *   对子先比对子再比单张；金花、单张从大到小逐张比。
 *   点数全一样算一样大（不比花色）：比牌时主动比牌的一方算输，最后摊牌时平分底池。
 */

/** 牌型等级（越大越好） */
export const ZJH = { HIGH: 1, PAIR: 2, STRAIGHT: 3, FLUSH: 4, STRAIGHT_FLUSH: 5, LEOPARD: 6 };
export const ZJH_NAME = { 1: '单张', 2: '对子', 3: '顺子', 4: '金花', 5: '顺金', 6: '豹子' };

/**
 * 判断 3 张牌的牌型。
 * @param {Array<{rank:number,suit:string}>} cards rank 2..14（14 = A）
 * @returns {{type:number, ranks:number[], name:string, special235:boolean}}
 *   ranks：比大小用的点数序列（从重要到次要）
 */
export function zjhEvaluate(cards) {
  const r = cards.map((c) => c.rank).sort((a, b) => b - a);
  const flush = cards.every((c) => c.suit === cards[0].suit);
  if (r[0] === r[2]) return { type: ZJH.LEOPARD, ranks: [r[0]], name: '豹子', special235: false };
  let straightTop = 0;
  if (r[0] - r[1] === 1 && r[1] - r[2] === 1) straightTop = r[0];
  else if (r[0] === 14 && r[1] === 3 && r[2] === 2) straightTop = 3; // A23
  if (straightTop) {
    const type = flush ? ZJH.STRAIGHT_FLUSH : ZJH.STRAIGHT;
    return { type, ranks: [straightTop], name: ZJH_NAME[type], special235: false };
  }
  if (flush) return { type: ZJH.FLUSH, ranks: r, name: '金花', special235: false };
  if (r[0] === r[1] || r[1] === r[2]) {
    const pair = r[1];
    const kicker = r[0] === r[1] ? r[2] : r[0];
    return { type: ZJH.PAIR, ranks: [pair, kicker], name: '对子', special235: false };
  }
  const special235 = r[0] === 5 && r[1] === 3 && r[2] === 2;
  return { type: ZJH.HIGH, ranks: r, name: special235 ? '235' : '单张', special235 };
}

/**
 * 比较两手牌：a 大返回正数，b 大返回负数，一样大返回 0。
 * @param {ReturnType<typeof zjhEvaluate>} a
 * @param {ReturnType<typeof zjhEvaluate>} b
 */
export function zjhCompare(a, b) {
  // 235 吃豹子
  if (a.special235 && b.type === ZJH.LEOPARD) return 1;
  if (b.special235 && a.type === ZJH.LEOPARD) return -1;
  if (a.type !== b.type) return a.type - b.type;
  for (let i = 0; i < a.ranks.length; i++) {
    if (a.ranks[i] !== b.ranks[i]) return a.ranks[i] - b.ranks[i];
  }
  return 0;
}

/**
 * 牌力估计（机器人用）：0~1，大约是“这手牌比随机一手牌大”的比例。
 */
export function zjhStrength(ev) {
  switch (ev.type) {
    case ZJH.LEOPARD: return 0.999;
    case ZJH.STRAIGHT_FLUSH: return 0.995;
    case ZJH.FLUSH: return 0.95 + (ev.ranks[0] - 5) / 9 * 0.04;
    case ZJH.STRAIGHT: return 0.92 + (ev.ranks[0] - 3) / 11 * 0.03;
    case ZJH.PAIR: return 0.74 + (ev.ranks[0] - 2) / 12 * 0.17;
    default: {
      // 单张：最大的牌决定大部分（A 大约 0.55~0.73，K 约 0.35~0.5 …）
      const [h, m] = ev.ranks;
      return Math.max(0, Math.min(0.73, (h - 5) / 9 * 0.6 + (m - 2) / 12 * 0.13));
    }
  }
}
