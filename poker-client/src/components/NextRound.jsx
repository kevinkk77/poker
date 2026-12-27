/**
 * @file 一局结束后的两个按钮：离开牌局 / 进入下一局（斗地主、麻将、掼蛋、升级的结算画面里用）
 *
 * 服务端在结算时给出 state.next = { ms, votes } 和 state.deadline：
 *   - “进入下一局”按钮底色从左到右在 ms（5 秒）内慢慢填满，填满时服务端自动开下一局；
 *   - 点了之后显示“等待其他玩家”，所有真人都点了就立即开局；
 *   - “离开牌局”和工具栏的离开按钮一样，先按牌局状态确认（掼蛋、升级局间离开会罚款）。
 */
import { useEffect, useState } from 'react';
import { useStore } from '../store.jsx';
import { useLeaveTable } from '../useLeaveTable.js';
import { T } from '../i18n.js';

export default function NextRound({ state }) {
  const { send, serverNow } = useStore();
  const leave = useLeaveTable();
  const n = state.next;
  const [now, setNow] = useState(serverNow());
  useEffect(() => {
    if (!n || !state.deadline) return undefined;
    const t = setInterval(() => setNow(serverNow()), 100);
    return () => clearInterval(t);
  }, [n, state.deadline, serverNow]);
  if (!n || !state.deadline) return null;

  const left = Math.max(0, state.deadline - now);
  const pct = Math.min(100, Math.max(0, ((n.ms - left) / n.ms) * 100));
  const sec = Math.ceil(left / 1000);
  const voted = n.votes.includes(state.mySeat);
  const waiting = state.seats.filter((s, i) => s && !s.bot && !n.votes.includes(i)).length;
  const label = state.phase === 'matchEnd' ? T('再来一场') : T('进入下一局');

  return (
    <div className="next-round">
      <button type="button" className="btn-ghost dark next-leave" onClick={leave}>{T('离开牌局')}</button>
      <button type="button" className={`next-go ${voted ? 'voted' : ''}`} disabled={voted} onClick={() => send('table:ready')}>
        <i className="next-fill" style={{ width: `${pct}%` }} />
        <span>{voted ? T('等待其他玩家（{n}）', { n: waiting }) : `${label}${T('（{sec}）', { sec })}`}</span>
      </button>
    </div>
  );
}
