/**
 * @file 掼蛋规则（前后端共享）
 *
 * 基本设定：
 *   - 两副牌共 108 张（含 4 张王），4 人每人 27 张；座位 0、2 一队，1、3 一队。
 *   - 当前级牌为 level（2..14）。红桃级牌是“逢人配”（百搭），可以当作除大小王以外的任意牌。
 *
 * 两套“大小”：
 *   1. 牌力 power（用于单张、对子、三张、三带二、炸弹之间的比较）：
 *        2 < 3 < ... < K < A < 级牌 < 小王 < 大王
 *      实现上把级牌的点数映射成 15，小王 16，大王 17。
 *   2. 自然顺序（用于顺子、三连对、钢板、同花顺这类“连续”牌型）：
 *        A 既可当 1（A2345）也可当 14（10JQKA），级牌在自然位置上，不提升。
 *
 * 本模块只做“纯计算”，不持有状态：
 *   - analyze()              ：一组牌可以被解释成哪些牌型
 *   - beats()                ：某牌型能否压过另一牌型
 *   - chooseInterpretation() ：玩家选中一组牌时，挑一个合适的解释
 *   - findPlays()            ：从手牌中找出所有能出的组合（“提示”和托管用）
 *   - tributeCard()/canReturn()/upgradeFor()：进贡、还贡、升级相关
 */

import { SMALL_JOKER, BIG_JOKER, RANK_LABEL } from './cards.js';
import { splitCost, compareCost } from './hint-cost.js';

/** 牌型常量 */
export const T = {
  SINGLE: 'single', // 单张
  PAIR: 'pair', // 对子
  TRIPLE: 'triple', // 三张（三不带）
  FULLHOUSE: 'fullhouse', // 三带二（三张 + 一对）
  STRAIGHT: 'straight', // 顺子（固定 5 张）
  WOODEN: 'wooden', // 三连对（木板），如 334455
  STEEL: 'steel', // 钢板（两个连续三张），如 777888
  BOMB: 'bomb', // 4~10 张同点炸弹
  STRAIGHT_FLUSH: 'straight_flush', // 同花顺（5 张）
  JOKER_BOMB: 'joker_bomb', // 天王炸（四张王）
};

/** 牌型中文名，用于界面显示 */
export const TYPE_NAME = {
  single: '单张', pair: '对子', triple: '三张', fullhouse: '三带二', straight: '顺子',
  wooden: '三连对', steel: '钢板', bomb: '炸弹', straight_flush: '同花顺', joker_bomb: '天王炸',
};

/**
 * 是否为逢人配（红桃级牌）。
 * @param {{suit:string,rank:number}} c 牌
 * @param {number} level 当前级牌点数
 */
export const isWild = (c, level) => c.suit === 'H' && c.rank === level;

/**
 * 点数 → 牌力。级牌提升到 15（大于 A 的 14），其余点数不变（王本来就是 16/17）。
 * @param {number} rank 点数
 * @param {number} level 当前级牌点数
 */
export const power = (rank, level) => (rank === level ? 15 : rank);

/** 是否为炸弹类牌型（炸弹、同花顺、天王炸都可以压任何非炸弹牌型） */
export const isBombType = (t) => t === T.BOMB || t === T.STRAIGHT_FLUSH || t === T.JOKER_BOMB;

/** 级牌的显示文字，例如 14 → 'A' */
export function levelLabel(level) {
  return RANK_LABEL[level];
}

/**
 * 手牌显示排序：牌力从大到小；同点时逢人配排在最前，其余按“王红黑梅方”。
 *
 * @param {object[]} cards 手牌
 * @param {number} level 当前级牌
 * @returns {object[]} 排好序的新数组
 */
