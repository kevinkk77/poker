/**
 * @file 斗地主规则（前后端共享）
 *
 * 一副牌 54 张，3 人；地主 20 张（17 + 3 张底牌），农民各 17 张。
 *
 * 牌力 power：3 < 4 < … < K < A < 2 < 小王 < 大王
 *   实现上 3..14 不变（14=A），2 映射为 15，小王 16，大王 17。
 * 顺子、连对、飞机只能用 3~A（不能带 2 和王）。
 *
 * 牌型：
 *   单张、对子、三张、三带一、三带一对、顺子（≥5 张）、连对（≥3 对）、
 *   飞机（≥2 个连续三张）、飞机带单（每个三张带 1 张）、飞机带对（每个三张带 1 对）、
 *   四带二（带 2 张单牌）、四带两对、炸弹（4 张同点）、王炸（大小王）。
 *
 * 比较：王炸最大；炸弹可以压任何非炸弹牌型，炸弹之间比点数；
 *       其余牌型必须同类型、同张数，比主体点数。
 */

import { SMALL_JOKER, BIG_JOKER } from './cards.js';
import { splitCost, compareCost } from './hint-cost.js';

/** 牌型常量 */
export const D = {
  SINGLE: 'single',
  PAIR: 'pair',
  TRIPLE: 'triple',
  TRIPLE1: 'triple1', // 三带一
  TRIPLE2: 'triple2', // 三带一对
  STRAIGHT: 'straight', // 顺子
  PAIRS: 'pairs', // 连对
  PLANE: 'plane', // 飞机（不带）
  PLANE1: 'plane1', // 飞机带单
  PLANE2: 'plane2', // 飞机带对
  FOUR2: 'four2', // 四带二
  FOUR22: 'four22', // 四带两对
  BOMB: 'bomb', // 炸弹
  ROCKET: 'rocket', // 王炸
};

/** 牌型中文名 */
export const DDZ_TYPE_NAME = {
  single: '单张', pair: '对子', triple: '三张', triple1: '三带一', triple2: '三带一对',
  straight: '顺子', pairs: '连对', plane: '飞机', plane1: '飞机', plane2: '飞机',
  four2: '四带二', four22: '四带两对', bomb: '炸弹', rocket: '王炸',
};

/** 点数 → 牌力（2 最大，仅次于王） */
export const ddzPower = (rank) => (rank === 2 ? 15 : rank);

/** 是否为炸弹类（炸弹、王炸） */
export const isDdzBomb = (t) => t === D.BOMB || t === D.ROCKET;

/** 手牌排序：牌力从大到小，同点按花色 */
export function ddzSort(cards) {
  const suitOrder = { J: 0, S: 1, H: 2, C: 3, D: 4 };
  return cards.slice().sort((a, b) => ddzPower(b.rank) - ddzPower(a.rank) || suitOrder[a.suit] - suitOrder[b.suit] || a.id - b.id);
}

/** 统计每个牌力的张数 */
function countPowers(cards) {
  const counts = {};
  for (const c of cards) {
    const p = ddzPower(c.rank);
    counts[p] = (counts[p] || 0) + 1;
  }
  return counts;
}

/**
 * 在牌力计数中找“k 个连续牌力、每个至少 req 张”的连续段（只在 3~A 中找）。
 * @returns {number[]} 所有可行连续段的最高牌力
 */
function runTops(counts, k, req) {
  const tops = [];
  for (let top = 3 + k - 1; top <= 14; top++) {
    let ok = true;
    for (let p = top - k + 1; p <= top; p++) if ((counts[p] || 0) < req) { ok = false; break; }
    if (ok) tops.push(top);
  }
  return tops;
}

/**
 * 分析一组牌的所有合法解释。
 * @param {object[]} cards
 * @returns {Array<{type:string, key:number, size:number, len?:number}>}
 *          key：比较大小用的主体牌力（连续牌型为最高牌力）；size：张数；len：连续段长度
 */
