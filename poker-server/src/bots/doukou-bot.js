/**
 * @file 双扣机器人决策
 *
 * 只用 stateFor(机器人) 里的信息：自己的手牌、桌面上最近出的牌、这一轮桌上的分、各人剩余张数。
 *
 * 基本策略（思路同掼蛋机器人，另外照顾抓分）：
 *   - 首出：先出“代价”最小的牌——点数小、一次多走几张、不拆炸弹；尽量不带分出去；
 *     对手只剩 1~2 张时，避免出他可能接得住的单张 / 对子。
 *   - 跟牌：队友管着就不压；对手管着时用最小的、代价合理的同型牌压住；
 *     这一轮桌上分多（≥ 10 分）或对手快出完时更舍得用大牌和炸弹。
 *   - 能一次出完手牌时直接出完。
 */
import { dkFindPlays, isDkBomb, dkPower, cardPoints, sumPoints, K } from '../../../shared/doukou-rules.js';

/** 手牌里每个牌力的张数，用来判断会不会拆炸弹、拆对子 */
function powerCounts(hand) {
  const counts = {};
  for (const c of hand) counts[dkPower(c.rank)] = (counts[dkPower(c.rank)] || 0) + 1;
  return counts;
}

/**
 * 一手牌的“代价”，越小越值得出。
 * @param {{cards:object[], play:object}} opt
 */
function playCost(opt, counts, leading, minOppCards) {
  const { cards, play } = opt;
  let cost = isDkBomb(play.type) ? 100 + play.tier * 5 : play.key; // 牌越大越舍不得
  const used = {};
  for (const c of cards) used[dkPower(c.rank)] = (used[dkPower(c.rank)] || 0) + 1;
  for (const [p, n] of Object.entries(used)) {
    const have = counts[p] || 0;
    if (!isDkBomb(play.type) && have >= 4) cost += 25; // 拆炸弹
    else if (have - n === 1 && have >= 2) cost += 3; // 拆对子 / 三张后留下孤张
  }
  if (leading) {
    cost -= cards.length * 1.5; // 一次走更多牌更好
    cost += sumPoints(cards) * 0.6; // 首出别把分送出去
    if (minOppCards === 1 && play.type === K.SINGLE) cost += 15;
    if (minOppCards === 2 && play.type === K.PAIR) cost += 12;
  }
  return cost;
}

/**
 * 根据牌桌状态决定双扣机器人的操作。
 * @param {object} state DoukouTable.stateFor(机器人)
 * @param {() => number} [rand]
 * @returns {{type:'play',cardIds:number[]}|{type:'pass'}|null} null 表示现在不用操作
 */
export function decideDoukou(state, rand = Math.random) {
  const me = state.mySeat;
  const hand = state.hand;
  if (state.phase !== 'playing' || state.turn !== me || !hand.length) return null;

  const partner = (me + 2) % 4;
  const opponents = [0, 1, 2, 3].filter((i) => i % 2 !== me % 2);
  const oppCards = opponents.map((i) => state.seats[i]?.cardCount || 0).filter((n) => n > 0);
  const minOppCards = oppCards.length ? Math.min(...oppCards) : 99;
  const counts = powerCounts(hand);
  const last = state.lastPlay;
  const options = dkFindPlays(hand, last ? last.play : null);
  const toAction = (opt) => ({ type: 'play', cardIds: opt.cards.map((c) => c.id) });
  const cost = (o, leading) => playCost(o, counts, leading, minOppCards);

  // 能一次出完：直接出完
  const finisher = options.find((o) => o.cards.length === hand.length);
  if (finisher) return toAction(finisher);

  // ---- 首出 ----
  if (!last) {
    const normal = options.filter((o) => !isDkBomb(o.play.type));
    const pool = normal.length ? normal : options;
    if (!pool.length) return { type: 'play', cardIds: [hand[hand.length - 1].id] };
    pool.sort((a, b) => cost(a, true) - cost(b, true));
    return toAction(pool[0]);
  }

  // ---- 跟牌 ----
  if (last.seat === partner) {
    // 队友管着：不压；队友的牌很大、这轮又在拿分时，可以垫一张分（单张时）
    if (last.play.type === K.SINGLE && last.play.key >= 15) {
      const pts = options.filter((o) => o.play.type === K.SINGLE && cardPoints(o.cards[0]) > 0 && o.play.key < 15);
      if (pts.length) return toAction(pts.sort((a, b) => cardPoints(b.cards[0]) - cardPoints(a.cards[0]))[0]);
    }
    return { type: 'pass' };
  }
  if (!options.length) return { type: 'pass' };

  const table = state.trickPoints || 0;
  const lastPlayerCards = state.seats[last.seat]?.cardCount ?? 27;
  const urgent = lastPlayerCards <= 6 || minOppCards <= 4 || table >= 20; // 对手快走完了，或这轮分很多
  const worth = table >= 10;

  const normal = options.filter((o) => !isDkBomb(o.play.type)).sort((a, b) => cost(a, false) - cost(b, false));
  if (normal.length) {
    const best = normal[0];
    // 要用大牌、拆炸弹又没什么分时，有一定概率先不出，留着大牌
    if (cost(best, false) >= 15 && !urgent && !worth && hand.length > 10 && rand() < 0.6) return { type: 'pass' };
    return toAction(best);
  }

  // 只剩炸弹能压：关键时刻才用
  const bombs = options.filter((o) => isDkBomb(o.play.type)).sort((a, b) => cost(a, false) - cost(b, false));
  if (bombs.length && (urgent || worth || hand.length <= 10 || rand() < 0.1)) return toAction(bombs[0]);
  return { type: 'pass' };
}