export function sortHand(cards, level) {
  const suitOrder = { J: 0, H: 1, S: 2, C: 3, D: 4 };
  return cards.slice().sort((a, b) => {
    // 逢人配加 0.5，使它排在同点的普通级牌前面
    const pa = power(a.rank, level) + (isWild(a, level) ? 0.5 : 0);
    const pb = power(b.rank, level) + (isWild(b, level) ? 0.5 : 0);
    return pb - pa || suitOrder[a.suit] - suitOrder[b.suit] || a.id - b.id;
  });
}

/**
 * 把一组牌拆成：逢人配、自然牌（非百搭），以及自然牌按点数的计数。
 * @returns {{wilds:object[], naturals:object[], counts:Object<number,number>}}
 */
function split(cards, level) {
  const wilds = [];
  const naturals = [];
  for (const c of cards) (isWild(c, level) ? wilds : naturals).push(c);
  const counts = {};
  for (const c of naturals) counts[c.rank] = (counts[c.rank] || 0) + 1;
  return { wilds, naturals, counts };
}

/**
 * 连续牌型中“位置”对应的点数。位置取 1..14，其中位置 1 和位置 14 都是 A，
 * 这样 A2345 对应位置 1~5，10JQKA 对应位置 10~14。
 */
const posRank = (p) => (p === 1 ? 14 : p);

/**
 * 连续结构检测：判断自然牌 + wildCount 张百搭，能否恰好组成
 * “k 个连续点数，每个点数 req 张”的结构。
 *   - 顺子：k=5, req=1
 *   - 三连对：k=3, req=2
 *   - 钢板：k=2, req=3
 *
 * 做法：枚举每个起始位置 s（窗口为 s..s+k-1），检查：
 *   1. 窗口内每个点数的自然牌不超过 req 张；
 *   2. 所有自然牌都落在窗口内（covered === naturals.length）；
 *   3. 缺的张数恰好等于百搭数（needed === wildCount），百搭全部用于补缺。
 *
 * @param {object[]} naturals 非百搭的牌
 * @param {number} wildCount 百搭张数
 * @param {number} k 连续的点数个数
 * @param {number} req 每个点数需要的张数
 * @returns {number} 可行窗口中最高的结束位置（作为比较大小的 key）；不可行返回 0
 */
function consecutiveTop(naturals, wildCount, k, req) {
  if (naturals.some((c) => c.rank >= SMALL_JOKER)) return 0; // 王不能参与连续牌型
  const counts = {};
  for (const c of naturals) counts[c.rank] = (counts[c.rank] || 0) + 1;
  let best = 0;
  for (let s = 1; s + k - 1 <= 14; s++) {
    let needed = 0; // 需要百搭补的张数
    let covered = 0; // 窗口内用掉的自然牌张数
    let ok = true;
    for (let p = s; p < s + k; p++) {
      const cnt = counts[posRank(p)] || 0;
      if (cnt > req) { ok = false; break; } // 某点数太多，放不下
      needed += req - cnt;
      covered += cnt;
    }
    // 取最高的可行窗口：同一组牌（有百搭时）可能有多种连法，玩家显然希望取最大的
    if (ok && covered === naturals.length && needed === wildCount) best = s + k - 1;
  }
  return best;
}

/**
 * 分析一组牌所有可能的牌型解释。
 *
 * 因为有逢人配，同一组牌可能有多种解释（例如 5 张同花连牌既是顺子也是同花顺）。
 * 每个解释对象：
 *   { type: 牌型, key: 同牌型比较用的值, size: 张数, tier?: 炸弹等级 }
 * 炸弹等级 tier：4 炸=4，5 炸=5，同花顺=5.5，6 炸=6 … 10 炸=10，天王炸=100。
 * 所以大小顺序为：4炸 < 5炸 < 同花顺 < 6炸 < … < 10炸 < 天王炸。
 *
 * @param {object[]} cards 一组牌
 * @param {number} level 当前级牌
 * @returns {Array<{type:string,key:number,size:number,tier?:number}>} 不合法时返回空数组
 */
