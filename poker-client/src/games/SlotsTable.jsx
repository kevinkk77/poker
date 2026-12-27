/**
 * @file 幸运7界面
 *
 * 机身：顶上跑马灯招牌；一排读数（余额、押注、本次赢得）；3×3 的转轴窗口，两侧是 5 条中奖线的编号
 *       （横线对准那一行，斜线放在它进出的角上；颜色和线一致，鼠标移上去预览这条线）；中奖时在窗口上画出中奖线。下方是押注、“转动”和“自动转”。
 * 右侧：中奖线示意图（LineMap）、赔付表、本次游戏统计、最近记录。
 *
 * 转动流程：点“转动”（电脑上也可以按空格）→ 三个转轴开始滚动（转轴带就是 shared/slots-rules.js 里真实的 SLOT_REELS）
 * → 服务端返回结果后，三个转轴依次停下（左 → 右，带一点回弹）→ 画出中奖线、数字滚动到赢得的金额并播放音效；
 * 赢得押注 20 倍以上放“大奖”特效。结果完全由服务端决定，前端动画只是展示。
 */
import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store.jsx';
import { useMoney } from '../money.jsx';
import { sfx, speak } from '../sound.js';
import { fx } from '../effects.jsx';
import {
  SLOT_SYMBOLS, SLOT_PAYS, SLOT_LINES, SLOT_LINE_NAMES, SLOT_REELS, CHERRY_TWO, CHERRY_ONE,
} from '../../../shared/slots-rules.js';
import { T } from '../i18n.js';

/** 每个转轴从开始转到停下的时间（毫秒），依次递增 */
const STOP_AT = [650, 950, 1250];
/** 5 条线的颜色（线、两侧编号、中奖明细一致） */
const LINE_COLORS = ['#facc15', '#f472b6', '#38bdf8', '#4ade80', '#fb923c'];
/** 斜线（两头不在同一行）：线号放在窗口的角上 */
const isDiagonal = (line) => SLOT_LINES[line][0] !== SLOT_LINES[line][2];

/**
 * 线号在一侧的位置（相对窗口顶部）：横线对准那一行的中间，斜线放在这一侧它进出的那个角（上角 0、下角 100%）。
 * 左边：4 左上角、2、1、3、5 左下角；右边：5 右上角、2、1、3、4 右下角。
 */
function tagTop(line, side) {
  const row = SLOT_LINES[line][side === 'left' ? 0 : 2];
  if (isDiagonal(line)) return row === 0 ? '0%' : '100%';
  return `calc(var(--gap) * ${row + 1} + var(--cell-h) * ${row + 0.5})`;
}
/** 赢得押注这么多倍以上算“大奖”：放特效、播报 */
const BIG_MULT = 20;

/** 一个符号格 */
function Symbol({ sym, win, land, mini }) {
  return (
    <div className={`slot-cell sym-${sym} ${win ? 'win' : ''} ${land ? 'land' : ''} ${mini ? 'mini' : ''}`}>
      <span>{SLOT_SYMBOLS[sym].label}</span>
    </div>
  );
}

/** 转动中的转轴：把真实的转轴带重复两遍竖着滚（CSS 动画，滚到一半回到开头，看不出接缝） */
function Strip({ reel }) {
  const syms = SLOT_REELS[reel];
  return (
    <div className="slot-strip" style={{ animationDelay: `${-reel * 0.13}s` }}>
      {[...syms, ...syms].map((s, i) => <Symbol key={i} sym={s} />)}
    </div>
  );
}

/** 中奖线：在窗口上画一条折线（坐标按 3×3 格，每格 100），从窗口左边缘画到右边缘 */
/**
 * 一条中奖线：从第一格正中间连到最后一格正中间。按 SVG 的实际像素尺寸 {w, h} 算坐标（每格连同半个间距占 1/3），
 * 不用拉伸的 viewBox + pathLength / non-scaling-stroke（Safari 下斜线会画不全）；--len 是线的长度，给画线动画用
 */
function Payline({ line, preview, size }) {
  const pts = SLOT_LINES[line].map((row, col) => [(col + 0.5) * size.w / 3, (row + 0.5) * size.h / 3]);
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return (
    <polyline points={pts.map((p) => p.map((v) => v.toFixed(1)).join(',')).join(' ')} className={`slot-payline ${preview ? 'preview' : ''}`}
      style={{ stroke: LINE_COLORS[line], '--len': len.toFixed(1) }} />
  );
}

