/**
 * @file 掼蛋机器人决策
 *
 * 机器人只使用 stateFor(机器人) 中的信息：自己的手牌、桌面上最近出的牌、各人剩余张数。
 *
 * 基本策略（参考普通玩家的打法）：
 *   - 首出：先出“代价”最小的牌——点数小、能一次多走几张、不拆炸弹、不浪费逢人配；
 *     对手只剩 1~2 张时，避免出他可能接得住的单张/对子。
 *   - 跟牌：队友出的牌不压；对手出的牌用最小的、代价合理的同型牌压住；
 *     炸弹只在关键时刻用（对手快出完了，或自己快出完了）。
 *   - 能一次出完手牌时直接出完。
 *   - 还贡：还一张最小的“孤张”，尽量不拆对子。
 */
import { findPlays, isWild, isBombType, power, T } from '../../../shared/guandan-rules.js';

/**
 * 统计手牌中每个点数的自然牌张数（不含逢人配），用于判断是否会拆炸弹、拆对子。
 */
function rankCounts(hand, level) {
  const counts = {};
  for (const c of hand) if (!isWild(c, level)) counts[c.rank] = (counts[c.rank] || 0) + 1;
  return counts;
}

/**
 * 计算出某一手牌的“代价”，越小越值得出。
 *
 * @param {{cards:object[], play:object}} opt 候选出牌（findPlays 的一项）
 * @param {Object<number,number>} counts 手牌点数计数
 * @param {number} level 当前级牌
 * @param {boolean} leading 是否首出
 * @param {number} minOppCards 对手中最少的剩余张数
 */
function playCost(opt, counts, level, leading, minOppCards) {
  const { cards, play } = opt;
  // 基础：牌越大越舍不得出。连续牌型的 key 是自然位置（最大 14），同点牌型的 key 是牌力（级牌 15、王 16/17）
  let cost = play.key;
  if (isBombType(play.type)) cost += 100; // 炸弹非常宝贵
  const wilds = cards.filter((c) => isWild(c, level)).length;
  cost += wilds * 8; // 逢人配尽量留着
  // 是否拆散了更大的组合
  const used = {};
  for (const c of cards) if (!isWild(c, level)) used[c.rank] = (used[c.rank] || 0) + 1;
  for (const [rank, n] of Object.entries(used)) {
    const have = counts[rank] || 0;
    if (!isBombType(play.type) && have >= 4) cost += 25; // 拆炸弹
    else if (have - n === 1 && have >= 2) cost += 3; // 拆对子/三张后留下孤张
  }
  if (leading) {
    cost -= cards.length * 1.5; // 首出时一次走更多牌更好
    // 对手快出完了：别出他能接的小单张、小对子
    if (minOppCards === 1 && play.type === T.SINGLE) cost += 15;
    if (minOppCards === 2 && play.type === T.PAIR) cost += 12;
  }
  return cost;
}

/**
 * 根据牌桌状态决定掼蛋机器人的操作。
 *
 * @param {object} state 机器人视角的牌桌状态（GuandanTable.stateFor 的结果）
 * @param {() => number} [rand=Math.random] 随机函数
 * @returns {{type:'play',cardIds:number[]}|{type:'pass'}|{type:'return',cardId:number}|null}
 *          null 表示当前无需操作
 */
export function decideGuandan(state, rand = Math.random) {
  const me = state.mySeat;
  const hand = state.hand;
  const L = state.level;

  // ---- 还贡：还一张最小的孤张（尽量不拆对子） ----
  if (state.phase === 'tribute' && state.mustReturn) {
    const counts = rankCounts(hand, L);
    const allowed = hand.filter((c) => state.mustReturn.allowed.includes(c.id))
      .sort((a, b) => power(a.rank, L) - power(b.rank, L));
    const single = allowed.find((c) => counts[c.rank] === 1);
    return { type: 'return', cardId: (single || allowed[0]).id };
  }
  if (state.phase !== 'playing' || state.turn !== me || !hand.length) return null;

  const partner = (me + 2) % 4;
  const opponents = [0, 1, 2, 3].filter((i) => i % 2 !== me % 2);
  const oppCards = opponents.map((i) => state.seats[i]?.cardCount || 0).filter((n) => n > 0);
  const minOppCards = oppCards.length ? Math.min(...oppCards) : 99;
  const counts = rankCounts(hand, L);
  const last = state.lastPlay;
  const options = findPlays(hand, L, last ? last.play : null);
  const toAction = (opt) => ({ type: 'play', cardIds: opt.cards.map((c) => c.id) });

  // 能一次出完：直接出完
  const finisher = options.find((o) => o.cards.length === hand.length);
  if (finisher) return toAction(finisher);

  // ---- 首出 ----
  if (!last) {
    const normal = options.filter((o) => !isBombType(o.play.type));
    const pool = normal.length ? normal : options;
    if (!pool.length) return { type: 'play', cardIds: [hand[hand.length - 1].id] };
    pool.sort((a, b) => playCost(a, counts, L, true, minOppCards) - playCost(b, counts, L, true, minOppCards));
    return toAction(pool[0]);
  }

  // ---- 跟牌 ----
  // 队友出的牌不压（除非能直接出完，上面已处理）
  if (last.seat === partner) return { type: 'pass' };
  if (!options.length) return { type: 'pass' };

  const lastPlayerCards = state.seats[last.seat]?.cardCount ?? 27;
  const urgent = lastPlayerCards <= 8 || minOppCards <= 5; // 对手快出完了，必须拦
  const partnerNearlyDone = (state.seats[partner]?.cardCount || 0) > 0 && state.seats[partner].cardCount <= 5;

  const normal = options.filter((o) => !isBombType(o.play.type))
    .sort((a, b) => playCost(a, counts, L, false, minOppCards) - playCost(b, counts, L, false, minOppCards));
  if (normal.length) {
    const best = normal[0];
    const cost = playCost(best, counts, L, false, minOppCards);
    // 代价太高（要用大牌、拆炸弹或用逢人配）且局势不紧迫时，有一定概率选择不出，留着大牌
    if (cost >= 15 && !urgent && hand.length > 10 && rand() < 0.6) return { type: 'pass' };
    return toAction(best);
  }

  // 只剩炸弹能压：关键时刻才用
  const bombs = options.filter((o) => isBombType(o.play.type))
    .sort((a, b) => playCost(a, counts, L, false, minOppCards) - playCost(b, counts, L, false, minOppCards));
  if (bombs.length && (urgent || hand.length <= 10 || partnerNearlyDone || rand() < 0.15)) {
    return toAction(bombs[0]);
  }
  return { type: 'pass' };
}