export function analyze(cards, level) {
  const n = cards.length;
  const res = [];
  if (n === 0) return res;
  const { wilds, naturals, counts } = split(cards, level);
  const w = wilds.length; // 百搭数量（最多 2 张）
  const jokers = naturals.filter((c) => c.rank >= SMALL_JOKER); // 大小王
  const normal = naturals.filter((c) => c.rank < SMALL_JOKER); // 普通牌（非王非百搭）
  const ranks = Object.keys(counts).map(Number); // 出现过的点数（含王）
  const normalRanks = ranks.filter((r) => r < SMALL_JOKER); // 出现过的普通点数

  // ---- 同点结构：单张 / 对子 / 三张 / 炸弹 ----
  // sameRank() 返回这组牌“全部是同一点数”时的点数，否则返回 null
  const sameRank = () => {
    if (jokers.length) {
      // 王只能与同种王组成对子（两张小王或两张大王），且不能与百搭搭配
      if (w === 0 && ranks.length === 1 && n <= 2) return ranks[0];
      return null;
    }
    if (normalRanks.length === 0) return level; // 全是百搭（单张或一对逢人配）就是级牌本身
    if (normalRanks.length === 1) return normalRanks[0]; // 普通牌只有一种点数，百搭补成同点
    return null;
  };
  const r = sameRank();
  if (r !== null) {
    const key = r >= SMALL_JOKER ? r : power(r, level);
    if (n === 1) res.push({ type: T.SINGLE, key, size: 1 });
    else if (n === 2) res.push({ type: T.PAIR, key, size: 2 });
    else if (n === 3) res.push({ type: T.TRIPLE, key, size: 3 });
    else if (n >= 4) res.push({ type: T.BOMB, key, size: n, tier: n }); // 张数越多炸弹越大
  }

  // ---- 天王炸：四张王 ----
  if (n === 4 && jokers.length === 4) res.push({ type: T.JOKER_BOMB, key: 100, size: 4, tier: 100 });

  // ---- 5 张：三带二、顺子、同花顺 ----
  if (n === 5) {
    // 三带二：枚举三张的点数 t 与对子的点数 p，检查能否恰好用百搭补齐
    let best = 0;
    // 对子可以是一对同种王（如两张大王），此时三张部分由普通牌 + 百搭组成
    const pairIsJoker = jokers.length === 2 && jokers[0].rank === jokers[1].rank;
    if (jokers.length === 0 || pairIsJoker) {
      const pairOptions = pairIsJoker ? [jokers[0].rank] : [];
      if (!pairIsJoker) for (let p = 2; p <= 14; p++) pairOptions.push(p);
      for (let t = 2; t <= 14; t++) {
        for (const p of pairOptions) {
          if (p === t) continue;
          const ct = counts[t] || 0; // 三张部分已有的自然牌
          const cp = pairIsJoker ? 2 : counts[p] || 0; // 对子部分已有的自然牌
          if (ct > 3 || cp > 2) continue;
          const others = normal.length - ct - (pairIsJoker ? 0 : cp); // 不属于 t、p 的多余普通牌
          if (others !== 0) continue;
          if ((3 - ct) + (2 - cp) !== w) continue; // 缺口必须恰好由百搭补满
          best = Math.max(best, power(t, level)); // 三带二只比三张的牌力
        }
      }
    }
    if (best) res.push({ type: T.FULLHOUSE, key: best, size: 5 });

    // 顺子
    const top = consecutiveTop(naturals, w, 5, 1);
    if (top) res.push({ type: T.STRAIGHT, key: top, size: 5 });
    // 同花顺：能成顺子，且所有普通牌同花（百搭可以当任意花色）
    const suits = new Set(normal.map((c) => c.suit));
    if (top && jokers.length === 0 && suits.size <= 1) {
      res.push({ type: T.STRAIGHT_FLUSH, key: top, size: 5, tier: 5.5 });
    }
  }

  // ---- 6 张：三连对、钢板 ----
  if (n === 6) {
    const wtop = consecutiveTop(naturals, w, 3, 2);
    if (wtop) res.push({ type: T.WOODEN, key: wtop, size: 6 });
    const stop = consecutiveTop(naturals, w, 2, 3);
    if (stop) res.push({ type: T.STEEL, key: stop, size: 6 });
  }
  return res;
}