export function ddzAnalyze(cards) {
  const n = cards.length;
  const res = [];
  if (!n) return res;
  const counts = countPowers(cards);
  const powers = Object.keys(counts).map(Number);
  const maxCount = Math.max(...Object.values(counts));

  // 王炸
  if (n === 2 && counts[SMALL_JOKER] === 1 && counts[BIG_JOKER] === 1) {
    res.push({ type: D.ROCKET, key: 100, size: 2 });
    return res;
  }
  // 同点：单张、对子、三张、炸弹
  if (powers.length === 1) {
    const p = powers[0];
    if (n === 1) res.push({ type: D.SINGLE, key: p, size: 1 });
    if (n === 2 && p < SMALL_JOKER) res.push({ type: D.PAIR, key: p, size: 2 });
    if (n === 3) res.push({ type: D.TRIPLE, key: p, size: 3 });
    if (n === 4) res.push({ type: D.BOMB, key: p, size: 4 });
    return res;
  }
  // 三带一、三带一对
  if (n === 4 && maxCount === 3) {
    const p = powers.find((x) => counts[x] === 3);
    res.push({ type: D.TRIPLE1, key: p, size: 4 });
  }
  if (n === 5 && powers.length === 2 && maxCount === 3) {
    const p = powers.find((x) => counts[x] === 3);
    const q = powers.find((x) => counts[x] === 2);
    if (q < SMALL_JOKER) res.push({ type: D.TRIPLE2, key: p, size: 5 });
  }
  // 顺子：≥5 张，各不相同且连续，不含 2 和王
  if (n >= 5 && maxCount === 1) {
    const tops = runTops(counts, n, 1);
    if (tops.length) res.push({ type: D.STRAIGHT, key: tops[0], size: n, len: n });
  }
  // 连对：≥3 对连续
  if (n >= 6 && n % 2 === 0 && maxCount === 2 && powers.every((p) => counts[p] === 2)) {
    const tops = runTops(counts, n / 2, 2);
    if (tops.length) res.push({ type: D.PAIRS, key: tops[0], size: n, len: n / 2 });
  }
  // 飞机（不带）：k ≥ 2 个连续三张
  if (n >= 6 && n % 3 === 0 && powers.every((p) => counts[p] === 3)) {
    const tops = runTops(counts, n / 3, 3);
    if (tops.length) res.push({ type: D.PLANE, key: tops[0], size: n, len: n / 3 });
  }
  // 飞机带单：k 个连续三张 + k 张任意单牌
  if (n >= 8 && n % 4 === 0) {
    const k = n / 4;
    const tops = runTops(counts, k, 3);
    if (tops.length) {
      // 带的牌不能同时含大小王（否则等于把王炸拆开当翅膀，规则上一般不允许）
      const rest = { ...counts };
      for (let p = tops[tops.length - 1] - k + 1; p <= tops[tops.length - 1]; p++) rest[p] -= 3;
      if (!(rest[SMALL_JOKER] && rest[BIG_JOKER])) {
        res.push({ type: D.PLANE1, key: tops[tops.length - 1], size: n, len: k });
      }
    }
  }
  // 飞机带对：k 个连续三张 + k 对
  if (n >= 10 && n % 5 === 0) {
    const k = n / 5;
    for (const top of runTops(counts, k, 3).reverse()) {
      const rest = { ...counts };
      for (let p = top - k + 1; p <= top; p++) rest[p] -= 3;
      const ok = Object.entries(rest).every(([p, c]) => c % 2 === 0 && (c === 0 || Number(p) < SMALL_JOKER));
      if (ok) { res.push({ type: D.PLANE2, key: top, size: n, len: k }); break; }
    }
  }
  // 四带二、四带两对
  const fourOf = powers.filter((p) => counts[p] === 4 && p < SMALL_JOKER);
  if (n === 6 && fourOf.length === 1) {
    const rest = { ...counts };
    rest[fourOf[0]] = 0;
    if (!(rest[SMALL_JOKER] && rest[BIG_JOKER])) res.push({ type: D.FOUR2, key: fourOf[0], size: 6 });
  }
  if (n === 8 && fourOf.length >= 1) {
    for (const f of fourOf.sort((a, b) => b - a)) {
      const rest = { ...counts };
      rest[f] = 0;
      const ok = Object.entries(rest).every(([p, c]) => c % 2 === 0 && (c === 0 || Number(p) < SMALL_JOKER));
      if (ok) { res.push({ type: D.FOUR22, key: f, size: 8 }); break; }
    }
  }
  return res;
}

/**
 * play 能否压过 last（last 为空表示自由出牌）。
 */
export function ddzBeats(play, last) {
  if (!last) return true;
  if (play.type === D.ROCKET) return true;
  if (last.type === D.ROCKET) return false;
  if (play.type === D.BOMB && last.type !== D.BOMB) return true;
  if (play.type !== last.type || play.size !== last.size) return false;
  return play.key > last.key;
}

/**
 * 为选中的牌选择一个合法解释：跟牌时取能压过上家的（优先非炸弹），首出时取第一个。
 * @returns {object|null}
 */
export function ddzChoose(cards, last) {
  const all = ddzAnalyze(cards).filter((p) => ddzBeats(p, last));
  if (!all.length) return null;
  all.sort((a, b) => Number(isDdzBomb(a.type)) - Number(isDdzBomb(b.type)) || a.key - b.key);
  return all[0];
}

/** 牌型描述，如“顺子”“飞机”“炸弹” */
export function ddzDescribe(p) {
  return p ? DDZ_TYPE_NAME[p.type] : '';
}

// ======================================================================
// 提示 / 机器人：从手牌中找出能出的牌
// ======================================================================

/**
 * 找出所有能出的牌（用于“提示”与机器人）。
 * 带牌（三带一、飞机的翅膀等）优先挑最小的孤张/对子，尽量不拆其他组合。
 *
 * @param {object[]} hand 手牌
 * @param {object|null} last 上家牌型（首出为 null）
 * 排序：非炸弹在前；非炸弹先比拆牌代价（不拆炸弹、不拆对子三张的在前，见 hint-cost.js），
 * 首出时再按牌型，最后按大小。第一个结果就是“提示”的最优出法。
 *
 * @returns {Array<{cards:object[], play:object, cost:object}>}
 */
