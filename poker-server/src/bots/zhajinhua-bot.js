/**
 * @file 炸金花机器人
 *
 * 前两轮大多闷着跟（偶尔先看牌），之后看牌；看过牌后按牌力决定：
 *   很强（金花以上）：加注或跟到底，后面比牌；
 *   中等（对子 / 大单张）：跟几轮，然后找人比牌；
 *   弱：单注低、前几轮常常跟一跟（也算诈唬），贵了就弃。
 * 余额不够跟注时直接比牌。
 */
import { zjhEvaluate, zjhStrength } from '../../../shared/zjh-rules.js';

/**
 * @param {object} state 机器人自己视角的 stateFor
 * @param {() => number} rand
 * @returns {object|null}
 */
export function decideZhajinhua(state, rand = Math.random) {
  const i = state.mySeat;
  const me = state.seats[i];
  const legal = state.legal;
  if (!me || !legal || state.phase !== 'playing') return null;
  const others = legal.targets.length || state.players.filter((p) => p !== i && !state.seats[p]?.folded && !state.seats[p]?.lost).length;
  // 还没看牌：前两轮多半闷跟（闷牌便宜），之后看牌
  if (!me.seen) {
    if (state.round >= 3 || rand() < 0.12 || !legal.canCall || state.level >= 3) return { type: 'look' };
    return { type: 'call' };
  }
  const ev = zjhEvaluate(me.show.cards);
  // 对手越多，需要的牌力越高
  const s = zjhStrength(ev) - (others - 1) * 0.04 + (rand() - 0.5) * 0.08;
  const target = () => {
    // 优先比明牌的（闷牌的可能更强也可能更弱，随机）
    const t = legal.targets;
    return t[Math.floor(rand() * t.length)];
  };
  if (!legal.canCall) return legal.canCompare && legal.targets.length ? { type: 'compare', target: target() } : { type: 'fold' };
  if (s > 0.9) {
    if (legal.raises.length && rand() < 0.5) return { type: 'raise', level: legal.raises[0].level };
    if (legal.canCompare && others === 1 && state.round >= 5 && rand() < 0.3) return { type: 'compare', target: target() };
    return { type: 'call' };
  }
  if (s > 0.65) {
    if (legal.canCompare && legal.targets.length && (state.round >= 4 || state.level >= 2) && rand() < 0.6) return { type: 'compare', target: target() };
    return { type: 'call' };
  }
  if (s > 0.45) {
    if (legal.canCompare && legal.targets.length && rand() < 0.5) return { type: 'compare', target: target() };
    return rand() < 0.7 && state.level <= 2 ? { type: 'call' } : { type: 'fold' };
  }
  // 弱牌：单注还低、轮数不多时常常跟一跟（也是诈唬），贵了就弃
  if (state.level === 0 && state.round <= 3 && rand() < 0.6) return { type: 'call' };
  if (state.level <= 1 && rand() < 0.2) return { type: 'call' };
  return { type: 'fold' };
}