/**
 * play 能否压过 last。
 *
 * 规则：
 *   - last 为空（本轮首出）→ 任何合法牌型都可以出；
 *   - 炸弹类可以压任何非炸弹；非炸弹压不了炸弹；
 *   - 炸弹之间先比 tier（张数/类型），再比 key（点数）；
 *   - 非炸弹必须同牌型、同张数，且 key 更大。
 *
 * @param {{type:string,key:number,size:number,tier?:number}} play 要出的牌型
 * @param {{type:string,key:number,size:number,tier?:number}|null} last 上家的牌型
 * @returns {boolean}
 */
export function beats(play, last) {
  if (!last) return true;
  const pb = isBombType(play.type);
  const lb = isBombType(last.type);
  if (pb && !lb) return true;
  if (!pb && lb) return false;
  if (pb && lb) {
    if (play.tier !== last.tier) return play.tier > last.tier;
    return play.key > last.key;
  }
  return play.type === last.type && play.size === last.size && play.key > last.key;
}

/**
 * 炸弹的排序值：非炸弹返回 -1（排最前），炸弹按 tier 再按 key 排序。
 * 用于“优先非炸弹，其次最小炸弹”的排序。
 */
function bombOrder(p) {
  return isBombType(p.type) ? p.tier * 100 + p.key : -1;
}

/**
 * 为玩家选中的一组牌选择一个合法解释（服务端出牌判定、前端“出牌”按钮都用它）。
 *
 * - 跟牌时：只保留能压过上家的解释，优先非炸弹（不浪费炸弹），其次选最小的炸弹；
 * - 首出时：选最强的解释（例如同花连牌优先当同花顺）。
 *
 * @param {object[]} cards 选中的牌
 * @param {number} level 当前级牌
 * @param {object|null} last 上家牌型（首出为 null）
 * @returns {object|null} 选中的解释；不合法或压不过时返回 null
 */
export function chooseInterpretation(cards, level, last) {
  const all = analyze(cards, level);
  if (!all.length) return null;
  if (last) {
    const ok = all.filter((p) => beats(p, last));
    if (!ok.length) return null;
    ok.sort((a, b) => bombOrder(a) - bombOrder(b) || a.key - b.key);
    return ok[0];
  }
  all.sort((a, b) => bombOrder(b) - bombOrder(a) || b.key - a.key);
  return all[0];
}

/**
 * 牌型的描述文字，例如“顺子”“5张炸弹”。
 * @param {object} p analyze() 返回的解释对象
 */
export function describePlay(p, level) {
  if (!p) return '';
  const name = TYPE_NAME[p.type];
  if (p.type === T.BOMB) return `${p.size}张${name}`;
  return name;
}

// ======================================================================
// 提示（从手牌中找出能出的牌）
// ======================================================================

/**
 * 手牌分组：百搭单独放，其余按点数分组。
 * @returns {{wilds:object[], byRank:Object<number,object[]>}}
 */
function groupHand(hand, level) {
  const { wilds, naturals } = split(hand, level);
  const byRank = {};
  for (const c of naturals) (byRank[c.rank] ||= []).push(c);
  return { wilds, byRank };
}

/**
 * 生成候选出牌组合（卡牌数组）。
 *
 * 不追求穷举所有组合（那样组合数会爆炸），而是对每种牌型、每个点数/起点构造一个
 * “尽量用自然牌、少用百搭”的代表组合。合法性和能否压过上家由 findPlays 再统一判定。
 *
 * @returns {object[][]} 候选组合列表（可能有重复或不合法的，交给调用方过滤）
 */
