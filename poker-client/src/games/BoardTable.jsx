/**
 * @file 棋类牌桌界面：五子棋、象棋、军棋（翻棋）、围棋共用外框
 *
 * 外框：上方两位棋手（执哪一方、轮到谁、步时倒计时），中间棋盘（SVG，按屏幕大小缩放），
 * 下方操作按钮（认输、求和 / 同意和棋、围棋的停一手），结算时显示胜负和“进入下一局”。
 *
 * 棋盘：
 *   - 五子棋 / 围棋：点交叉点落子，最后一手有标记；
 *   - 象棋：点自己的棋子选中，能走的位置出现小圆点，再点目标；执黑的一方棋盘倒过来，自己永远在下方；
 *   - 军棋：点背面朝上的棋子翻开，点自己颜色的棋子选中后再点目标。铁路画粗线，行营画圆圈。
 */
import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../store.jsx';
import { useMoney } from '../money.jsx';
import { BotTag, Countdown } from '../components/common.jsx';
import SeatAvatar from '../components/SeatAvatar.jsx';
import NextRound from '../components/NextRound.jsx';
import { confirmDialog } from '../dialog.jsx';
import { sfx } from '../sound.js';
import * as xq from '../../../shared/xiangqi-rules.js';
import * as jq from '../../../shared/junqi-rules.js';
import { T } from '../i18n.js';

/** 每种棋的提示语 */
const TIPS = {
  gomoku: T('五子棋 · 黑先 · 横竖斜连成五子获胜'),
  xiangqi: T('象棋 · 红先 · 将死或困毙对方获胜'),
  junqi: T('军棋翻棋 · 翻到的第一子定颜色 · 扛走对方军旗获胜'),
  go: T('围棋 · 19 路 · 中国规则数子 · 黑贴 7.5'),
};

/** 棋手信息 */
function PlayerCard({ s, seat, state }) {
  const { send } = useStore();
  if (!s) {
    return state.canBots ? (
      <button type="button" className="bd-player empty add-bot" onClick={() => send('table:fillBots')}>{T('等待对手…')}<b>{T('🤖 和机器人下')}</b></button>
    ) : <div className="bd-player empty">{T('等待对手加入…')}</div>;
  }
  const turn = state.phase === 'playing' && state.turn === seat;
  const canRemove = state.phase !== 'playing';
  let sideText = state.sides[s.side];
  if (state.game === 'junqi' && state.board?.colorOf?.[s.side] != null) sideText = T('{c}方', { c: T(jq.JUNQI_COLORS[state.board.colorOf[s.side]]) });
  const dot = state.game === 'gomoku' || state.game === 'go' ? (s.side === 0 ? '⚫' : '⚪')
    : state.game === 'xiangqi' ? (s.side === 0 ? '🔴' : '⚫')
      : state.board?.colorOf?.[s.side] != null ? (state.board.colorOf[s.side] === 0 ? '🟥' : '🟦') : '❔';
  return (
    <div className={`bd-player ${turn ? 'turn' : ''} ${seat === state.mySeat ? 'me' : ''}`}>
      <SeatAvatar seat={s} size={40} />
      <div className="bd-pinfo">
        <div className="bd-pname">{s.name}{seat === state.mySeat && T('（我）')}{s.bot && <BotTag onRemove={canRemove ? () => send('table:removeBot', { seat }) : null} />}</div>
        <div className="bd-pside">
          {state.phase === 'waiting'
            ? <span className={`ready-tag ${s.ready ? 'ok' : ''}`}>{T(s.ready ? '已准备' : '未准备')}</span>
            : <>{dot} {T(sideText)}{(!s.online || state.auto?.[seat]) && <em className="offline">{T('托管中')}</em>}</>}
        </div>
      </div>
      {turn && <Countdown deadline={state.deadline} total={state.turnMs} compact />}
    </div>
  );
}

// ======================================================================
// 五子棋 / 围棋：交叉点棋盘
// ======================================================================

const STAR = { 15: [3, 7, 11], 19: [3, 9, 15] };

