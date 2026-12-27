/**
 * @file 升级机器人决策
 *
 * 只用 stateFor(机器人) 里的信息：自己的手牌、桌面上本轮已出的牌、亮主情况。
 *
 *   - 亮主：算一下按每种花色定主时自己有几张主牌，够多才亮；没人亮、别人都不亮时有什么亮什么（免得一直重发）。
 *     对家亮的主不反；对手亮的主，自己主牌明显更多时才反。
 *   - 扣底：扣副牌里的小牌，尽量不扣分、不拆对子（suggestBury）。
 *   - 首出：有副牌 A（或 A 对、A 打头的拖拉机）先出 A；否则出最短副牌门里的小牌（为以后毙牌做准备）。
 *   - 跟牌：队友已经管住时垫分；能管住时用最小的能管住的牌（这轮有分或自己是最后一家时才舍得用大牌）；
 *     管不住就出最小的合法牌，不送分。
 */
import { SUITS, SMALL_JOKER, BIG_JOKER } from '../../../shared/cards.js';
import {
  isTrump, suitOf, cardValue, points, sumPoints, analyzeLead, validateFollow, trickWinner, legalFollow,
  findPairs, findRuns, suggestBury, decompose,
} from '../../../shared/shengji-rules.js';

/** 按某个花色定主（null 为无主）时，手里有几张主牌 */
function trumpCount(hand, level, suit) {
  return hand.filter((c) => isTrump(c, { level, trump: suit })).length;
}

/** 亮主决策 */
function decideBid(state) {
  const opts = state.declareOptions || [];
  if (!opts.length) return { type: 'passBid' };
  const { hand, level, declaration: cur, mySeat: me } = state;
  const score = (o) => {
    const n = trumpCount(hand, level, o.suit === 'NT' ? null : o.suit);
    // 无主：要求大小王、级牌多
    return o.suit === 'NT' ? n + 3 : n;
  };
  const best = opts.slice().sort((a, b) => score(b) - score(a) || b.strength - a.strength)[0];
  const s = score(best);
  if (!cur) {
    const othersPassed = (state.bidPassed || []).filter((x) => x !== me).length >= 3;
    return s >= 8 || othersPassed ? { type: 'declare', suit: best.suit, count: best.count } : { type: 'passBid' };
  }
  if (cur.seat === me) return { type: 'passBid' }; // 已经是我亮的，不用加固
  if (cur.seat === (me + 2) % 4) return { type: 'passBid' }; // 对家亮的不反
  const curScore = trumpCount(hand, level, cur.suit === 'NT' ? null : cur.suit);
  return s >= 10 && s >= curScore + 4 ? { type: 'declare', suit: best.suit, count: best.count } : { type: 'passBid' };
}

/** 首出决策 */
function decideLead(hand, ctx) {
  const side = hand.filter((c) => !isTrump(c, ctx));
  const top = 11; // 去掉级牌后 A 的值（级牌是 A 时，K 的值也是 11）
  // 1) 副牌里打头的大牌：拖拉机 > 对子 > 单张
  for (const suit of SUITS) {
    const cards = side.filter((c) => c.suit === suit);
    if (!cards.length) continue;
    const run = findRuns(cards, ctx).find((r) => r.len >= 2 && r.top === top);
    if (run) return run.pairs.flatMap((p) => p.cards);
  }
  for (const suit of SUITS) {
    const p = findPairs(side.filter((c) => c.suit === suit), ctx).find((x) => x.value === top);
    if (p) return p.cards;
  }
  const ace = side.find((c) => cardValue(c, ctx) === top);
  if (ace) return [ace];
  // 2) 最短的副牌门里出最小的不带分的牌
  const bySuit = SUITS.map((s) => side.filter((c) => c.suit === s)).filter((g) => g.length);
  if (bySuit.length) {
    bySuit.sort((a, b) => a.length - b.length);
    for (const g of bySuit) {
      const low = g.filter((c) => !points(c)).sort((a, b) => cardValue(a, ctx) - cardValue(b, ctx))[0];
      if (low) return [low];
    }
    return [bySuit[0].sort((a, b) => cardValue(a, ctx) - cardValue(b, ctx))[0]];
  }
  // 3) 只剩主牌：出最小的主牌（有对子出对子）
  const pairs = findPairs(hand, ctx).sort((a, b) => a.value - b.value);
  if (pairs.length && pairs[0].value < 10) return pairs[0].cards;
  return [hand.slice().sort((a, b) => cardValue(a, ctx) - cardValue(b, ctx))[0]];
}

/**
 * 跟牌候选：最小的合法牌、垫分的合法牌，以及按首家牌型凑的若干“想管住”的出法。
 */