function candidates(hand, level) {
  const { wilds, byRank } = groupHand(hand, level);
  const W = wilds.length;
  const out = [];
  const take = (r, k) => (byRank[r] || []).slice(0, k); // 取某点数的前 k 张
  const cnt = (r) => (byRank[r] || []).length; // 某点数的张数
  const normalRanks = []; // 手里有的普通点数（从小到大）
  for (let r = 2; r <= 14; r++) if (cnt(r)) normalRanks.push(r);

  // ---- 同点组合：单张、对子、三张、各种张数的炸弹 ----
  for (const r of [...normalRanks, SMALL_JOKER, BIG_JOKER]) {
    const c = cnt(r);
    if (!c) continue;
    const isJ = r >= SMALL_JOKER;
    // 普通点数最多可以用上全部自然牌 + 全部百搭；王最多组成对子
    for (let size = 1; size <= (isJ ? Math.min(c, 2) : c + W); size++) {
      if (size === 3 && isJ) continue;
      const nat = Math.min(c, size); // 先用自然牌
      out.push([...take(r, nat), ...wilds.slice(0, size - nat)]); // 不够再用百搭
    }
  }
  if (W) out.push([wilds[0]]); // 单出一张逢人配
  if (W === 2) out.push(wilds.slice(0, 2)); // 一对逢人配

  // ---- 三带二：每个点数作三张，配一个最小的对子 ----
  for (const t of normalRanks) {
    const ct = Math.min(cnt(t), 3);
    const wt = 3 - ct; // 三张部分要用的百搭数
    if (wt > W) continue;
    const pairs = [];
    for (const p of [...normalRanks, SMALL_JOKER, BIG_JOKER]) {
      if (p === t || !cnt(p)) continue;
      const cp = Math.min(cnt(p), 2);
      const wp = 2 - cp; // 对子部分要用的百搭数
      if (p >= SMALL_JOKER && cp < 2) continue; // 王不能用百搭配对
      if (wt + wp > W) continue;
      pairs.push([...take(p, cp), ...wilds.slice(wt, wt + wp)]);
      break; // 取最小的对子即可
    }
    if (pairs.length) out.push([...take(t, ct), ...wilds.slice(0, wt), ...pairs[0]]);
  }

  // ---- 连续结构：对每个起始位置构造一组 ----
  // suit 不为空时只用该花色的牌（用于同花顺）
  const consecutive = (k, req, suit) => {
    for (let s = 1; s + k - 1 <= 14; s++) {
      let used = 0; // 已用百搭数
      const pick = [];
      let ok = true;
      for (let p = s; p < s + k; p++) {
        let pool = byRank[posRank(p)] || [];
        if (suit) pool = pool.filter((c) => c.suit === suit);
        const nat = Math.min(pool.length, req);
        pick.push(...pool.slice(0, nat));
        used += req - nat;
        if (used > W) { ok = false; break; } // 百搭不够补
      }
      if (ok) out.push([...pick, ...wilds.slice(0, used)]);
    }
  };
  consecutive(5, 1); // 顺子
  consecutive(3, 2); // 三连对
  consecutive(2, 3); // 钢板
  for (const s of ['S', 'H', 'C', 'D']) consecutive(5, 1, s); // 各花色同花顺

  // ---- 天王炸 ----
  if (cnt(SMALL_JOKER) === 2 && cnt(BIG_JOKER) === 2) {
    out.push([...take(SMALL_JOKER, 2), ...take(BIG_JOKER, 2)]);
  }
  return out;
}

/**
 * 找出所有能出的牌（用于“提示”按钮和超时托管）。
 *
 * 排序规则：非炸弹在前、炸弹在后（炸弹按从小到大）；
 * 首出时同类牌型按“单张→对子→三张→…”的顺序，再按点数从小到大；
 * 跟牌时按点数从小到大，这样第一个结果就是“刚好能压过”的最小牌。
 * 非炸弹先比拆牌代价（不拆炸弹、不拆对子三张、少用逢人配的在前，见 hint-cost.js）。
 *
 * @param {object[]} hand 手牌
 * @param {number} level 当前级牌
 * @param {object|null} last 上家牌型（首出为 null）
 * @returns {Array<{cards:object[], play:object}>} 可出组合及其牌型，按从小到大排序
 */
