/**
 * @file 德州扑克机器人决策
 *
 * 机器人只使用它“作为普通玩家能看到的信息”（即 stateFor(机器人) 的结果）：
 * 自己的底牌、公共牌、底池、各人下注与筹码。不会偷看别人的牌。
 *
 * 决策思路：
 *   1. 用蒙特卡洛模拟估算胜率 equity：随机给对手发牌、补全公共牌，统计自己赢的比例；
 *   2. 与“底池赔率” potOdds = 跟注额 / (底池 + 跟注额) 比较：胜率高于赔率才值得跟注；
 *   3. 胜率明显高于平均水平时加注，偶尔诈唬；
 *   4. 加入少量随机性，避免机器人行为完全可预测。
 */
import { makeDecks } from '../../../shared/cards.js';
import { bestHand, compareScore } from '../../../shared/holdem-eval.js';

/** 牌的唯一键（花色+点数），用于从牌堆中排除已知的牌 */
const cardKey = (c) => `${c.suit}${c.rank}`;

/**
 * 蒙特卡洛估算胜率。
 *
 * @param {object[]} hole 自己的两张底牌
 * @param {object[]} board 当前公共牌（0~5 张）
 * @param {number} opponents 未弃牌的对手人数
 * @param {number} [iters=300] 模拟次数，越多越准但越慢（300 次约几毫秒）
 * @param {() => number} [rand=Math.random] 随机函数
 * @returns {number} 胜率 0~1（平局按人数平分计入）
 */
export function estimateEquity(hole, board, opponents, iters = 300, rand = Math.random) {
  if (opponents <= 0) return 1;
  const known = new Set([...hole, ...board].map(cardKey));
  const deck = makeDecks(1).filter((c) => !known.has(cardKey(c))); // 剩余未知的牌
  const needBoard = 5 - board.length;
  const need = needBoard + opponents * 2; // 每次模拟需要抽多少张
  let score = 0;
  for (let it = 0; it < iters; it++) {
    // 部分 Fisher–Yates：只把前 need 张随机化，足够用且更快
    for (let i = 0; i < need; i++) {
      const j = i + Math.floor(rand() * (deck.length - i));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    const fullBoard = board.concat(deck.slice(0, needBoard));
    const mine = bestHand([...hole, ...fullBoard]).score;
    let best = true; // 是否不输给任何对手
    let ties = 1; // 并列最大的人数（含自己）
    for (let o = 0; o < opponents; o++) {
      const k = needBoard + o * 2;
      const theirs = bestHand([deck[k], deck[k + 1], ...fullBoard]).score;
      const cmp = compareScore(mine, theirs);
      if (cmp < 0) { best = false; break; }
      if (cmp === 0) ties++;
    }
    if (best) score += 1 / ties;
  }
  return score / iters;
}

/**
 * 根据牌桌状态决定机器人的操作。
 *
 * @param {object} state 机器人视角的牌桌状态（HoldemTable.stateFor 的结果）
 * @param {() => number} [rand=Math.random] 随机函数
 * @returns {{type:string, amount?:number}} 与玩家操作相同格式的动作
 */
export function decideHoldem(state, rand = Math.random) {
  const legal = state.legal;
  const me = state.seats[state.mySeat];
  if (!legal || !me || !me.hole) return { type: 'fold' };

  const opponents = state.seats.filter((s, i) => s && i !== state.mySeat && s.inHand && !s.folded).length;
  const equity = estimateEquity(me.hole, state.board, opponents, 300, rand);
  const toCall = legal.toCall;
  const pot = state.pot;
  const bb = state.config.bigBlind;
  const potOdds = toCall > 0 ? toCall / (pot + toCall) : 0;
  // 相对强度：1 表示与“平均每人的公平份额”持平，2 表示是平均的两倍
  const relative = equity * (opponents + 1);
  const r = rand();

  /** 计算一个“加注到”的金额：底池的 50%~100%，并限制在合法范围内 */
  const raiseTo = (factor) => {
    const want = state.currentBet + Math.max(bb, Math.round((pot + toCall) * factor / 10) * 10);
    return Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, want));
  };

  // 1. 非常强：加注；河牌时有一定概率直接全下
  if (legal.canRaise && equity > 0.8) {
    if (state.phase === 'river' && r < 0.35) return { type: 'allin' };
    return { type: 'raise', amount: raiseTo(0.6 + rand() * 0.5) };
  }
  // 2. 明显强于平均：多数时候加注（下注额已经很大时改为跟注，避免机器人之间无限加注）
  const betIsBig = state.currentBet > pot * 0.8 && state.currentBet > 6 * bb;
  if (legal.canRaise && relative > 1.6 && equity > 0.45 && !betIsBig && r < 0.65) {
    return { type: 'raise', amount: raiseTo(0.5 + rand() * 0.3) };
  }
  // 3. 无需跟注：偶尔诈唬下注，否则过牌
  if (toCall === 0) {
    if (legal.canRaise && r < 0.08) return { type: 'raise', amount: raiseTo(0.5) };
    return { type: 'check' };
  }
  // 4. 胜率高于底池赔率（留一点安全边际）：跟注
  if (equity >= potOdds + 0.04) return { type: 'call' };
  // 5. 跟注额很小（不超过一个大盲）且牌不算太差：便宜看牌
  if (toCall <= bb && relative > 0.7) return { type: 'call' };
  return { type: 'fold' };
}
