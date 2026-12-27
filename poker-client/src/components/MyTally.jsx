/**
 * @file 我的战绩：21点底部操作栏里的小块（参考幸运7的“本次游戏 / 最近记录”）
 *
 * 显示本局（结算时）或上一局的输赢、入座以来的总输赢和局数；点“战绩”展开：总押注、单局最高、最近 10 局。
 * 数据来自服务端 state.tally（BaseTable.noteTally，记在座位上，离座后重新开始）。
 */
import { useState } from 'react';
import { useMoney } from '../money.jsx';
import { T } from '../i18n.js';

const EMPTY = { rounds: 0, bet: 0, net: 0, best: 0, recent: [] };
const tone = (n) => (n > 0 ? 'gain' : n < 0 ? 'loss' : '');

/**
 * @param {{tally: object|null, roundNo: number, phase: string}} p
 */
export default function MyTally({ tally, roundNo, phase }) {
  const { fmt, signed } = useMoney();
  const [open, setOpen] = useState(false);
  const t = tally || EMPTY;
  const last = t.recent[0];
  const now = phase === 'result' && last?.round === roundNo; // 刚结算完的这一局
  return (
    <div className="my-tally">
      <div className="mt-item">
        <small>{T(now ? '本局输赢' : '上一局')}</small>
        <b className={last ? tone(last.net) : ''}>{last ? signed(last.net) : '—'}</b>
      </div>
      <div className="mt-item">
        <small>{T('总输赢 · {n} 局', { n: t.rounds })}</small>
        <b className={tone(t.net)}>{signed(t.net)}</b>
      </div>
      <button type="button" className="mt-more" onClick={() => setOpen((o) => !o)}>{T('战绩')} {open ? '▴' : '▾'}</button>
      {open && (
        <div className="mt-pop" onClick={() => setOpen(false)}>
          <div className="mt-pop-title">{T('本次战绩')} <small>{T('入座以来，离座后重新计算')}</small></div>
          <div className="mt-stats">
            <div><small>{T('局数')}</small><b>{t.rounds}</b></div>
            <div><small>{T('净输赢')}</small><b className={tone(t.net)}>{signed(t.net)}</b></div>
            <div><small>{T('总押注')}</small><b>{fmt(t.bet)}</b></div>
            <div><small>{T('单局最多赢')}</small><b>{fmt(t.best)}</b></div>
          </div>
          <div className="mt-pop-title">{T('最近记录')}</div>
          {t.recent.length ? t.recent.map((r) => (
            <div key={r.round} className="mt-row">
              <span>{T('第 {n} 局 · 押 {bet}', { n: r.round, bet: fmt(r.bet) })}</span>
              <b className={tone(r.net)}>{r.net ? signed(r.net) : '—'}</b>
            </div>
          )) : <div className="mt-empty">{T('还没有下注过')}</div>}
        </div>
      )}
    </div>
  );
}
