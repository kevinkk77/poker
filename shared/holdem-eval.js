/**
 * @file 德州扑克牌型评估（前后端共享）
 *
 * 核心思路：
 *   1. eval5() 把恰好 5 张牌评估成一个“分数数组” [牌型等级, 比较点1, 比较点2, ...]；
 *   2. 两个分数数组按位比较（compareScore），先比牌型等级，再依次比较比较点；
 *   3. bestHand() 从 7 张牌（2 张底牌 + 5 张公共牌）中枚举所有 C(7,5)=21 种组合，取分数最大者。
 *
 * 7 张牌只有 21 种组合，直接枚举即可，速度足够，也最不容易出错。
 */

/**
 * 牌型名称，下标即牌型等级（数字越大越强）。
 * 0 高牌 < 1 一对 < 2 两对 < 3 三条 < 4 顺子 < 5 同花 < 6 葫芦 < 7 四条 < 8 同花顺 < 9 皇家同花顺
 */
export const HAND_NAMES = [
  '高牌', '一对', '两对', '三条', '顺子', '同花', '葫芦', '四条', '同花顺', '皇家同花顺',
];

/**
 * 评估恰好 5 张牌。
 *
 * 返回的分数数组可直接比较大小，例如：
 *   - 两对 9 和 8，踢脚 A  → [2, 9, 8, 14]
 *   - 顺子 A2345（最小顺子）→ [4, 5]
 *   - 同花 K 高             → [5, 13, 11, 9, 7, 2]
 *
 * @param {Array<{suit:string,rank:number}>} cards 5 张牌
 * @returns {number[]} 分数数组 [牌型等级, ...比较点]
 */
export function eval5(cards) {
  // 点数从大到小排序，后面的“高牌比较”直接用这个顺序
  const ranks = cards.map((c) => c.rank).sort((a, b) => b - a);
  // 是否同花：所有牌花色都和第一张相同
  const flush = cards.every((c) => c.suit === cards[0].suit);

  // ---- 判断顺子 ----
  const uniq = [...new Set(ranks)]; // 去重后的点数（仍是从大到小）
  let straightHigh = 0; // 顺子的最大点数，0 表示不是顺子
  if (uniq.length === 5) {
    if (uniq[0] - uniq[4] === 4) straightHigh = uniq[0]; // 普通顺子：最大最小相差 4
    else if (uniq[0] === 14 && uniq[1] === 5 && uniq[4] === 2) straightHigh = 5; // 特例 A2345，A 当 1 用，算 5 高
  }

  // ---- 统计每个点数出现的次数 ----
  const counts = {};
  for (const r of ranks) counts[r] = (counts[r] || 0) + 1;
  // groups：[[点数, 张数], ...]，按“张数多的在前，张数相同点数大的在前”排序
  // 例如葫芦 99944 → [[9,3],[4,2]]；两对 9988A → [[9,2],[8,2],[14,1]]
  const groups = Object.entries(counts)
    .map(([r, n]) => [Number(r), n])
    .sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  // 按上面的顺序取出点数，正好是该牌型的比较顺序
  const byGroup = groups.map((g) => g[0]);

  // ---- 从大到小依次判断牌型 ----
  if (straightHigh && flush) return [straightHigh === 14 ? 9 : 8, straightHigh]; // 皇家同花顺 / 同花顺
  if (groups[0][1] === 4) return [7, ...byGroup]; // 四条：先比四条点数，再比单张
  if (groups[0][1] === 3 && groups[1][1] === 2) return [6, ...byGroup]; // 葫芦：先比三条，再比对子
  if (flush) return [5, ...ranks]; // 同花：逐张比较
  if (straightHigh) return [4, straightHigh]; // 顺子：只比最大点
  if (groups[0][1] === 3) return [3, ...byGroup]; // 三条
  if (groups[0][1] === 2 && groups[1][1] === 2) return [2, ...byGroup]; // 两对：大对、小对、踢脚
  if (groups[0][1] === 2) return [1, ...byGroup]; // 一对：对子、再三张踢脚
  return [0, ...ranks]; // 高牌：逐张比较
}

/**
 * 比较两个分数数组。
 *
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number} 正数表示 a 大，负数表示 b 大，0 表示完全相同（平分底池）
 */
export function compareScore(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * 从 5~7 张牌中选出最佳的 5 张组合。
 *
 * @param {Array<{suit:string,rank:number}>} cards 5~7 张牌（底牌 + 公共牌）
 * @returns {{score:number[], cards:object[], name:string}}
 *          score：分数数组；cards：组成最佳牌型的 5 张牌；name：牌型中文名
 */
export function bestHand(cards) {
  let best = null;
  const n = cards.length;
  const idx = [0, 1, 2, 3, 4];
  const combos = []; // 所有“选 5 张”的下标组合

  // 递归生成 C(n,5) 种组合：从 start 开始依次挑选，挑够 5 个就记录下来
  const rec = (start, pick) => {
    if (pick.length === 5) { combos.push(pick.slice()); return; }
    for (let i = start; i < n; i++) { pick.push(i); rec(i + 1, pick); pick.pop(); }
  };
  if (n === 5) combos.push(idx); else rec(0, []);

  // 逐个评估，保留分数最大的组合
  for (const combo of combos) {
    const five = combo.map((i) => cards[i]);
    const score = eval5(five);
    if (!best || compareScore(score, best.score) > 0) best = { score, cards: five };
  }
  return { ...best, name: HAND_NAMES[best.score[0]] };
}