function followCandidates(hand, lead, ctx) {
  const n = lead.comps.reduce((k, c) => k + c.cards.length, 0);
  const H = hand.filter((c) => suitOf(c, ctx) === lead.suit);
  const pool = H.length ? H : hand.filter((c) => isTrump(c, ctx)); // 没这门就考虑用主牌毙
  const out = [legalFollow(hand, lead, ctx), legalFollow(hand, lead, ctx, { points: true })];
  if (pool.length >= n && lead.comps.length === 1) {
    const comp = lead.comps[0];
    const fill = (core) => {
      if (core.length === n) return core;
      const ids = new Set(core.map((c) => c.id));
      return core.concat(pool.filter((c) => !ids.has(c.id)).sort((a, b) => cardValue(a, ctx) - cardValue(b, ctx)).slice(0, n - core.length));
    };
    if (comp.type === 'single') for (const c of pool) out.push([c]);
    if (comp.type === 'pair') for (const p of findPairs(pool, ctx)) out.push(p.cards);
    if (comp.type === 'tractor') {
      for (const r of findRuns(pool, ctx)) {
        for (let k = 0; k + comp.len <= r.len; k++) out.push(fill(r.pairs.slice(k, k + comp.len).flatMap((p) => p.cards)));
      }
    }
  }
  return out;
}

/** 一手牌的代价（越小越舍得出） */
const playCost = (cards, ctx) => cards.reduce((n, c) => n + cardValue(c, ctx) + (isTrump(c, ctx) ? 12 : 0)
  + (c.rank === BIG_JOKER || c.rank === SMALL_JOKER ? 10 : 0), 0);

/** 跟牌决策 */
function decideFollow(state, ctx) {
  const { hand, mySeat: me } = state;
  const plays = state.trick.plays;
  const lead = analyzeLead(plays[0].cards, ctx);
  const partner = (me + 2) % 4;
  const winnerNow = plays[trickWinner(plays, lead, ctx)].seat;
  const tablePoints = sumPoints(plays.flatMap((p) => p.cards));
  const lastToPlay = plays.length === 3;
  const legal = followCandidates(hand, lead, ctx).filter((c) => !validateFollow(hand, c, lead, ctx));
  const seen = new Set();
  const options = legal.filter((c) => {
    const k = c.map((x) => x.id).sort((a, b) => a - b).join();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  // 队友已经管住：最后一家或队友的牌很大时垫分，否则出小牌
  if (winnerNow === partner) {
    const strong = lastToPlay || (lead.suit !== 'T' && plays.find((p) => p.seat === partner).cards.every((c) => isTrump(c, ctx)))
      || decompose(plays.find((p) => p.seat === partner).cards, ctx)[0].value >= 11;
    const pick = strong
      ? options.sort((a, b) => sumPoints(b) - sumPoints(a) || playCost(a, ctx) - playCost(b, ctx))[0]
      : options.sort((a, b) => playCost(a, ctx) - playCost(b, ctx) || sumPoints(a) - sumPoints(b))[0];
    return pick;
  }
  // 能管住的出法里挑代价最小的
  const winners = options.filter((c) => {
    const trial = plays.concat([{ seat: me, cards: c }]);
    return trial[trickWinner(trial, lead, ctx)].seat === me;
  }).sort((a, b) => playCost(a, ctx) - playCost(b, ctx));
  if (winners.length) {
    const w = winners[0];
    const usesBig = w.some((c) => isTrump(c, ctx) && cardValue(c, ctx) >= 12);
    // 这轮有分、或者是最后一家（稳赢）、或者不用大主就能管住时才管
    if (tablePoints > 0 || lastToPlay || !usesBig) return w;
  }
  return options.sort((a, b) => sumPoints(a) - sumPoints(b) || playCost(a, ctx) - playCost(b, ctx))[0];
}

/**
 * 根据牌桌状态决定升级机器人的操作。
 * @param {object} state ShengjiTable.stateFor(机器人) 的结果
 * @returns {object|null} 要提交的操作；null 表示现在不用操作
 */
export function decideShengji(state) {
  const me = state.mySeat;
  if (state.phase === 'bidding') return (state.bidPassed || []).includes(me) ? null : decideBid(state);
  const ctx = { level: state.level, trump: state.trump ?? null };
  if (state.phase === 'burying') {
    return state.dealer === me ? { type: 'bury', cardIds: suggestBury(state.hand, ctx).map((c) => c.id) } : null;
  }
  if (state.phase !== 'playing' || state.turn !== me || !state.hand.length || !state.trick) return null;
  const cards = state.trick.plays.length ? decideFollow(state, ctx) : decideLead(state.hand, ctx);
  return { type: 'play', cardIds: cards.map((c) => c.id) };
}