export function ddzFindPlays(hand, last) {
  const byPower = {};
  for (const c of hand) (byPower[ddzPower(c.rank)] ||= []).push(c);
  const cnt = (p) => (byPower[p] || []).length;
  const take = (p, k) => (byPower[p] || []).slice(0, k);
  const allPowers = Object.keys(byPower).map(Number).sort((a, b) => a - b);
  const out = [];

  /**
   * 挑选 k 份带牌（每份 unit 张，1=单 2=对），不使用 exclude 中的牌力。
   * 优先选“正好是孤张/对子”的小牌，避免拆炸弹和三张。
   */
  const kickers = (k, unit, exclude) => {
    const options = allPowers.filter((p) => !exclude.has(p) && cnt(p) >= unit && !(unit === 2 && p >= SMALL_JOKER));
    options.sort((a, b) => (cnt(a) === unit ? 0 : 1) - (cnt(b) === unit ? 0 : 1) || (cnt(a) >= 4) - (cnt(b) >= 4) || a - b);
    if (options.length < k) return null;
    return options.slice(0, k).flatMap((p) => take(p, unit));
  };

  // 同点：单、对、三、炸弹
  for (const p of allPowers) {
    for (let size = 1; size <= Math.min(cnt(p), 4); size++) {
      if (p >= SMALL_JOKER && size > 1) continue;
      out.push(take(p, size));
    }
  }
  // 王炸
  if (cnt(SMALL_JOKER) && cnt(BIG_JOKER)) out.push([...take(SMALL_JOKER, 1), ...take(BIG_JOKER, 1)]);
  // 三带一、三带一对
  for (const p of allPowers.filter((x) => cnt(x) >= 3 && x < SMALL_JOKER)) {
    const k1 = kickers(1, 1, new Set([p]));
    if (k1) out.push([...take(p, 3), ...k1]);
    const k2 = kickers(1, 2, new Set([p]));
    if (k2) out.push([...take(p, 3), ...k2]);
  }
  // 顺子、连对、飞机：枚举所有长度与位置
  const runs = (req, minLen) => {
    for (let len = minLen; len <= 12; len++) {
      for (let top = 3 + len - 1; top <= 14; top++) {
        let ok = true;
        for (let p = top - len + 1; p <= top; p++) if (cnt(p) < req) { ok = false; break; }
        if (!ok) continue;
        const main = [];
        const used = new Set();
        for (let p = top - len + 1; p <= top; p++) { main.push(...take(p, req)); used.add(p); }
        if (req === 1) out.push(main);
        if (req === 2) out.push(main);
        if (req === 3) {
          out.push(main);
          const w1 = kickers(len, 1, used);
          if (w1) out.push([...main, ...w1]);
          const w2 = kickers(len, 2, used);
          if (w2) out.push([...main, ...w2]);
        }
      }
    }
  };
  runs(1, 5);
  runs(2, 3);
  runs(3, 2);
  // 四带二、四带两对
  for (const p of allPowers.filter((x) => cnt(x) === 4)) {
    const k1 = kickers(2, 1, new Set([p]));
    if (k1) out.push([...take(p, 4), ...k1]);
    const k2 = kickers(2, 2, new Set([p]));
    if (k2) out.push([...take(p, 4), ...k2]);
  }

  // 过滤出合法且能压过上家的，去重并排序
  const seen = new Set();
  const res = [];
  for (const cards of out) {
    const play = ddzChoose(cards, last);
    if (!play) continue;
    const sig = `${play.type}|${play.key}|${play.size}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    res.push({ cards, play, cost: splitCost(hand, cards, { rankOf: (c) => ddzPower(c.rank), jokerBomb: 2 }) });
  }
  const order = Object.values(D);
  res.sort((a, b) => {
    const ba = isDdzBomb(a.play.type) ? 1 : 0;
    const bb = isDdzBomb(b.play.type) ? 1 : 0;
    if (ba !== bb) return ba - bb;
    if (!ba) { const c = compareCost(a.cost, b.cost); if (c) return c; }
    if (!last) {
      const t = order.indexOf(a.play.type) - order.indexOf(b.play.type);
      if (t) return t;
    }
    return a.play.key - b.play.key || a.play.size - b.play.size;
  });
  return res;
}

/**
 * 手牌强度估算（机器人叫分用）：大牌、炸弹、王越多越强。
 * @returns {number} 大致 0~20 的分数
 */
export function ddzHandStrength(hand) {
  const counts = countPowers(hand);
  let s = 0;
  if (counts[BIG_JOKER]) s += 4;
  if (counts[SMALL_JOKER]) s += 3;
  if (counts[BIG_JOKER] && counts[SMALL_JOKER]) s += 2; // 王炸
  s += (counts[15] || 0) * 2; // 2
  s += (counts[14] || 0) * 1; // A
  for (const [p, c] of Object.entries(counts)) if (c === 4 && Number(p) < SMALL_JOKER) s += 5; // 炸弹
  return s;
}
