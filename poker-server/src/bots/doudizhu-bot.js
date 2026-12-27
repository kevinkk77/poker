/**
 * @file 斗地主机器人决策
 *
 * 只使用 stateFor(机器人) 中的信息：自己的手牌、底牌（公开后）、桌面出牌、各人剩余张数。
 *
 * 策略：
 *   - 叫分：按手牌强度（王、2、A、炸弹）决定叫 0~3 分。
 *   - 首出：出“代价”最小的牌——点数小、一次多走几张、不拆炸弹；
 *     敌方只剩 1~2 张时，避免出他能接的小单张/小对子。
 *   - 跟牌：队友（另一个农民）出的牌不压；敌方的牌用最小的同型牌压；
 *     2、王这类大牌和炸弹留到关键时刻（敌方快出完或自己快出完）再用。
 */
import { ddzFindPlays, ddzHandStrength, ddzPower, isDdzBomb, D } from '../../../shared/doudizhu-rules.js';

/** 统计手牌各牌力张数 */
function powerCounts(hand) {
  const c = {};
  for (const x of hand) c[ddzPower(x.rank)] = (c[ddzPower(x.rank)] || 0) + 1;
  return c;
}

/**
 * 出某手牌的代价（越小越值得出）。
 * @param {{cards:object[], play:object}} opt 候选
 * @param {object} counts 手牌牌力计数
 * @param {boolean} leading 是否首出
 * @param {number} enemyMin 敌方最少剩余张数
 */
function cost(opt, counts, leading, enemyMin) {
  const { cards, play } = opt;
  let v = play.key;
  if (isDdzBomb(play.type)) v += 100;
  // 拆了炸弹或把对子/三张拆散
  const used = {};
  for (const c of cards) used[ddzPower(c.rank)] = (used[ddzPower(c.rank)] || 0) + 1;
  for (const [p, n] of Object.entries(used)) {
    const have = counts[p] || 0;
    if (have === 4 && !isDdzBomb(play.type)) v += 30;
    else if (have > n && (have - n) === 1 && have >= 2) v += 3;
  }
  if (leading) {
    v -= cards.length * 1.3; // 首出时多走牌
    if (enemyMin === 1 && play.type === D.SINGLE) v += 20 - play.key; // 对手报单：别出小单张
    if (enemyMin === 2 && play.type === D.PAIR) v += 15 - play.key;
  }
  return v;
}

/**
 * 根据状态决定斗地主机器人的操作。
 * @param {object} state DoudizhuTable.stateFor(机器人) 的结果
 * @param {() => number} [rand]
 * @returns {object|null} 操作；null 表示无需操作
 */
export function decideDoudizhu(state, rand = Math.random) {
  const me = state.mySeat;
  if (state.turn !== me) return null;
  const hand = state.hand;

  // ---- 叫分 ----
  if (state.phase === 'bidding') {
    const s = ddzHandStrength(hand);
    let want = s >= 13 ? 3 : s >= 9 ? 2 : s >= 6 ? 1 : 0;
    if (want > 0 && rand() < 0.15) want = Math.max(0, want - 1); // 偶尔保守一点
    return { type: 'bid', value: want > state.bid ? want : 0 };
  }
  if (state.phase !== 'playing') return null;

  const L = state.landlord;
  const iAmLandlord = me === L;
  const enemies = [0, 1, 2].filter((i) => i !== me && (iAmLandlord || i === L));
  const partner = iAmLandlord ? -1 : [0, 1, 2].find((i) => i !== me && i !== L);
  const enemyMin = Math.min(...enemies.map((i) => state.seats[i].cardCount));
  const counts = powerCounts(hand);
  const last = state.lastPlay;
  const options = ddzFindPlays(hand, last ? last.play : null);
  const act = (o) => ({ type: 'play', cardIds: o.cards.map((c) => c.id) });

  // 能一次出完：直接出
  const finisher = options.find((o) => o.cards.length === hand.length);
  if (finisher) return act(finisher);

  // ---- 首出 ----
  if (!last) {
    const normal = options.filter((o) => !isDdzBomb(o.play.type));
    const pool = normal.length ? normal : options;
    pool.sort((a, b) => cost(a, counts, true, enemyMin) - cost(b, counts, true, enemyMin));
    return act(pool[0]);
  }

  // ---- 跟牌 ----
  if (last.seat === partner) {
    // 队友的牌一般不压；但队友出的是小单张、而地主马上要出完时，可以顶一下
    return { type: 'pass' };
  }
  if (!options.length) return { type: 'pass' };
  const lastCount = state.seats[last.seat].cardCount;
  const urgent = lastCount <= 5 || enemyMin <= 3;
  const normal = options.filter((o) => !isDdzBomb(o.play.type))
    .sort((a, b) => cost(a, counts, false, enemyMin) - cost(b, counts, false, enemyMin));
  if (normal.length) {
    const best = normal[0];
    const c = cost(best, counts, false, enemyMin);
    // 要动用 2/王或拆牌、且不紧迫时，有一定概率先不出，保留大牌
    if (c >= 15 && !urgent && hand.length > 6 && rand() < 0.5) return { type: 'pass' };
    // 农民之间：下家农民在队友后面，不必压地主的小牌时也可以让队友接（简化：照常压）
    return act(best);
  }
  const bombs = options.filter((o) => isDdzBomb(o.play.type));
  if (bombs.length && (urgent || hand.length <= 6 || rand() < 0.1)) {
    bombs.sort((a, b) => a.play.key - b.play.key);
    return act(bombs[0]);
  }
  return { type: 'pass' };
}