function GridBoard({ b, myTurn, onPlay }) {
  const N = b.size;
  const G = 32; // 格距
  const pad = G;
  const W = (N - 1) * G + pad * 2;
  const pos = (k) => pad + k * G;
  const last = b.last && !b.last.pass ? b.last : null;
  const win = new Set((b.line || []).map(([x, y]) => y * N + x));
  return (
    <svg className="bd-svg" viewBox={`0 0 ${W} ${W}`}>
      <rect x="0" y="0" width={W} height={W} rx="10" fill="#e3b866" />
      {[...Array(N).keys()].map((k) => (
        <g key={k} stroke="#5b3b12" strokeWidth={k === 0 || k === N - 1 ? 2 : 1}>
          <line x1={pos(0)} y1={pos(k)} x2={pos(N - 1)} y2={pos(k)} />
          <line x1={pos(k)} y1={pos(0)} x2={pos(k)} y2={pos(N - 1)} />
        </g>
      ))}
      {STAR[N].flatMap((x) => STAR[N].map((y) => <circle key={`${x},${y}`} cx={pos(x)} cy={pos(y)} r="4" fill="#5b3b12" />))}
      {b.board.map((v, i) => {
        const x = i % N, y = Math.floor(i / N);
        if (v === -1) {
          return myTurn ? (
            <rect key={i} className="bd-hit" x={pos(x) - G / 2} y={pos(y) - G / 2} width={G} height={G} onClick={() => onPlay({ x, y })} />
          ) : null;
        }
        return (
          <g key={i}>
            <circle cx={pos(x)} cy={pos(y)} r={G * 0.45} fill={v === 0 ? 'url(#bd-black)' : 'url(#bd-white)'} stroke={v === 0 ? '#000' : '#999'} strokeWidth="1" />
            {(last && last.x === x && last.y === y) && <circle cx={pos(x)} cy={pos(y)} r="5" fill="#e11d48" />}
            {win.has(i) && <circle cx={pos(x)} cy={pos(y)} r={G * 0.47} fill="none" stroke="#e11d48" strokeWidth="3" />}
          </g>
        );
      })}
      <defs>
        <radialGradient id="bd-black" cx="35%" cy="35%"><stop offset="0" stopColor="#666" /><stop offset="1" stopColor="#111" /></radialGradient>
        <radialGradient id="bd-white" cx="35%" cy="35%"><stop offset="0" stopColor="#fff" /><stop offset="1" stopColor="#d6d6d6" /></radialGradient>
      </defs>
    </svg>
  );
}

// ======================================================================
// 象棋
// ======================================================================

function XiangqiBoard({ b, myTurn, flip, onPlay }) {
  const [sel, setSel] = useState(null);
  useEffect(() => setSel(null), [b.moves]);
  const G = 56;
  const pad = G * 0.75;
  const W = 8 * G + pad * 2, H = 9 * G + pad * 2;
  const px = (x) => pad + (flip ? 8 - x : x) * G;
  const py = (y) => pad + (flip ? 9 - y : y) * G;
  const legal = useMemo(() => (myTurn ? xq.legalMoves(b) : []), [b, myTurn]);
  const targets = new Set(legal.filter((m) => m.from === sel).map((m) => m.to));
  const mine = (p) => p && (p[0] === 'r' ? 0 : 1) === b.turn;
  const click = (i) => {
    if (!myTurn) return;
    if (sel !== null && targets.has(i)) { onPlay({ from: sel, to: i }); setSel(null); return; }
    if (mine(b.board[i])) { sfx.play('click'); setSel(i === sel ? null : i); }
  };
  const lines = [];
  for (let y = 0; y < 10; y++) lines.push(<line key={`h${y}`} x1={px(0)} y1={py(y)} x2={px(8)} y2={py(y)} />);
  for (let x = 0; x < 9; x++) {
    if (x === 0 || x === 8) lines.push(<line key={`v${x}`} x1={px(x)} y1={py(0)} x2={px(x)} y2={py(9)} />);
    else {
      lines.push(<line key={`v${x}a`} x1={px(x)} y1={py(0)} x2={px(x)} y2={py(4)} />);
      lines.push(<line key={`v${x}b`} x1={px(x)} y1={py(5)} x2={px(x)} y2={py(9)} />);
    }
  }
  for (const [y0, y1] of [[0, 2], [7, 9]]) {
    lines.push(<line key={`p${y0}a`} x1={px(3)} y1={py(y0)} x2={px(5)} y2={py(y1)} />);
    lines.push(<line key={`p${y0}b`} x1={px(5)} y1={py(y0)} x2={px(3)} y2={py(y1)} />);
  }
  const last = b.last;
  return (
    <svg className="bd-svg" viewBox={`0 0 ${W} ${H}`}>
      <rect x="0" y="0" width={W} height={H} rx="10" fill="#eec88a" />
      <g stroke="#6b4310" strokeWidth="1.5">{lines}</g>
      <rect x={px(0)} y={Math.min(py(4), py(5))} width={8 * G} height={G} fill="#eec88a" />
      <text x={W / 2} y={(py(4) + py(5)) / 2 + 9} textAnchor="middle" fontSize="26" fill="#8a5a1a" letterSpacing="40">{T('楚河　　汉界')}</text>
      {last && [last.from, last.to].map((i) => (
        <rect key={`l${i}`} x={px(i % 9) - G * 0.46} y={py(Math.floor(i / 9)) - G * 0.46} width={G * 0.92} height={G * 0.92} fill="none" stroke="#2563eb" strokeWidth="2" strokeDasharray="6 4" />
      ))}
      {b.board.map((p, i) => {
        const x = i % 9, y = Math.floor(i / 9);
        const cx = px(x), cy = py(y);
        if (!p) {
          return (
            <g key={i} onClick={() => click(i)} className={targets.has(i) ? 'bd-click' : ''}>
              <rect x={cx - G / 2} y={cy - G / 2} width={G} height={G} fill="transparent" />
              {targets.has(i) && <circle cx={cx} cy={cy} r="8" fill="#16a34a" opacity=".8" />}
            </g>
          );
        }
        const side = p[0] === 'r' ? 0 : 1;
        const name = xq.XQ_NAMES[p[1]][side];
        const check = b.check && p[1] === 'K' && side === b.turn;
        return (
          <g key={i} onClick={() => click(i)} className={mine(p) && myTurn ? 'bd-click' : ''}>
            <circle cx={cx} cy={cy} r={G * 0.43} fill="#fdf3dc" stroke={check ? '#e11d48' : sel === i ? '#16a34a' : '#8a5a1a'} strokeWidth={sel === i || check ? 4 : 2} />
            <circle cx={cx} cy={cy} r={G * 0.35} fill="none" stroke={side === 0 ? '#c0262d' : '#222'} strokeWidth="1.5" />
            <text x={cx} y={cy + 9} textAnchor="middle" fontSize="26" fontWeight="700" fill={side === 0 ? '#c0262d' : '#222'}>{name}</text>
            {targets.has(i) && <circle cx={cx} cy={cy} r={G * 0.46} fill="none" stroke="#e11d48" strokeWidth="3" />}
          </g>
        );
      })}
    </svg>
  );
}

