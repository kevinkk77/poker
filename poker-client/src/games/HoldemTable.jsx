/**
 * @file 德州扑克牌桌界面
 *
 * 组成：椭圆形绿色牌桌（公共牌、底池、结算结果）+ 6 个座位 + 底部操作栏。
 * 所有数据都来自服务端推送的 state（见 poker-server/src/games/holdem.js 的 stateFor），
 * 前端只负责显示和发送操作，不做任何规则判定。
 */
import { useEffect, useState } from 'react';
import { useStore } from '../store.jsx';
import { useMoney } from '../money.jsx';
import { BotTag, Card, Countdown } from '../components/common.jsx';
import SeatAvatar from '../components/SeatAvatar.jsx';
import { T } from '../i18n.js';

// 6 个座位在牌桌上的显示位置（相对牌桌区域的百分比）。
// 下标是“相对我的位置”：0=我（正下方），1=我的下家（左下），然后顺时针绕一圈。
// 这样无论我坐几号座位，自己总是显示在正下方。
const POS = [
  { left: 50, top: 88 },
  { left: 9, top: 66 },
  { left: 9, top: 20 },
  { left: 50, top: 4 },
  { left: 91, top: 20 },
  { left: 91, top: 66 },
];

/** 阶段的中文名 */
const PHASE_NAME = { waiting: T('等待开局'), preflop: T('翻牌前'), flop: T('翻牌'), turn: T('转牌'), river: T('河牌'), showdown: T('摊牌') };

/**
 * 一个座位：底牌、头像、昵称、筹码、庄家按钮、倒计时、最近操作、下注筹码。
 * @param {object} props
 * @param {object} props.s    座位数据
 * @param {number} props.seat 座位号
 * @param {{left:number, top:number}} props.pos 显示位置（百分比）
 * @param {object} props.state 整个牌桌状态
 */
function Seat({ s, seat, pos, state }) {
  const { send } = useStore();
  const { fmt } = useMoney();
  const isTurn = state.turn === seat;
  const isMe = seat === state.mySeat;
  const winner = state.result?.winners.find((w) => w.seat === seat);
  // 本轮下注的筹码显示在座位与牌桌中心之间（向中心靠近约 45%）
  const chipPos = { left: `${pos.left + (50 - pos.left) * 0.42}%`, top: `${pos.top + (48 - pos.top) * 0.45}%` };
  return (
    <>
      <div
        className={`h-seat ${isTurn ? 'turn' : ''} ${s.folded ? 'folded' : ''} ${winner ? 'winner' : ''} ${isMe ? 'me' : ''}`}
        style={{ left: `${pos.left}%`, top: `${pos.top}%` }}
      >
        {/* 底牌：自己或摊牌时显示牌面，其他人显示牌背；弃牌后不显示 */}
        <div className="h-cards">
          {s.cardCount > 0 && !s.folded && (s.hole
            ? s.hole.map((c) => <Card key={c.id} card={c} small />)
            : [0, 1].map((k) => <Card key={k} faceDown small />))}
        </div>
        <div className="h-player">
          <SeatAvatar seat={s} size={44} />
          <div className="h-info">
            <div className="h-name">{s.name}{!s.online && <em>{T('（离线）')}</em>}</div>
            {s.bot && state.mySeat >= 0 && <BotTag onRemove={() => send('table:removeBot', { seat })} />}
            <div className="h-stack">🪙 {fmt(s.stack)}</div>
          </div>
          {state.button === seat && <span className="dealer-btn">D</span>}
        </div>
        {isTurn && <Countdown deadline={state.deadline} total={20000} />}
        {s.lastAction && <div className={`h-action ${s.allIn ? 'allin' : ''}`}>{T(s.lastAction)}</div>}
        {s.handName && <div className="h-handname">{s.handName}</div>}
        {winner && <div className="h-win">+{fmt(winner.amount)}</div>}
      </div>
      {s.bet > 0 && <div className="h-bet" style={chipPos}><span className="chip" />{fmt(s.bet)}</div>}
    </>
  );
}

/**
 * 底部操作栏：轮到我时显示 弃牌 / 过牌或跟注 / 加注（含快捷金额与滑杆）/ 全下；
 * 没轮到我时显示当前状态的文字提示。
 * 可做的操作及金额范围来自服务端的 state.legal。
 */