/** 量出画线层的实际像素尺寸（窗口大小会随屏幕变） */
function useBoxSize(ref) {
  const [size, setSize] = useState(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      setSize((s) => (s && Math.abs(s.w - r.width) < 0.5 && Math.abs(s.h - r.height) < 0.5 ? s : { w: r.width, h: r.height }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/**
 * 中奖线示意图（右侧面板）：5 个 3×3 小方格，各画出一条线；中奖的那条亮起，鼠标移上去在大窗口里预览这条线
 * @param {{winLines: Set<number>, onHover: (line:number|null) => void}} p
 */
function LineMap({ winLines, onHover }) {
  return (
    <div className="slot-linemap">
      {SLOT_LINES.map((rows, l) => {
        const pts = rows.map((row, col) => `${col * 10 + 5},${row * 10 + 5}`).join(' ');
        return (
          <div key={l} className={`slot-mini ${winLines.has(l) ? 'on' : ''}`} style={{ '--lc': LINE_COLORS[l] }}
            title={T('第 {n} 条线：{name}', { n: l + 1, name: T(SLOT_LINE_NAMES[l]) })} onMouseEnter={() => onHover(l)} onMouseLeave={() => onHover(null)}>
            <svg viewBox="0 0 30 30" aria-hidden="true">
              {[0, 1, 2].map((r) => [0, 1, 2].map((c) => (
                <rect key={`${r}${c}`} x={c * 10 + 1} y={r * 10 + 1} width="8" height="8" rx="1.5"
                  className={rows[c] === r ? 'hit' : ''} />
              )))}
              <polyline points={pts} />
            </svg>
            <b>{l + 1}</b>
            <small>{SLOT_LINE_NAMES[l].replace(' ', '')}</small>
          </div>
        );
      })}
    </div>
  );
}

/** 数字从 0 滚到 to（毫秒 ms 内），中奖金额用 */
function useCountUp(to, ms = 700) {
  const [v, setV] = useState(to);
  useEffect(() => {
    if (!to) { setV(0); return undefined; }
    let raf;
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / ms);
      setV(Math.round(to * (1 - (1 - k) ** 3)));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to, ms]);
  return v;
}

export default function SlotsTable({ state }) {
  const { emit, notify, setLowCoins } = useStore();
  const { fmt, signed, balance, cur } = useMoney();
  const [bet, setBet] = useState(state.bets[1]);
  const [spinning, setSpinning] = useState([false, false, false]); // 每个转轴是否还在转
  const [landed, setLanded] = useState([false, false, false]); // 刚停下的转轴（播一次回弹）
  const [shown, setShown] = useState(state.last); // 已经“停稳”展示的结果
  const [autoLeft, setAutoLeft] = useState(0); // 自动转剩余次数
  const linesRef = useRef(null);
  const lineBox = useBoxSize(linesRef);
  const [hoverLine, setHoverLine] = useState(null); // 鼠标停在哪条线的编号上（预览这条线）
  const busy = spinning.some(Boolean);
  const timers = useRef([]);
  const autoRef = useRef(0);
  autoRef.current = autoLeft;
  const winShown = useCountUp(busy ? 0 : shown?.total || 0);

  // 组件卸载时清理计时器
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  /** 转一次 */
  const spin = async () => {
    if (busy) return;
    if (balance < bet) { notify(T('{name}不足', { name: T(cur.name) }), 'error'); setAutoLeft(0); return; }
    setShown(null);
    setSpinning([true, true, true]);
    setLanded([false, false, false]);
    const started = Date.now();
    // 转动中的“咔哒”声（画面由 CSS 动画负责）
    const ticker = setInterval(() => sfx.play('click'), 90);
    let res = await emit('table:action', { type: 'spin', bet });
    // 网络抖动时服务端可能觉得两次转动挨得太近：等一下自动重试一次，不打断自动转
    if (res?.error && /太快/.test(res.error)) {
      await new Promise((r) => setTimeout(r, (state.cooldownMs || 600) + 200));
      res = await emit('table:action', { type: 'spin', bet });
    }
    if (!res?.ok) {
      if (res?.error) (/趣豆不足/.test(res.error) ? setLowCoins(res.error) : notify(res.error, 'error'));
      clearInterval(ticker);
      setSpinning([false, false, false]);
      setAutoLeft(0);
      return;
    }
    // 三个转轴依次停下
    STOP_AT.forEach((t, r) => {
      const wait = Math.max(0, t - (Date.now() - started));
      timers.current.push(setTimeout(() => {
        setSpinning((sp) => sp.map((x, k) => (k === r ? false : x)));
        setLanded((ld) => ld.map((x, k) => (k === r ? true : x)));
        sfx.play('card');
        if (r === 2) clearInterval(ticker);
      }, wait));
    });
  };

  // 电脑上按空格转动（聊天框等输入框里打字时不算）
  const spinRef = useRef(spin);
  spinRef.current = spin;
  useEffect(() => {
    const onKey = (e) => {
      if (e.code !== 'Space' || e.repeat || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.target.tagName) || e.target.isContentEditable) return;
      e.preventDefault();
      if (autoRef.current === 0) spinRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 最后一个转轴停下后，展示服务端的结果
  useEffect(() => {
    if (busy || !state.last || shown?.spinNo === state.last.spinNo) return;
    const last = state.last;
    setShown(last);
    if (last.total > 0) {
      const big = last.total >= last.bet * BIG_MULT;
      sfx.play(big ? 'fanfare' : last.total > last.bet ? 'win' : 'chips');
      if (big) {
        speak(T('恭喜中奖，{n}', { n: last.total }));
        fx.play('big', { label: T('大奖 {n}', { n: fmt(last.total) }), confetti: true });
      }
    }
    // 自动转：继续下一次
    if (autoRef.current > 0) {
      timers.current.push(setTimeout(() => {
        const next = autoRef.current - 1;
        autoRef.current = next;
        setAutoLeft(next);
        if (next > 0) spin();
      }, last.total > 0 ? 1100 : 400));
    }
  }, [busy, state.last]); // eslint-disable-line react-hooks/exhaustive-deps

  // 开始自动转
  const startAuto = (n) => {
    setAutoLeft(n);
    autoRef.current = n;
    spin();
  };

  // 停下的转轴显示结果
  const grid = state.last?.grid || state.grid;
  const winCells = new Set();
  const winLines = new Set();
  if (shown && !busy) {
    for (const w of shown.wins) {
      winLines.add(w.line);
      const n = w.mult === CHERRY_ONE && w.symbols[0] === 'cherry' && w.symbols[1] !== 'cherry' ? 1
        : w.mult === CHERRY_TWO && w.symbols[2] !== 'cherry' ? 2 : 3;
      SLOT_LINES[w.line].slice(0, n).forEach((row, col) => winCells.add(`${row},${col}`));
    }
  }
  const s = state.session;
  const big = shown && shown.total >= shown.bet * BIG_MULT;
  const short = (b) => (b >= 1000 ? `${b / 1000}K` : b);

  const tags = (side) => (
    <div className={`slot-line-tags ${side}`}>
      {SLOT_LINES.map((_, l) => (
        <span key={l} className={winLines.has(l) ? 'on' : ''} style={{ '--lc': LINE_COLORS[l], top: tagTop(l, side) }} title={T('第 {n} 条线：{name}', { n: l + 1, name: T(SLOT_LINE_NAMES[l]) })}
          onMouseEnter={() => setHoverLine(l)} onMouseLeave={() => setHoverLine(null)}>{l + 1}</span>
      ))}
    </div>
  );

  return (
    <div className="casino slots">
      <div className="g-header">
        <span className="g-round">{T('{n}号机', { n: state.id })}</span>
        <span className="g-team">{T('5 条线全押 · 每线押注 = 总押注 ÷ 5')}</span>
        <span className="g-tip">{T('返还率 96.4%')}</span>
      </div>

      <div className="slot-body">
        <div className="slot-stage">
          {/* 机身 */}
          <div className={`slot-cabinet ${big && !busy ? 'jackpot' : ''}`}>
            <div className="slot-marquee">
              <span className="slot-bulbs" aria-hidden="true" />
              <span className="slot-title">{T('幸运')} <b>7</b></span>
            </div>

            <div className="slot-meters">
              <div className="slot-meter"><small>{T('余额')}</small><b>{fmt(balance)}</b></div>
              <div className="slot-meter"><small>{T('押注 · 每线')} {fmt(bet / SLOT_LINES.length)}</small><b>{fmt(bet)}</b></div>
              <div className={`slot-meter win ${winShown ? 'on' : ''}`}><small>{T('赢得')}</small><b>{busy ? '—' : fmt(winShown)}</b></div>
            </div>

            <div className="slot-window-wrap">
              {tags('left')}
              <div className="slot-window">
                {[0, 1, 2].map((c) => (
                  <div key={c} className="slot-reel">
                    {spinning[c] ? <Strip reel={c} />
                      : [0, 1, 2].map((r) => (
                        <Symbol key={`${r}-${state.last?.spinNo || 0}`} sym={grid[r][c]} land={landed[c]} win={winCells.has(`${r},${c}`)} />
                      ))}
                  </div>
                ))}
                <svg ref={linesRef} className="slot-lines" viewBox={lineBox ? `0 0 ${lineBox.w} ${lineBox.h}` : undefined} aria-hidden="true">
                  {lineBox && [...winLines].map((l) => <Payline key={`${shown.spinNo}-${l}`} line={l} size={lineBox} />)}
                  {lineBox && hoverLine != null && !winLines.has(hoverLine) && <Payline line={hoverLine} preview size={lineBox} />}
                </svg>
              </div>
              {tags('right')}
            </div>

            <div className="slot-result">
              {busy ? <span className="slot-msg">{T('转动中…')}</span>
                : shown?.total ? (
                  <div className="slot-wins">
                    {shown.wins.map((w) => (
                      <span key={w.line} className="slot-win-chip" style={{ '--lc': LINE_COLORS[w.line] }}>
                        <i>{w.line + 1}</i>{w.symbols.map((x) => SLOT_SYMBOLS[x].label).join(' ')} ×{w.mult}<b>+{fmt(w.amount)}</b>
                      </span>
                    ))}
                  </div>
                )
                  : <span className="slot-msg">{T(shown ? '没有中奖，再来一次！' : '选好押注，点“转动”')}</span>}
            </div>
          </div>

          {/* 操作台 */}
          <div className="slot-deck">
            <div className="slot-ctl">
              <small>{T('押注')}</small>
              <div className="slot-bets">
                {state.bets.map((b) => (
                  <button key={b} type="button" className={b === bet ? 'on' : ''} disabled={busy || autoLeft > 0}
                    onClick={() => { sfx.play('click'); setBet(b); }}>{short(b)}</button>
                ))}
              </div>
            </div>
            <button type="button" className={`slot-spin ${busy ? 'busy' : ''}`} disabled={busy || autoLeft > 0} onClick={spin}
              title={T('也可以按空格键')}>
              {busy ? '…' : T('转动')}
            </button>
            <div className="slot-ctl">
              <small>{autoLeft > 0 ? T('自动转 · 剩 {n} 次', { n: autoLeft }) : T('自动转')}</small>
              <div className="slot-auto">
                {autoLeft > 0
                  ? <button type="button" className="stop" onClick={() => setAutoLeft(0)}>{T('停止')}</button>
                  : [10, 25, 50].map((n) => <button key={n} type="button" disabled={busy} onClick={() => startAuto(n)}>{T('{n} 次', { n })}</button>)}
              </div>
            </div>
          </div>
        </div>

        {/* 右侧：赔付表、统计、记录 */}
        <div className="slot-side">
          <div className="slot-panel">
            <div className="slot-panel-title">{T('中奖线')} <small>{T('5 条线全押，每条线单独算')}</small></div>
            <LineMap winLines={winLines} onHover={setHoverLine} />
          </div>
          <div className="slot-panel">
            <div className="slot-panel-title">{T('赔付表')} <small>{T('每条线押注的倍数')}</small></div>
            {Object.entries(SLOT_PAYS).map(([k, v]) => (
              <div key={k} className="pay-line">
                <span className="pay-syms">{[0, 1, 2].map((i) => <Symbol key={i} sym={k} mini />)}</span><b>×{v}</b>
              </div>
            ))}
            <div className="pay-line"><span className="pay-syms"><Symbol sym="cherry" mini /><Symbol sym="cherry" mini /><i>{T('任意')}</i></span><b>×{CHERRY_TWO}</b></div>
            <div className="pay-line"><span className="pay-syms"><Symbol sym="cherry" mini /><i>{T('任意')}</i><i>{T('任意')}</i></span><b>×{CHERRY_ONE}</b></div>
            <p className="pay-note">{T('每条线从最左边开始连续相同才算，5 条线的奖金相加。')}</p>
          </div>
          <div className="slot-panel">
            <div className="slot-panel-title">{T('本次游戏')}</div>
            <div className="slot-stats">
              <div><small>{T('转动')}</small><b>{s.spins}</b></div>
              <div><small>{T('净输赢')}</small><b className={s.won - s.bet >= 0 ? 'gain' : 'loss'}>{signed(s.won - s.bet)}</b></div>
              <div><small>{T('总押注')}</small><b>{fmt(s.bet)}</b></div>
              <div><small>{T('总赢得')}</small><b>{fmt(s.won)}</b></div>
              <div><small>{T('单次最高')}</small><b>{fmt(s.biggest)}</b></div>
            </div>
          </div>
          <div className="slot-panel">
            <div className="slot-panel-title">{T('最近记录')}</div>
            {state.history.length === 0 && <p className="pay-note">{T('还没有转过')}</p>}
            {state.history.map((h) => (
              <div key={h.spinNo} className="pay-row"><span>{T('第 {n} 次 · 押 {bet}', { n: h.spinNo, bet: fmt(h.bet) })}</span><b className={h.total ? 'gain' : ''}>{h.total ? `+${fmt(h.total)}` : '—'}</b></div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