// ======================================================================
// 军棋（翻棋）
// ======================================================================

const JQ_SHORT = { 10: T('司令'), 9: T('军长'), 8: T('师长'), 7: T('旅长'), 6: T('团长'), 5: T('营长'), 4: T('连长'), 3: T('排长'), 2: T('工兵'), B: T('炸弹'), M: T('地雷'), F: T('军旗') };
const JQ_FILL = ['#fde2e2', '#dbeafe'];
const JQ_INK = ['#c0262d', '#1d4ed8'];

function JunqiBoard({ b, myTurn, onPlay }) {
  const [sel, setSel] = useState(null);
  useEffect(() => setSel(null), [b.moves]);
  const CW = 96, CH = 50, GAP = 46, pad = 34;
  const W = 4 * CW + pad * 2, H = 11 * CH + GAP + pad * 2;
  const px = (c) => pad + c * CW;
  const py = (r) => pad + r * CH + (r >= 6 ? GAP : 0);
  const myColor = b.colorOf[b.turn];
  const legal = useMemo(() => (myTurn ? jq.legalMoves(b) : []), [b, myTurn]);
  const targets = new Set(legal.filter((m) => m.type === 'move' && m.from === sel).map((m) => m.to));
  const click = (i) => {
    if (!myTurn) return;
    const p = b.board[i];
    if (sel !== null && targets.has(i)) { onPlay({ type: 'move', from: sel, to: i }); setSel(null); return; }
    if (p && !p.up) { onPlay({ type: 'flip', at: i }); setSel(null); return; }
    if (p && p.up && p.c === myColor && legal.some((m) => m.from === i)) { sfx.play('click'); setSel(i === sel ? null : i); }
  };
  // 路线：公路细线、铁路粗线
  const roads = [], rails = [];
  for (let i = 0; i < 60; i++) {
    for (const j of jq.roadNeighbors(i)) {
      if (j < i) continue;
      const [r1, c1] = [Math.floor(i / 5), i % 5], [r2, c2] = [Math.floor(j / 5), j % 5];
      const line = <line key={`${i}-${j}`} x1={px(c1)} y1={py(r1)} x2={px(c2)} y2={py(r2)} />;
      const rail = jq.onRail(i) && jq.onRail(j) && (r1 === r2 ? [1, 5, 6, 10].includes(r1) : c1 === c2 && (c1 === 0 || c1 === 4 || (c1 === 2 && Math.min(r1, r2) === 5)));
      (rail ? rails : roads).push(line);
    }
  }
  const last = b.last;
  const lastSet = new Set(last ? (last.type === 'flip' ? [last.at] : [last.from, last.to]) : []);
  return (
    <svg className="bd-svg" viewBox={`0 0 ${W} ${H}`}>
      <rect x="0" y="0" width={W} height={H} rx="10" fill="#d9e7c4" />
      <rect x={pad - 20} y={py(5) + CH / 2 - 4} width={4 * CW + 40} height={GAP - CH / 2 + 8 + CH / 2} fill="#b9d29a" opacity=".7" />
      <text x={W / 2} y={(py(5) + py(6)) / 2 + 7} textAnchor="middle" fontSize="18" fill="#4d6b2a">{T('山　界')}</text>
      <g stroke="#7a8f5e" strokeWidth="1.5">{roads}</g>
      <g stroke="#3f3f46" strokeWidth="5" strokeDasharray="12 5">{rails}</g>
      {[...Array(60).keys()].filter(jq.isCamp).map((i) => (
        <circle key={`c${i}`} cx={px(i % 5)} cy={py(Math.floor(i / 5))} r="21" fill="#f5f9ee" stroke="#7a8f5e" strokeWidth="2" />
      ))}
      {b.board.map((p, i) => {
        const r = Math.floor(i / 5), c = i % 5;
        const cx = px(c), cy = py(r);
        const hit = <rect x={cx - CW / 2} y={cy - CH / 2} width={CW} height={CH} fill="transparent" />;
        if (!p) {
          return (
            <g key={i} onClick={() => click(i)} className={targets.has(i) ? 'bd-click' : ''}>
              {hit}
              {targets.has(i) && <circle cx={cx} cy={cy} r="8" fill="#16a34a" opacity=".85" />}
            </g>
          );
        }
        const w = 72, h = 34;
        const selected = sel === i;
        return (
          <g key={i} onClick={() => click(i)} className={myTurn && (!p.up || p.c === myColor) ? 'bd-click' : ''}>
            {hit}
            <rect x={cx - w / 2} y={cy - h / 2} width={w} height={h} rx="6"
              fill={p.up ? JQ_FILL[p.c] : '#8b5a2b'} stroke={selected ? '#16a34a' : lastSet.has(i) ? '#f59e0b' : p.up ? JQ_INK[p.c] : '#5b3a1a'} strokeWidth={selected || lastSet.has(i) ? 4 : 2} />
            {p.up
              ? <text x={cx} y={cy + 7} textAnchor="middle" fontSize="20" fontWeight="700" fill={JQ_INK[p.c]}>{JQ_SHORT[p.k]}</text>
              : <text x={cx} y={cy + 6} textAnchor="middle" fontSize="16" fill="#e9c99a">★</text>}
            {targets.has(i) && <rect x={cx - w / 2 - 3} y={cy - h / 2 - 3} width={w + 6} height={h + 6} rx="8" fill="none" stroke="#e11d48" strokeWidth="3" />}
          </g>
        );
      })}
    </svg>
  );
}

