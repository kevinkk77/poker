/**
 * @file 双扣规则（前后端共享）
 *
 * 基本设定：两副牌 108 张（含 4 张王），4 人每人 27 张；座位 0、2 一队，1、3 一队。不打级、不进贡，王不当百搭。
 *
 * 牌力 power：3 < 4 < … < K < A < 2 < 小王 < 大王
 *   实现上 3..14 不变（14=A），2 映射为 15，小王 16，大王 17。
 * 顺子、连对、连三张、同花顺只能用 3~A（不能带 2 和王）。
 *
 * 牌型：
 *   单张、对子（两张小王、两张大王也算对子）、三张（不带牌）、
 *   顺子（≥5 张）、连对（≥3 对）、连三张（≥2 个连续三张，如 333444）；
 *   炸弹：4~8 张同点数；同花顺：≥5 张同花色连牌；天王炸：四个王。
 *
 * 比较：
 *   - 炸弹可以压任何非炸弹；炸弹之间先比档位：4 炸 < 5 炸 < 同花顺 < 6 炸 < 7 炸 < 8 炸 < 天王炸，
 *     同档位比点数（同花顺先比张数再比最大的牌）；
 *   - 非炸弹必须同牌型、同张数，比主体点数。
 *
 * 计分：5 是 5 分，10、K 是 10 分，两副牌共 200 分。见 settleDoukou()。
 */

import { SMALL_JOKER, BIG_JOKER, SUIT_SYMBOL, RANK_LABEL } from './cards.js';
import { splitCost, compareCost } from './hint-cost.js';

/** 牌型常量 */
export const K = {
  SINGLE: 'single',
  PAIR: 'pair',
  TRIPLE: 'triple',
  STRAIGHT: 'straight', // 顺子
  PAIRS: 'pairs', // 连对
  TRIPLES: 'triples', // 连三张
  BOMB: 'bomb', // 4~8 张炸弹
  STRAIGHT_FLUSH: 'straight_flush', // 同花顺
  JOKER_BOMB: 'joker_bomb', // 天王炸
};

/** 牌型中文名 */
export const DK_TYPE_NAME = {
  single: '单张', pair: '对子', triple: '三张', straight: '顺子', pairs: '连对', triples: '连三张',
  bomb: '炸弹', straight_flush: '同花顺', joker_bomb: '天王炸',
};

/** 点数 → 牌力（2 最大，仅次于王） */
export const dkPower = (rank) => (rank === 2 ? 15 : rank);

/** 是否为炸弹类 */
export const isDkBomb = (t) => t === K.BOMB || t === K.STRAIGHT_FLUSH || t === K.JOKER_BOMB;

/** 一张牌的分值：5 → 5 分，10、K → 10 分 */
export const cardPoints = (c) => (c.rank === 5 ? 5 : c.rank === 10 || c.rank === 13 ? 10 : 0);

/** 一组牌的总分 */
export const sumPoints = (cards) => cards.reduce((n, c) => n + cardPoints(c), 0);

/** 手牌排序：牌力从大到小，同点按花色 */
export function dkSort(cards) {
  const suitOrder = { J: 0, S: 1, H: 2, C: 3, D: 4 };
  return cards.slice().sort((a, b) => dkPower(b.rank) - dkPower(a.rank) || suitOrder[a.suit] - suitOrder[b.suit] || a.id - b.id);
}

/** 统计每个牌力的张数 */
function countPowers(cards) {
  const counts = {};
  for (const c of cards) {
    const p = dkPower(c.rank);
    counts[p] = (counts[p] || 0) + 1;
  }
  return counts;
}

/**
 * 是否正好是“len 个连续牌力（3~A）、每个正好 req 张”。
 * @returns {number|null} 最大牌力；不是则 null
 */
function exactRun(counts, req, minLen) {
  const ps = Object.keys(counts).map(Number).sort((a, b) => a - b);
  if (ps.length < minLen || ps[ps.length - 1] > 14) return null;
  for (let k = 0; k < ps.length; k++) {
    if (counts[ps[k]] !== req) return null;
    if (k && ps[k] !== ps[k - 1] + 1) return null;
  }
  return ps[ps.length - 1];
}

/**
 * 分析一组牌的所有合法解释。
 * @param {object[]} cards
 * @returns {Array<{type:string, key:number, size:number, tier?:number, len?:number}>}
 *          key：比较大小用的主体牌力（连续牌型为最大牌力）；size：张数；tier：炸弹档位
 */
