/**
 * @file 牛牛机器人：只看自己的 4 张牌（和真人一样）。
 * 抢庄：4 张牌的潜力（补一张后平均能凑到牛几）越高抢得越大；下注：潜力高押得大，带一点随机。
 */
import { nnPotential } from '../../../shared/niuniu-rules.js';

/**
 * @param {object} state 机器人自己视角的 stateFor
 * @param {() => number} rand
 * @returns {object|null} 操作
 */
export function decideNiuniu(state, rand = Math.random) {
  const me = state.seats[state.mySeat];
  if (!me || state.hand.length < 4) return null;
  const p = nnPotential(state.hand.slice(0, 4)) + (rand() - 0.5) * 0.15;
  if (state.phase === 'grab' && me.grab == null) {
    const value = p > 0.72 ? 4 : p > 0.62 ? 3 : p > 0.54 ? 2 : p > 0.46 ? 1 : 0;
    return { type: 'grab', value };
  }
  if (state.phase === 'bet' && state.banker !== state.mySeat && me.bet == null) {
    const value = p > 0.72 ? 5 : p > 0.64 ? 4 : p > 0.56 ? 3 : p > 0.48 ? 2 : 1;
    return { type: 'bet', value };
  }
  return null;
}