/** 军棋：双方阵亡的棋子 */
function JunqiDead({ b }) {
  if (!b.dead[0].length && !b.dead[1].length) return null;
  return (
    <div className="bd-dead">
      {[0, 1].map((c) => b.dead[c].length > 0 && (
        <span key={c} style={{ color: JQ_INK[c] }}>{T('{c}方阵亡：', { c: T(jq.JUNQI_COLORS[c]) })}{b.dead[c].map((k) => JQ_SHORT[k]).join(' ')}</span>
      ))}
    </div>
  );
}

// ======================================================================
// 外框
// ======================================================================

export default function BoardTable({ state }) {
  const { send } = useStore();
  const { signed } = useMoney();
  const me = state.mySeat;
  const mine = state.seats[me];
  const b = state.board;
  const playing = state.phase === 'playing';
  const myTurn = playing && state.turn === me;
  const opp = me >= 0 ? 1 - me : 1;
  const r = state.result;

  // 每走一步响一下
  const moves = b?.moves || 0;
  useEffect(() => { if (moves) sfx.play('click'); }, [moves]);

  const play = (move) => send('table:action', { type: 'move', move });
  const offered = state.drawOffer;

  let boardView = null;
  if (b) {
    if (state.game === 'gomoku' || state.game === 'go') boardView = <GridBoard b={b} myTurn={myTurn} onPlay={play} />;
    else if (state.game === 'xiangqi') boardView = <XiangqiBoard b={b} myTurn={myTurn} flip={state.mySide === 1} onPlay={play} />;
    else if (state.game === 'junqi') boardView = <JunqiBoard b={b} myTurn={myTurn} onPlay={play} />;
  }

  return (
    <div className={`boardgame bd-${state.game}`}>
      <div className="g-header">
        {state.gameNo > 0 && <span className="g-round">{T('第 {n} 局', { n: state.gameNo })}</span>}
        <span className="g-team">{T('每局输赢')} <b>{state.stake}</b> {T('趣豆')}</span>
        {state.game === 'go' && b && <span className="g-team">{T('提子：黑 {a} · 白 {b}', { a: b.captures[0], b: b.captures[1] })}</span>}
        {b && <span className="g-team">{T('第 {n} 手', { n: b.moves })}</span>}
        <span className="g-tip">{TIPS[state.game]}</span>
      </div>

      <div className="bd-main">
        <div className="bd-side">
          <PlayerCard s={state.seats[opp]} seat={opp} state={state} />
          <div className="bd-vs">VS</div>
          {me >= 0 && <PlayerCard s={mine} seat={me} state={state} />}
          {state.game === 'junqi' && b && <JunqiDead b={b} />}
        </div>

        <div className="bd-board-wrap">
          {boardView || (
            <div className="bd-empty">
              <div className="bd-empty-icon">{{ gomoku: '⚫⚪', xiangqi: '🔴⚫', junqi: '🟥🟦', go: '⚫⚪' }[state.game]}</div>
              <p>{T('两人都准备后开始（{n}/2 人）', { n: state.seats.filter(Boolean).length })}</p>
              {state.phase === 'waiting' && mine && (
                <button type="button" className={mine.ready ? 'btn-ghost dark btn-lg' : 'btn-primary btn-lg'} onClick={() => send('table:ready')}>
                  {T(mine.ready ? '取消准备' : '准 备')}
                </button>
              )}
            </div>
          )}

          {state.phase === 'gameEnd' && r && (
            <div className="g-result bd-result">
              <h3>{r.winSeat === null ? T('和棋') : r.winSeat === me ? T('🎉 你赢了！') : me >= 0 ? T('你输了') : T('{name} 获胜', { name: state.seats[r.winSeat]?.name })}</h3>
              <p>{T(r.reason)}</p>
              <ol>
                {state.seats.map((s, i) => s && (
                  <li key={i}>{s.name}：<b className={r.delta[i] >= 0 ? 'gain' : 'loss'}>{signed(r.delta[i])}</b></li>
                ))}
              </ol>
              <NextRound state={state} />
            </div>
          )}
        </div>
      </div>

      <div className={`g-me bd-controls ${myTurn ? 'turn' : ''}`}>
        {playing && me >= 0 && (
          <>
            <span className="g-waiting">
              {myTurn ? T({ gomoku: '轮到你落子', go: '轮到你落子', xiangqi: '轮到你走棋：点棋子再点目标', junqi: '轮到你：点背面的棋子翻开，或点自己的棋子再点目标' }[state.game])
                : T('等待 {name} …', { name: state.seats[opp]?.name || T('对手') })}
            </span>
            {state.game === 'go' && myTurn && (
              <button type="button" className="act check" onClick={() => play({ pass: true })} title={T('双方连续停一手时对局结束，开始数子')}>{T('停一手')}</button>
            )}
            {offered === opp && (
              <button type="button" className="act raise" onClick={() => send('table:action', { type: 'draw' })}>{T('同意和棋')}</button>
            )}
            {offered === null && (
              <button type="button" className="act check" onClick={() => send('table:action', { type: 'draw' })}>{T('求和')}</button>
            )}
            {offered === me && <span className="g-waiting">{T('已提出和棋，等待对方回应')}</span>}
            <button type="button" className="act fold" onClick={async () => {
              const ok = await confirmDialog({ icon: '🏳️', title: '确定认输吗？', message: state.practice ? '' : T('将输掉 {n} 趣豆。', { n: state.stake }), okText: '认输', danger: true });
              if (ok) send('table:action', { type: 'resign' });
            }}>{T('认输')}</button>
          </>
        )}
      </div>
    </div>
  );
}
