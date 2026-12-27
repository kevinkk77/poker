/**
 * @file 升级（双升 / 拖拉机）规则（前后端共享）
 *
 * 4 人两队（座位 0、2 一队，1、3 一队），两副牌 108 张，每人 25 张，底牌 8 张。
 *
 * 主牌与牌序（ctx = { level, trump }；trump 为主花色 'S'|'H'|'C'|'D'，null 表示无主）：
 *   主牌从大到小：大王 > 小王 > 主级牌（主花色的级牌）> 副级牌（其他花色的级牌，彼此一样大）> 主花色 A K Q …
 *   无主时：大王 > 小王 > 级牌（四种花色一样大）。
 *   副牌（非主牌）按花色分开，A 最大，级牌点数不在副牌里（已经算作主牌）。
 *
 * 牌值 value：同一“门”（主牌算一门，每种副牌花色各算一门）里比较大小的数字，相邻的值可以连成拖拉机：
 *   去掉级牌后的 12 个点数依次为 0..11；副级牌 12，主级牌 13，小王 14，大王 15（无主时级牌 12，小王 13，大王 14）。
 *   所以打 5 时 6-6-4-4 是拖拉机；主 A 对 + 副级牌对 + 主级牌对 + 小王对 + 大王对也能连成拖拉机。
 *
 * 牌型（同一门内）：单张、对子（两张完全相同的牌）、拖拉机（两对及以上值相连的对子）；
 * 首家也可以“甩牌”：一次出同一门的多手牌，每一手都必须是其他三家在这门里管不住的，否则甩牌失败，
 * 改为只出其中最小的那一手。
 *
 * 跟牌：有这门的牌必须跟这门、张数相同；这门有对子要尽量跟对子，首家出拖拉机而自己这门有同样长的拖拉机必须跟拖拉机。
 * 这门的牌不够时，全部跟出，其余随便垫。这门没牌时可以用主牌“毙”（杀），牌型一致才能管上。
 *
 * 计分：5 是 5 分，10 和 K 是 10 分，一共 200 分。闲家（非庄家一方）拿到的分决定升级：
 *   0 分庄家升 3 级，5~35 分升 2 级，40~75 分升 1 级；80 分起闲家上台，120 起每多 40 分闲家多升 1 级。
 *   闲家赢最后一轮时，底牌里的分加倍算给闲家：单张 ×2、对子 ×4、拖拉机 ×2^(对数+1)。
 */
import { SUITS, SMALL_JOKER, BIG_JOKER, RANK_LABEL, SUIT_SYMBOL, cardLabel } from './cards.js';

/** 每人手牌张数 / 底牌张数 */
export const HAND_SIZE = 25;
export const KITTY_SIZE = 8;

/** 主花色的中文名（null = 无主） */
export const TRUMP_NAME = { S: '黑桃', H: '红桃', C: '梅花', D: '方块' };
export const trumpLabel = (trump) => (trump ? `${SUIT_SYMBOL[trump]}${TRUMP_NAME[trump]}` : '无主');

/** 级牌显示文字 */
export const levelLabel = (level) => RANK_LABEL[level];

/** 牌的分值：5 → 5，10、K → 10 */
export function points(card) {
  if (card.rank === 5) return 5;
  if (card.rank === 10 || card.rank === 13) return 10;
  return 0;
}
export const sumPoints = (cards) => cards.reduce((n, c) => n + points(c), 0);

/** 是否主牌 */
export function isTrump(card, ctx) {
  return card.suit === 'J' || card.rank === ctx.level || (ctx.trump != null && card.suit === ctx.trump);
}

/** 牌属于哪一门：'T' = 主牌，否则为花色 */
export const suitOf = (card, ctx) => (isTrump(card, ctx) ? 'T' : card.suit);

/** 去掉级牌后点数的序号（0..11） */
function rankIdx(rank, level) {
  return rank - 2 - (rank > level ? 1 : 0);
}

/** 牌在所在门里的大小（见文件头说明） */
export function cardValue(card, ctx) {
  const nt = ctx.trump == null;
  if (card.rank === BIG_JOKER) return nt ? 14 : 15;
  if (card.rank === SMALL_JOKER) return nt ? 13 : 14;
  if (card.rank === ctx.level) return !nt && card.suit === ctx.trump ? 13 : 12;
  return rankIdx(card.rank, ctx.level);
}