function ActionBar({ state }) {
  const { send } = useStore();
  const { fmt } = useMoney();
  const legal = state.legal;
  const me = state.seats[state.mySeat];
  const [amount, setAmount] = useState(legal?.minRaiseTo || 0); // “加注到”的金额
  // 每次轮到我时，把加注金额重置为最小加注额
  useEffect(() => { if (legal) setAmount(legal.minRaiseTo); }, [legal?.minRaiseTo, state.turn]); // eslint-disable-line

  if (!legal || !me) {
    return (
      <div className="h-actionbar idle">
        {T(state.phase === 'waiting' ? (state.canBots ? '等待其他玩家加入，满 2 人自动开局（也可以点空位让机器人坐满）…' : '等待其他玩家加入，满 2 人自动开局…')
          : me?.folded ? '你已弃牌，等待本手结束' : state.phase === 'showdown' ? '本手结束' : '等待其他玩家行动…')}
      </div>
    );
  }
  /** 发送操作 */
  const act = (type, extra) => send('table:action', { type, ...extra });
  // 快捷加注：按“跟注后底池”的比例计算加注到的金额，并限制在合法范围内
  const potAfterCall = state.pot + legal.toCall;
  const preset = (f) => Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, Math.round(state.currentBet + potAfterCall * f)));
  // 筹码不够完整加注时，只显示“全下”按钮
  const allInOnly = legal.minRaiseTo >= legal.maxRaiseTo;
  return (
    <div className="h-actionbar">
      <button type="button" className="act fold" onClick={() => act('fold')}>{T('弃牌')}</button>
      {legal.canCheck
        ? <button type="button" className="act check" onClick={() => act('check')}>{T('过牌')}</button>
        : <button type="button" className="act call" onClick={() => act('call')}>{T('跟注')} {fmt(legal.toCall)}</button>}
      {legal.canRaise && !allInOnly && (
        <div className="raise-box">
          <div className="presets">
            <button type="button" onClick={() => setAmount(preset(0.5))}>{T('½池')}</button>
            <button type="button" onClick={() => setAmount(preset(0.75))}>{T('¾池')}</button>
            <button type="button" onClick={() => setAmount(preset(1))}>{T('1池')}</button>
          </div>
          <input type="range" min={legal.minRaiseTo} max={legal.maxRaiseTo} step={10} value={amount}
            onChange={(e) => setAmount(Number(e.target.value))} />
          <input type="number" className="raise-num" min={legal.minRaiseTo} max={legal.maxRaiseTo}
            step={10} value={amount}
            onChange={(e) => setAmount(Math.round(Number(e.target.value)))} />
          <button type="button" className="act raise" onClick={() => act('raise', { amount })}>
            {T(state.currentBet === 0 ? '下注' : '加注到')} {fmt(amount)}
          </button>
        </div>
      )}
      {legal.canRaise && <button type="button" className="act allin" onClick={() => act('allin')}>{T('全下')} {fmt(legal.maxRaiseTo)}</button>}
    </div>
  );
}

/** 德州牌桌主组件 */
export default function HoldemTable({ state }) {
  const { send } = useStore();
  const { fmt } = useMoney();
  const n = state.seats.length;
  const base = state.mySeat >= 0 ? state.mySeat : 0; // 以我的座位为基准旋转显示
  return (
    <div className="holdem">
      <div className="felt-wrap">
        <div className="felt">
          <div className="felt-center">
            <div className="h-phase">{PHASE_NAME[state.phase]} · {T('盲注')} {fmt(state.config.smallBlind)}/{fmt(state.config.bigBlind)}</div>
            {/* 5 个公共牌位，未发的显示虚线框 */}
            <div className="board">
              {[0, 1, 2, 3, 4].map((k) => (state.board[k]
                ? <Card key={state.board[k].id} card={state.board[k]} />
                : <div key={k} className="card card-slot" />))}
            </div>
            <div className="pot">{T('底池')} <b>{fmt(state.pot)}</b></div>
            {state.result && (
              <div className="h-result">
                {state.result.winners.map((w) => (
                  <div key={w.seat}>🏆 {T('{name} 赢得 {n}', { name: state.seats[w.seat]?.name, n: fmt(w.amount) })}{w.hand ? T('（{x}）', { x: T(w.hand) }) : ''}</div>
                ))}
              </div>
            )}
          </div>
        </div>
        {state.seats.map((s, seat) => {
          const pos = POS[(seat - base + n) % n];
          if (!s || s.left) {
            // 空位：桌上只有我一个真人时，可以叫机器人一次坐满并开局
            return !s && state.canBots ? (
              <button key={seat} type="button" className="h-empty add-bot" style={{ left: `${pos.left}%`, top: `${pos.top}%` }}
                onClick={() => send('table:fillBots')}>
                {T('🤖 机器人坐满')}
              </button>
            ) : <div key={seat} className="h-empty" style={{ left: `${pos.left}%`, top: `${pos.top}%` }}>{T('空位')}</div>;
          }
          return <Seat key={seat} s={s} seat={seat} pos={pos} state={state} />;
        })}
      </div>
      <ActionBar state={state} />
    </div>
  );
}