export function dkAnalyze(cards) {
  const n = cards.length;
  const res = [];
  if (!n) return res;
  const counts = countPowers(cards);
  const powers = Object.keys(counts).map(Number);

  // 天王炸：四个王
  if (n === 4 && (counts[SMALL_JOKER] || 0) === 2 && (counts[BIG_JOKER] || 0) === 2) {
    res.push({ type: K.JOKER_BOMB, key: 100, size: 4, tier: 100 });
    return res;
  }
  // 同点：单张、对子、三张、炸弹
  if (powers.length === 1) {
    const p = powers[0];
    if (n === 1) res.push({ type: K.SINGLE, key: p, size: 1 });
    if (n === 2) res.push({ type: K.PAIR, key: p, size: 2 }); // 两张小王 / 两张大王也是对子
    if (n === 3 && p < SMALL_JOKER) res.push({ type: K.TRIPLE, key: p, size: 3 });
    if (n >= 4 && n <= 8 && p < SMALL_JOKER) res.push({ type: K.BOMB, key: p, size: n, tier: n });
    return res;
  }
  // 顺子 / 同花顺
  if (n >= 5) {
    const top = exactRun(counts, 1, 5);
    if (top) {
      res.push({ type: K.STRAIGHT, key: top, size: n, len: n });
      if (cards.every((c) => c.suit === cards[0].suit)) {
        // 同花顺在 5 炸和 6 炸之间（tier 5.5）；同花顺之间先比张数再比最大的牌
        res.push({ type: K.STRAIGHT_FLUSH, key: n * 100 + top, size: n, len: n, tier: 5.5 });
      }
    }
  }
  // 连对
  if (n >= 6 && n % 2 === 0) {
    const top = exactRun(counts, 2, 3);
    if (top) res.push({ type: K.PAIRS, key: top, size: n, len: n / 2 });
  }
  // 连三张
  if (n >= 6 && n % 3 === 0) {
    const top = exactRun(counts, 3, 2);
    if (top) res.push({ type: K.TRIPLES, key: top, size: n, len: n / 3 });
  }
  return res;
}

/**
 * play 能否压过 last（last 为 null 表示首出，任何合法牌型都可以）。
 */
export function dkBeats(play, last) {
  if (!last) return true;
  const pb = isDkBomb(play.type);
  const lb = isDkBomb(last.type);
  if (pb && !lb) return true;
  if (!pb && lb) return false;
  if (pb && lb) {
    if (play.tier !== last.tier) return play.tier > last.tier;
    return play.key > last.key;
  }
  return play.type === last.type && play.size === last.size && play.key > last.key;
}

/** 排序用：非炸弹为 -1，炸弹按档位、点数 */
const bombOrder = (p) => (isDkBomb(p.type) ? p.tier * 10000 + p.key : -1);

/**
 * 为选中的一组牌选择一个合法解释（服务端判定、前端“出牌”按钮共用）。
 *   - 跟牌：只保留能压过上家的，优先非炸弹（不浪费同花顺），其次最小的炸弹；
 *   - 首出：选最强的解释（同花连牌当同花顺）。
 * @returns {object|null} 不合法或压不过时为 null
 */
export function dkChoose(cards, last) {
  const all = dkAnalyze(cards);
  if (!all.length) return null;
  if (last) {
    const ok = all.filter((p) => dkBeats(p, last));
    if (!ok.length) return null;
    ok.sort((a, b) => bombOrder(a) - bombOrder(b) || a.key - b.key);
    return ok[0];
  }
  all.sort((a, b) => bombOrder(b) - bombOrder(a) || b.key - a.key);
  return all[0];
}

/** 牌型描述，例如“对子”“6张炸弹”“同花顺” */
export function dkDescribe(p) {
  if (!p) return '';
  const name = DK_TYPE_NAME[p.type];
  if (p.type === K.BOMB) return `${p.size}张${name}`;
  if (p.type === K.STRAIGHT_FLUSH && p.size > 5) return `${p.size}张${name}`;
  return name;
}

/**
 * 从手牌中找出所有能出的组合（“提示”、托管、机器人用）。
 * 同一种牌型 + 大小只保留一种出法；非炸弹在前、炸弹在后，各自从小到大；
 * 非炸弹先比拆牌代价（不拆炸弹、不拆对子三张的在前，见 hint-cost.js）。第一个结果就是“提示”的最优出法。
 *
 * @param {object[]} hand
 * @param {object|null} last 上家牌型（首出为 null）
 * @returns {Array<{cards:object[], play:object}>}
 */