/** 两张牌是否完全相同（同花色同点数，能组成对子） */
const same = (a, b) => a.suit === b.suit && a.rank === b.rank;
const cardKey = (c) => `${c.suit}${c.rank}`;

/**
 * 手牌显示顺序：主牌在左（大王最左），然后按 ♠♥♣♦ 分门，每门从大到小。
 */
export function sortHand(cards, ctx) {
  const suitOrder = (c) => (isTrump(c, ctx) ? -1 : SUITS.indexOf(c.suit));
  return cards.slice().sort((a, b) => suitOrder(a) - suitOrder(b)
    || cardValue(b, ctx) - cardValue(a, ctx)
    || SUITS.indexOf(a.suit) - SUITS.indexOf(b.suit)
    || a.id - b.id);
}

/**
 * 找出一组牌里所有的对子（每张牌最多用一次）。
 * @returns {{value:number, cards:object[]}[]} 按 value 从大到小
 */
export function findPairs(cards, ctx) {
  const groups = new Map();
  for (const c of cards) {
    const k = cardKey(c);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  const pairs = [];
  for (const g of groups.values()) {
    for (let i = 0; i + 1 < g.length; i += 2) pairs.push({ value: cardValue(g[i], ctx), cards: [g[i], g[i + 1]] });
  }
  return pairs.sort((a, b) => b.value - a.value);
}

/**
 * 找出对子能连成的最长链（拖拉机候选）。同一个值可能有多对（比如两种花色的副级牌），每个值只取一对。
 * 只在同一门的牌里调用。
 * @returns {{top:number, len:number, pairs:object[]}[]} 每条链从大到小，按长度、顶端大小排序
 */
export function findRuns(cards, ctx) {
  const byValue = new Map();
  for (const p of findPairs(cards, ctx)) if (!byValue.has(p.value)) byValue.set(p.value, p);
  const values = [...byValue.keys()].sort((a, b) => b - a);
  const runs = [];
  let cur = [];
  for (const v of values) {
    if (cur.length && cur[cur.length - 1].value !== v + 1) { runs.push(cur); cur = []; }
    cur.push(byValue.get(v));
  }
  if (cur.length) runs.push(cur);
  return runs.map((pairs) => ({ top: pairs[0].value, len: pairs.length, pairs }))
    .sort((a, b) => b.len - a.len || b.top - a.top);
}

const without = (cards, used) => {
  const ids = new Set(used.map((c) => c.id));
  return cards.filter((c) => !ids.has(c.id));
};

/**
 * 把同一门的一组牌拆成若干“手”：先拆最长的拖拉机，再拆对子，最后是单张。
 * @returns {{type:'tractor'|'pair'|'single', len:number, value:number, cards:object[]}[]}
 *          按 拖拉机(长的在前) → 对子 → 单张 排序，同类按大小从大到小
 */
export function decompose(cards, ctx) {
  let rest = cards.slice();
  const comps = [];
  for (;;) {
    const run = findRuns(rest, ctx)[0];
    if (!run || run.len < 2) break;
    const used = run.pairs.flatMap((p) => p.cards);
    comps.push({ type: 'tractor', len: run.len, value: run.top, cards: used });
    rest = without(rest, used);
  }
  for (const p of findPairs(rest, ctx)) {
    comps.push({ type: 'pair', len: 1, value: p.value, cards: p.cards });
    rest = without(rest, p.cards);
  }
  for (const c of rest) comps.push({ type: 'single', len: 0, value: cardValue(c, ctx), cards: [c] });
  const rankType = { tractor: 0, pair: 1, single: 2 };
  return comps.sort((a, b) => rankType[a.type] - rankType[b.type] || b.len - a.len || b.value - a.value);
}

/** 一手牌的中文名 */
export function compName(comp) {
  if (comp.type === 'tractor') return comp.len === 2 ? '拖拉机' : `${comp.len} 连拖拉机`;
  return comp.type === 'pair' ? '对子' : '单张';
}

/**
 * 分析首家出的牌。
 * @returns {{suit:string, comps:object[], kind:'single'|'pair'|'tractor'|'throw', desc:string}|{error:string}}
 */
export function analyzeLead(cards, ctx) {
  if (!cards.length) return { error: '请选择要出的牌' };
  const suit = suitOf(cards[0], ctx);
  if (cards.some((c) => suitOf(c, ctx) !== suit)) return { error: '首家出牌必须是同一门（同一花色副牌或全是主牌）' };
  const comps = decompose(cards, ctx);
  const kind = comps.length === 1 ? comps[0].type : 'throw';
  const desc = (suit === 'T' ? '主' : SUIT_SYMBOL[suit]) + (kind === 'throw' ? '甩牌' : compName(comps[0]));
  return { suit, comps, kind, desc };
}

/** 一组牌（同一门）里，有没有比 comp 更大的同类型的一手 */
function canBeat(cards, comp, ctx) {
  if (comp.type === 'single') return cards.some((c) => cardValue(c, ctx) > comp.value);
  if (comp.type === 'pair') return findPairs(cards, ctx).some((p) => p.value > comp.value);
  return findRuns(cards, ctx).some((r) => r.len >= comp.len && r.top > comp.value);
}

/**
 * 甩牌检查：每一手都必须是其他三家在这一门里管不住的。
 * @param {object} lead analyzeLead 的结果
 * @param {object[][]} otherHands 其他三家的手牌
 * @returns {object|null} 失败时返回被管住的、最小的那一手（必须改出它）；成功返回 null
 */
export function checkThrow(lead, otherHands, ctx) {
  if (lead.kind !== 'throw') return null;
  const failed = lead.comps.filter((comp) => otherHands.some((h) => canBeat(h.filter((c) => suitOf(c, ctx) === lead.suit), comp, ctx)));
  if (!failed.length) return null;
  // 改出被管住的最小的一手：单张优先于对子、对子优先于拖拉机，同类出最小的
  const order = { single: 0, pair: 1, tractor: 2 };
  return failed.sort((a, b) => order[a.type] - order[b.type] || a.len - b.len || a.value - b.value)[0];
}

/** 一手牌包含的对子数（拖拉机按对数算） */
const pairCount = (comps) => comps.reduce((n, c) => n + (c.type === 'tractor' ? c.len : c.type === 'pair' ? 1 : 0), 0);
/** 一组牌里最多能拆出几对 */
const maxPairs = (cards, ctx) => findPairs(cards, ctx).length;

/**
 * 校验跟牌是否合法。
 * @param {object[]} hand 跟牌者出牌前的手牌
 * @param {object[]} play 要出的牌
 * @param {object} lead analyzeLead 的结果（首家的牌）
 * @returns {string|null} 不合法时返回原因
 */
export function validateFollow(hand, play, lead, ctx) {
  const n = lead.comps.reduce((k, c) => k + c.cards.length, 0);
  if (play.length !== n) return `要出 ${n} 张牌`;
  const ids = new Set(hand.map((c) => c.id));
  if (play.some((c) => !ids.has(c.id)) || new Set(play.map((c) => c.id)).size !== play.length) return '牌不在手里';
  const H = hand.filter((c) => suitOf(c, ctx) === lead.suit);
  const P = play.filter((c) => suitOf(c, ctx) === lead.suit);
  const suitName = lead.suit === 'T' ? '主牌' : `${SUIT_SYMBOL[lead.suit]}`;
  if (P.length < Math.min(H.length, n)) return `有${suitName}必须先跟${suitName}`;
  if (H.length <= n) return null; // 这门的牌全部跟出了
  // 拖拉机：首家最长的拖拉机，自己这门有同样长的就必须跟
  const leadTractor = lead.comps.find((c) => c.type === 'tractor');
  if (leadTractor && findRuns(H, ctx).some((r) => r.len >= leadTractor.len)
    && !findRuns(P, ctx).some((r) => r.len >= leadTractor.len)) return '有拖拉机必须跟拖拉机';
  // 对子：尽量跟对子
  const need = Math.min(pairCount(lead.comps), maxPairs(H, ctx));
  if (maxPairs(P, ctx) < need) return `有对子必须跟对子（需要 ${need} 对）`;
  return null;
}

/**
 * 按首家的牌型从一组牌里尽量凑出同样的结构，返回“主要的一手”（第一手）的大小。
 * 凑不出来返回 null（牌型不一致，管不上）。
 */
function matchShape(cards, lead, ctx) {
  let rest = cards.slice();
  let main = null;
  for (const comp of lead.comps) {
    let used;
    let value;
    if (comp.type === 'tractor') {
      const run = findRuns(rest, ctx).filter((r) => r.len >= comp.len).sort((a, b) => b.top - a.top)[0];
      if (!run) return null;
      used = run.pairs.slice(0, comp.len).flatMap((p) => p.cards);
      value = run.top;
    } else if (comp.type === 'pair') {
      const p = findPairs(rest, ctx)[0];
      if (!p) return null;
      used = p.cards;
      value = p.value;
    } else {
      if (!rest.length) return null;
      const c = rest.slice().sort((a, b) => cardValue(b, ctx) - cardValue(a, ctx))[0];
      used = [c];
      value = cardValue(c, ctx);
    }
    if (main == null) main = value;
    rest = without(rest, used);
  }
  return main;
}

/**
 * 判定一轮的赢家。
 * @param {{seat:number, cards:object[]}[]} plays 按出牌顺序，第一个是首家
 * @param {object} lead analyzeLead(plays[0].cards)
 * @returns {number} 赢家在 plays 里的下标
 */
export function trickWinner(plays, lead, ctx) {
  let best = 0;
  let bestTrump = lead.suit === 'T';
  let bestValue = matchShape(plays[0].cards, lead, ctx);
  for (let i = 1; i < plays.length; i++) {
    const cards = plays[i].cards;
    const suits = new Set(cards.map((c) => suitOf(c, ctx)));
    if (suits.size !== 1) continue; // 混着垫的牌管不上
    const s = [...suits][0];
    const v = matchShape(cards, lead, ctx);
    if (v == null) continue;
    if (s === lead.suit) {
      // 同门：没被毙过、且更大才算管上
      if (bestTrump === (lead.suit === 'T') && v > bestValue) { best = i; bestValue = v; }
    } else if (s === 'T') {
      // 用主牌毙：之前没人毙，或者比之前毙的大
      if (!bestTrump || v > bestValue) { best = i; bestValue = v; bestTrump = true; }
    }
  }
  return best;
}

/** 闲家赢最后一轮时，底分的倍数：看首家主要的一手，单张 ×2、对子 ×4、拖拉机 ×2^(对数+1) */
export function kittyMultiplier(lead) {
  const main = lead.comps[0];
  return 2 ** (1 + (main.type === 'tractor' ? main.len : main.type === 'pair' ? 1 : 0));
}

/**
 * 根据闲家得分算本局结果。
 * @returns {{winner:'dealer'|'defender', steps:number}} steps 为升几级（闲家刚好上台为 0）
 */
export function scoreResult(defenderPoints) {
  if (defenderPoints < 80) return { winner: 'dealer', steps: defenderPoints === 0 ? 3 : defenderPoints < 40 ? 2 : 1 };
  return { winner: 'defender', steps: Math.floor((defenderPoints - 80) / 40) };
}

/**
 * 某张跟牌/首出牌的“代价”：越小越舍得出（分牌、主牌、大牌都舍不得）。
 */
function cost(c, ctx) {
  return cardValue(c, ctx) + (isTrump(c, ctx) ? 20 : 0) + points(c) * 1.5;
}
const cheapFirst = (cards, ctx) => cards.slice().sort((a, b) => cost(a, ctx) - cost(b, ctx) || a.id - b.id);

/**
 * 给出一手合法的、尽量小的跟牌（托管、提示、机器人兜底用）。
 * @param {object[]} hand
 * @param {object} lead analyzeLead 的结果
 * @param {{points?:boolean}} [opts] points=true 时优先垫分（队友赢牌时送分）
 */
export function legalFollow(hand, lead, ctx, opts = {}) {
  const n = lead.comps.reduce((k, c) => k + c.cards.length, 0);
  const H = hand.filter((c) => suitOf(c, ctx) === lead.suit);
  const order = (cards) => (opts.points
    ? cards.slice().sort((a, b) => points(b) - points(a) || cost(a, ctx) - cost(b, ctx))
    : cheapFirst(cards, ctx));
  if (H.length <= n) {
    const others = order(hand.filter((c) => suitOf(c, ctx) !== lead.suit));
    return [...H, ...others.slice(0, n - H.length)];
  }
  let rest = H.slice();
  const chosen = [];
  const take = (cards) => { chosen.push(...cards); rest = without(rest, cards); };
  const leadTractor = lead.comps.find((c) => c.type === 'tractor');
  if (leadTractor) {
    // 用最小的、够长的拖拉机，取它最小的 len 对
    const run = findRuns(rest, ctx).filter((r) => r.len >= leadTractor.len).sort((a, b) => a.top - b.top)[0];
    if (run) take(run.pairs.slice(-leadTractor.len).flatMap((p) => p.cards));
  }
  const need = Math.min(pairCount(lead.comps), maxPairs(H, ctx));
  let have = maxPairs(chosen, ctx);
  const pairs = findPairs(rest, ctx).sort((a, b) => (opts.points ? sumPoints(b.cards) - sumPoints(a.cards) : 0) || a.value - b.value);
  for (const p of pairs) {
    if (have >= need || chosen.length + 2 > n) break;
    take(p.cards);
    have++;
  }
  // 补单张：不要把剩下的对子拆开去凑数（尽量用孤张）
  const pairIds = new Set(findPairs(rest, ctx).flatMap((p) => p.cards.map((c) => c.id)));
  const singles = order(rest.filter((c) => !pairIds.has(c.id)));
  const pairCards = order(rest.filter((c) => pairIds.has(c.id)));
  for (const c of [...singles, ...pairCards]) {
    if (chosen.length >= n) break;
    chosen.push(c);
  }
  return chosen;
}

/** 首出建议：出代价最小的一张副牌（没有副牌就出最小的主牌） */
export function suggestLead(hand, ctx) {
  const side = hand.filter((c) => !isTrump(c, ctx));
  return [cheapFirst(side.length ? side : hand, ctx)[0]];
}

/**
 * 扣底建议：扣 8 张代价最小的牌（尽量是副牌小牌、不扣分、不拆对子）。
 */
export function suggestBury(hand, ctx) {
  const pairIds = new Set(findPairs(hand.filter((c) => !isTrump(c, ctx)), ctx).flatMap((p) => p.cards.map((c) => c.id)));
  return hand.slice().sort((a, b) => (cost(a, ctx) + (pairIds.has(a.id) ? 6 : 0)) - (cost(b, ctx) + (pairIds.has(b.id) ? 6 : 0)) || a.id - b.id)
    .slice(0, KITTY_SIZE);
}

// ======================================================================
// 亮主
// ======================================================================

/**
 * 亮主的强度：一张级牌 1，一对级牌 2，一对小王（无主）3，一对大王（无主）4。
 * 后亮的必须比当前的强；自己亮过之后只能用同花色的一对“加固”。
 */
export function declarationOptions(hand, level) {
  const opts = [];
  for (const suit of SUITS) {
    const cards = hand.filter((c) => c.suit === suit && c.rank === level);
    if (cards.length >= 1) opts.push({ suit, count: 1, strength: 1, cards: cards.slice(0, 1) });
    if (cards.length >= 2) opts.push({ suit, count: 2, strength: 2, cards: cards.slice(0, 2) });
  }
  const small = hand.filter((c) => c.rank === SMALL_JOKER);
  const big = hand.filter((c) => c.rank === BIG_JOKER);
  if (small.length >= 2) opts.push({ suit: 'NT', count: 2, strength: 3, cards: small.slice(0, 2) });
  if (big.length >= 2) opts.push({ suit: 'NT', count: 2, strength: 4, cards: big.slice(0, 2) });
  return opts;
}

/**
 * 在当前亮主 current 之后，seat 还能怎么亮。
 * @param {object|null} current { seat, suit, count, strength }
 */
export function availableDeclarations(hand, level, seat, current) {
  return declarationOptions(hand, level).filter((o) => {
    if (!current) return true;
    if (o.strength <= current.strength) return false;
    if (current.seat === seat) return o.suit === current.suit; // 自己只能加固
    return true;
  });
}

/** 亮主的文字，如“♥ 一对 7”“一对大王 无主” */
export function declarationLabel(d, level) {
  if (d.suit === 'NT') return `一对${d.strength === 4 ? '大王' : '小王'}（无主）`;
  return `${d.count === 2 ? '一对' : ''}${SUIT_SYMBOL[d.suit]}${levelLabel(level)}`;
}

export { cardLabel };
