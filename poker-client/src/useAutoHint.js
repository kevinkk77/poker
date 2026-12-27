/**
 * @file 轮到我出牌时自动选好“提示”的第一手（掼蛋、双扣、斗地主共用）
 *
 * 选的是共享规则 findPlays 排好序的第一手：能压过上家、不拆炸弹、尽量不拆对子三张的最小牌，
 * 玩家直接点“出牌”就行；不想出这手可以点“提示”换下一手，或者自己重选。
 * 跟牌时如果只有炸弹压得过，不自动选（炸不炸由玩家决定）。
 */
import { useEffect, useRef } from 'react';

const BOMBS = new Set(['bomb', 'rocket', 'straight_flush', 'joker_bomb']);

/**
 * @param {object} p
 * @param {boolean} p.myTurn 是否轮到我出牌（出牌阶段）
 * @param {object} p.state 牌桌状态（用 turn、lastPlay、hand 判断是不是新的一次轮到我）
 * @param {() => Array<{cards:object[], play:object}>} p.find 当前能出的牌（已排好序）
 * @param {(ids:Set<number>) => void} p.setSelected
 * @param {(i:number) => void} p.setHintIdx 下次点“提示”从第几手开始
 */
export function useAutoHint({ myTurn, state, find, setSelected, setHintIdx }) {
  const done = useRef(null);
  const key = myTurn ? JSON.stringify([state.handNo ?? state.roundNo, state.turn, state.lastPlay?.seat, state.lastPlay?.play?.type, state.lastPlay?.play?.key, state.hand.length]) : null;
  useEffect(() => {
    if (!key || done.current === key) return;
    done.current = key;
    const plays = find();
    const k = plays.findIndex((p) => !BOMBS.has(p.play.type) || !state.lastPlay);
    if (k < 0) { setSelected(new Set()); return; }
    setSelected(new Set(plays[k].cards.map((c) => c.id)));
    setHintIdx(k + 1);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