export function dkFindPlays(hand, last) {
  const byPower = {};
  for (const c of hand) (byPower[dkPower(c.rank)] ||= []).push(c);
  const cnt = (p) => (byPower[p] || []).length;
  const take = (p, k) => (byPower[p] || []).slice(0, k);
  const allPowers = Object.keys(byPower).map(Number).sort((a, b) => a - b);
  const out = [];

  // 同点：单、对、三、4~8 张炸弹
  for (const p of allPowers) {
    for (let size = 1; size <= Math.min(cnt(p), 8); size++) out.push(take(p, size));
  }
  // 天王炸
  if (cnt(SMALL_JOKER) === 2 && cnt(BIG_JOKER) === 2) out.push([...take(SMALL_JOKER, 2), ...take(BIG_JOKER, 2)]);
  // 顺子、连对、连三张：枚举所有长度与位置
  const runs = (req, minLen) => {
    for (let len = minLen; len <= 12; len++) {
      for (let top = 3 + len - 1; top <= 14; top++) {
        let ok = true;
        for (let p = top - len + 1; p <= top; p++) if (cnt(p) < req) { ok = false; break; }
        if (!ok) continue;
        const main = [];
        for (let p = top - len + 1; p <= top; p++) main.push(...take(p, req));
        out.push(main);
      }
    }
  };
  runs(1, 5);
  runs(2, 3);
  runs(3, 2);
  // 同花顺：每种花色单独找连牌
  for (const suit of ['S', 'H', 'C', 'D']) {
    const bySuit = {};
    for (const c of hand) if (c.suit === suit && c.rank !== 2) (bySuit[c.rank] ||= c);
    for (let len = 5; len <= 12; len++) {
      for (let top = 3 + len - 1; top <= 14; top++) {
        const run = [];
        for (let r = top - len + 1; r <= top; r++) if (bySuit[r]) run.push(bySuit[r]);
        if (run.length === len) out.push(run);
      }
    }
  }

  const seen = new Set();
  const res = [];
  for (const cards of out) {
    const play = dkChoose(cards, last);
    if (!play) continue;
    const sig = `${play.type}|${play.key}|${play.size}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    res.push({ cards, play, cost: splitCost(hand, cards, { rankOf: (c) => dkPower(c.rank), jokerBomb: 4 }) });
  }
  const order = Object.values(K);
  res.sort((a, b) => {
    const ba = bombOrder(a.play);
    const bb = bombOrder(b.play);
    if ((ba < 0) !== (bb < 0)) return ba < 0 ? -1 : 1;
    if (ba >= 0) return ba - bb;
    const c = compareCost(a.cost, b.cost);
    if (c) return c;
    if (!last) {
      const t = order.indexOf(a.play.type) - order.indexOf(b.play.type);
      if (t) return t;
    }
    return a.play.key - b.play.key || a.play.size - b.play.size;
  });
  return res;
}

/**
 * 一局结算：根据名次和两队抓分决定胜负与倍数。
 *
 *   - 双扣：头游、二游同队 → 该队赢 3 倍；
 *   - 头游 + 三游同队 → 该队赢 2 倍；
 *   - 头游 + 末游同队 → 比两队抓分（末游手里剩下的分算给对方），多的一方赢 1 倍；一样多为平局。
 *
 * @param {number[]} finishOrder 名次（座位号，头游在前；双扣时后两位按剩余张数补齐）
 * @param {number[]} teamPoints 两队抓到的分 [队0, 队1]（已含末游剩余分的归属）
 * @returns {{team:number|null, multiple:number, kind:'double'|'first_third'|'points'|'draw'}}
 *          team 为获胜队（平局为 null）
 */
export function settleDoukou(finishOrder, teamPoints) {
  const t = (seat) => seat % 2;
  const [a, b, c] = finishOrder;
  if (t(a) === t(b)) return { team: t(a), multiple: 3, kind: 'double' };
  if (t(a) === t(c)) return { team: t(a), multiple: 2, kind: 'first_third' };
  if (teamPoints[0] === teamPoints[1]) return { team: null, multiple: 0, kind: 'draw' };
  return { team: teamPoints[0] > teamPoints[1] ? 0 : 1, multiple: 1, kind: 'points' };
}

/** 牌的简短文字，如 ♥10、大王（系统消息用） */
export const dkLabel = (c) => (c.suit === 'J' ? RANK_LABEL[c.rank] : SUIT_SYMBOL[c.suit] + RANK_LABEL[c.rank]);