export function findPlays(hand, level, last) {
  const seen = new Set(); // 用“牌型|大小|张数”去重，同样效果的组合只保留一个
  const res = [];
  for (const cards of candidates(hand, level)) {
    const all = analyze(cards, level).filter((p) => beats(p, last));
    for (const play of all) {
      const sig = `${play.type}|${play.key}|${play.size}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      res.push({ cards, play, cost: splitCost(hand, cards, { rankOf: (c) => c.rank, isWild: (c) => isWild(c, level), jokerBomb: 4 }) });
    }
  }
  const typeOrder = Object.values(T); // 牌型在常量表中的先后顺序
  res.sort((a, b) => {
    const ba = bombOrder(a.play);
    const bb = bombOrder(b.play);
    if (ba !== bb) return ba - bb;
    if (ba < 0) { const c = compareCost(a.cost, b.cost); if (c) return c; }
    if (!last) {
      const t = typeOrder.indexOf(a.play.type) - typeOrder.indexOf(b.play.type);
      if (t) return t;
    }
    return a.play.key - b.play.key;
  });
  return res;
}

// ======================================================================
// 进贡 / 还贡 / 升级
// ======================================================================

/**
 * 进贡牌：手中除红桃级牌（逢人配）外牌力最大的一张。
 * @param {object[]} hand 进贡者手牌
 * @param {number} level 当前级牌
 * @returns {object} 要进贡的那张牌
 */
export function tributeCard(hand, level) {
  const pool = hand.filter((c) => !isWild(c, level));
  pool.sort((a, b) => power(b.rank, level) - power(a.rank, level) || a.id - b.id);
  return pool[0];
}

/**
 * 某张牌能否用于还贡：点数 10 及以下，且不是级牌（王的点数 ≥16 天然不满足）。
 * @param {object} card
 * @param {number} level
 */
export function canReturn(card, level) {
  return card.rank <= 10 && card.rank !== level;
}

/**
 * 根据名次计算本局获胜方与升级数。
 *
 * 头游所在的队获胜，升级数取决于头游的对家名次：
 *   - 对家二游（双上）：升 3 级
 *   - 对家三游：升 2 级
 *   - 对家末游：升 1 级
 *
 * @param {number[]} finishOrder 座位号数组，按出完牌的先后排列（头游在前）
 * @returns {{team:number, steps:number, partnerPos:number}}
 *          team：获胜队（0 或 1）；steps：升级数；partnerPos：对家名次下标（1=二游 2=三游 3=末游）
 */
export function upgradeFor(finishOrder) {
  const first = finishOrder[0];
  const partner = (first + 2) % 4; // 对家座位
  const pos = finishOrder.indexOf(partner);
  const steps = pos === 1 ? 3 : pos === 2 ? 2 : 1;
  return { team: first % 2, steps, partnerPos: pos };
}

// ======================================================================
// 一键理牌：把手牌拆成若干牌型组合，方便玩家看清自己的牌
// ======================================================================

/** 理牌后各组在手牌中从左到右的显示顺序（越靠前越“大”） */
const ARRANGE_ORDER = ['joker_bomb', 'bomb', 'straight_flush', 'wild', 'steel', 'wooden', 'straight', 'triple', 'pair', 'single'];

/** 理牌分组的标签文字 */
export const ARRANGE_LABEL = {
  joker_bomb: '天王炸', bomb: '炸弹', straight_flush: '同花顺', wild: '逢人配',
  steel: '钢板', wooden: '三连对', straight: '顺子', triple: '三张', pair: '对子', single: '单张',
};

/** 生成数组的全排列（理牌时尝试不同的拆牌顺序） */
function permutations(arr) {
  if (arr.length <= 1) return [arr];
  return arr.flatMap((x, i) => permutations([...arr.slice(0, i), ...arr.slice(i + 1)]).map((p) => [x, ...p]));
}

/**
 * 按给定顺序拆牌（不含逢人配）。
 *
 * 固定先拆：天王炸 → 炸弹（同点 4 张及以上，炸弹不拆）；
 * 然后按 order 依次尝试：同花顺 sf、顺子 st、三连对 wd、钢板 sl；
 * 剩下的按点数归为三张、对子、单张。
 *
 * @param {object[]} cards 非逢人配的牌
 * @param {string[]} order 连续牌型的拆牌顺序
 * @param {boolean} loose 宽松模式：顺子/三连对允许多拆一些对子，换取更少的单张
 * @returns {Array<{type:string, cards:object[]}>}
 */
function partitionHand(cards, order, loose) {
  const byRank = {}; // 点数 → 剩余的牌
  for (const c of cards) (byRank[c.rank] ||= []).push(c);
  const cnt = (r) => (byRank[r] || []).length;
  /** 从某点数取出 n 张（可指定花色） */
  const take = (r, n, suit) => {
    const pool = byRank[r] || [];
    const picked = [];
    for (let i = pool.length - 1; i >= 0 && picked.length < n; i--) {
      if (!suit || pool[i].suit === suit) picked.push(...pool.splice(i, 1));
    }
    return picked;
  };
  const groups = [];

  // 天王炸
  if (cnt(SMALL_JOKER) === 2 && cnt(BIG_JOKER) === 2) {
    groups.push({ type: 'joker_bomb', cards: [...take(BIG_JOKER, 2), ...take(SMALL_JOKER, 2)] });
  }
  // 炸弹：同点 4 张及以上整组保留
  for (let r = 2; r <= 14; r++) if (cnt(r) >= 4) groups.push({ type: 'bomb', cards: take(r, cnt(r)) });

  /**
   * 连续牌型：k 个连续点数、每个 req 张。
   * accept(窗口内各点数的剩余张数) 决定这一组值不值得拆；每次挑“最划算”的窗口，直到拆不出来。
   */
  const extractRuns = (type, k, req, accept, suit) => {
    for (;;) {
      let best = null;
      for (let s = 1; s + k - 1 <= 14; s++) {
        const counts = [];
        let ok = true;
        for (let p = s; p < s + k; p++) {
          const r = posRank(p);
          const n = suit ? (byRank[r] || []).filter((c) => c.suit === suit).length : cnt(r);
          if (n < req) { ok = false; break; }
          counts.push(cnt(r));
        }
        if (!ok || !accept(counts)) continue;
        // 越能“吃掉”零散的牌（剩余张数正好等于 req）越好；同样好时取点数小的
        const waste = counts.filter((n) => n !== req).length;
        if (!best || waste < best.waste) best = { s, waste };
      }
      if (!best) return;
      const picked = [];
      for (let p = best.s + k - 1; p >= best.s; p--) picked.push(...take(posRank(p), req, suit));
      groups.push({ type, cards: picked });
    }
  };

  for (const step of order) {
    if (step === 'sf') {
      for (const suit of ['S', 'H', 'C', 'D']) extractRuns('straight_flush', 5, 1, () => true, suit);
    } else if (step === 'st') {
      // 顺子：至少吃掉 3 张（宽松 2 张）单牌才拆，避免为了顺子拆散一堆对子
      extractRuns('straight', 5, 1, (cs) => cs.filter((n) => n === 1).length >= (loose ? 2 : 3));
    } else if (step === 'wd') {
      // 三连对：三个点数都正好是对子才拆（宽松：两个是对子即可，会拆开一个三张）
      extractRuns('wooden', 3, 2, (cs) => cs.filter((n) => n === 2).length >= (loose ? 2 : 3));
    } else if (step === 'sl') {
      extractRuns('steel', 2, 3, () => true);
    }
  }

  // 剩余：三张、对子、单张（王只能组成同种王的对子）
  for (const r of [...Array.from({ length: 13 }, (_, i) => i + 2), SMALL_JOKER, BIG_JOKER]) {
    const n = cnt(r);
    if (n === 3) groups.push({ type: 'triple', cards: take(r, 3) });
    else if (n === 2) groups.push({ type: 'pair', cards: take(r, 2) });
    else if (n === 1) groups.push({ type: 'single', cards: take(r, 1) });
  }
  return groups;
}

/**
 * 给一种拆法打分，越小越好。
 * 主要看“出完大约需要几手”：每组算一手，但三张可以带一个对子（三带二）一起出；
 * 炸弹类加分（越多越好），单张略扣分（单张最难出）。
 */
function arrangeScore(groups) {
  let bombs = 0, triples = 0, pairs = 0, singles = 0, others = 0;
  for (const g of groups) {
    if (g.type === 'bomb' || g.type === 'straight_flush' || g.type === 'joker_bomb') bombs++;
    else if (g.type === 'triple') triples++;
    else if (g.type === 'pair') pairs++;
    else if (g.type === 'single') singles++;
    else others++;
  }
  const turns = others + triples + pairs + singles - Math.min(triples, pairs);
  return turns + singles * 0.4 - bombs * 1.2;
}

/**
 * 一键理牌：把手牌拆成若干牌型组合。
 *
 * 尝试 24 种拆牌顺序 × 严格/宽松两种模式，选分数最好的拆法。
 * 逢人配单独成一组放在炸弹后面，由玩家自己决定怎么配。
 *
 * @param {object[]} hand 手牌
 * @param {number} level 当前级牌
 * @returns {Array<{type:string, label:string, cards:object[]}>} 从左到右显示的分组；
 *          单张合并为一组（type 为 'single'），其余每组都是一手合法的牌
 */
export function arrangeHand(hand, level) {
  const wilds = hand.filter((c) => isWild(c, level));
  const naturals = hand.filter((c) => !isWild(c, level));
  let best = null;
  for (const order of permutations(['sf', 'st', 'wd', 'sl'])) {
    for (const loose of [false, true]) {
      const groups = partitionHand(naturals, order, loose);
      const score = arrangeScore(groups);
      if (!best || score < best.score) best = { groups, score };
    }
  }
  const groups = best.groups;
  if (wilds.length) groups.push({ type: 'wild', cards: wilds });

  // 组内排序：连续牌型保持从大到小的连续顺序（拆的时候已是），其余按牌力从大到小
  const keyOf = (g) => {
    if (g.type === 'straight' || g.type === 'wooden' || g.type === 'steel' || g.type === 'straight_flush') {
      return g.cards[0].rank === 14 && g.cards[g.cards.length - 1].rank === 2 ? 5 : g.cards[0].rank; // A2345 算 5 高
    }
    return power(g.cards[0].rank, level);
  };
  for (const g of groups) {
    if (!['straight', 'wooden', 'steel', 'straight_flush'].includes(g.type)) g.cards = sortHand(g.cards, level);
  }
  // 单张合并成一组显示
  const singles = groups.filter((g) => g.type === 'single').flatMap((g) => g.cards);
  const merged = groups.filter((g) => g.type !== 'single');
  if (singles.length) merged.push({ type: 'single', cards: sortHand(singles, level) });

  merged.sort((a, b) => {
    const t = ARRANGE_ORDER.indexOf(a.type) - ARRANGE_ORDER.indexOf(b.type);
    if (t) return t;
    if (a.type === 'bomb' && a.cards.length !== b.cards.length) return b.cards.length - a.cards.length; // 张数多的炸弹更大
    return keyOf(b) - keyOf(a);
  });
  return merged.map((g) => ({ ...g, label: ARRANGE_LABEL[g.type] }));
}
