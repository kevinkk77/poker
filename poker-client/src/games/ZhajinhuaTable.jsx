/**
 * @file 炸金花牌桌界面
 *
 * 用德州的椭圆牌桌布局：6 个座位绕桌一圈，自己总在正下方；桌子中间是底池、单注、第几轮。
 * 每个座位显示 3 张牌（没看到的是牌背）、闷牌 / 看牌标记、本局已下注、最近操作。
 * 底部操作栏：看牌（随时）、弃牌（随时）、轮到我时跟注、加注（选档位）、比牌（选对手：点座位）。
 */
import { useEffect, useState } from 'react';
import { useStore } from '../store.jsx';
import { useMoney } from '../money.jsx';
import { BotTag, Card, Countdown } from '../components/common.jsx';
import SeatAvatar from '../components/SeatAvatar.jsx';
import NextRound from '../components/NextRound.jsx';
import { T, dealerTag } from '../i18n.js';

const POS = [
  { left: 50, top: 86 },
  { left: 9, top: 68 },
  { left: 9, top: 26 },
  { left: 50, top: 14 },
  { left: 91, top: 26 },
  { left: 91, top: 68 },
];

/** 一个座位；选比牌对手时可点 */
function Seat({ s, seat, pos, state, picking, onPick }) {
  const { send } = useStore();
  const { fmt, signed } = useMoney();
  const isMe = seat === state.mySeat;
  const r = state.result;
  const out = s.folded || s.lost;
  const pickable = picking && state.legal?.targets.includes(seat);
  const chipPos = { left: `${pos.left + (50 - pos.left) * 0.42}%`, top: `${pos.top + (48 - pos.top) * 0.45}%` };
  return (
    <>
      <div className={`h-seat zjh-seat ${state.turn === seat ? 'turn' : ''} ${out ? 'folded' : ''} ${r?.winners.includes(seat) ? 'winner' : ''} ${isMe ? 'me' : ''} ${pickable ? 'pickable' : ''}`}
        style={{ left: `${pos.left}%`, top: `${pos.top}%` }} onClick={pickable ? () => onPick(seat) : undefined}>
        {s.inHand && !isMe && (
          <div className="h-cards">
            {s.show ? s.show.cards.map((c) => <Card key={c.id} card={c} small />) : [0, 1, 2].map((k) => <Card key={k} faceDown small />)}
          </div>
        )}
        <div className="h-player">
          <SeatAvatar seat={s} size={44} />
          <div className="h-info">
            <div className="h-name">{s.name}{!s.online && <em>{T('（离线）')}</em>}</div>
            {s.bot && state.mySeat >= 0 && (state.phase === 'waiting' || state.phase === 'handEnd') && <BotTag onRemove={() => send('table:removeBot', { seat })} />}
            {s.inHand && <div className="h-stack">{T(s.seen ? '👀 看牌' : '🙈 闷牌')}</div>}
          </div>
          {state.dealer === seat && <span className="dealer-btn">{dealerTag()}</span>}
          {pickable && <span className="zjh-vs">{T('比')}</span>}
        </div>
        {state.turn === seat && <Countdown deadline={state.deadline} total={20000} />}
        {state.phase === 'waiting' && <div className={`ready-tag ${s.ready ? 'ok' : ''}`}>{T(s.ready ? '已准备' : '未准备')}</div>}
        {state.phase !== 'waiting' && !s.inHand && <div className="h-action">{T('旁观')}</div>}
        {s.inHand && s.lastAction && state.phase === 'playing' && <div className={`h-action ${s.lastAction.type === 'raise' ? 'allin' : ''}`}>{s.lastAction.text}</div>}
        {((s.show && !isMe) || (r && r.delta[seat] != null)) && (
          <div className="nn-res">
            {s.show && !isMe && <span className="nn-type">{T(s.show.name)}</span>}
            {r && r.delta[seat] != null && <b className={r.delta[seat] < 0 ? 'neg' : ''}>{signed(r.delta[seat])}</b>}
          </div>
        )}
      </div>
      {s.inHand && s.spent > 0 && state.phase === 'playing' && <div className="h-bet" style={chipPos}><span className="chip" />{fmt(s.spent)}</div>}
    </>
  );
}

/** 底部：我的牌 + 操作 */
function MyBar({ state, picking, setPicking }) {
  const { send } = useStore();
  const { fmt } = useMoney();
  const me = state.seats[state.mySeat];
  const L = state.legal;
  if (!me) return <div className="h-actionbar idle">{T('旁观中')}</div>;
  const act = (type, extra) => send('table:action', { type, ...extra });
  const live = state.phase === 'playing' && me.inHand && !me.folded && !me.lost;
  let controls;
  if (state.phase === 'waiting') {
    const n = state.seats.filter(Boolean).length;
    controls = (
      <>
        <span className="g-waiting">{T(n < 2 ? (state.canBots ? '等其他玩家入座，或点空位让机器人坐满' : '等其他玩家入座（2 人起）') : '在座的都准备后开局（至少 2 人准备，10 秒后开）')}</span>
        <button type="button" className={me.ready ? 'act fold' : 'act call'} onClick={() => send('table:ready')}>{T(me.ready ? '取消准备' : '准 备')}</button>
      </>
    );
  } else if (state.phase === 'handEnd') {
    controls = <span className="g-waiting">{T('本局结束')}</span>;
  } else if (!me.inHand) {
    controls = <span className="g-waiting">{T('本局旁观，下一局一起玩')}</span>;
  } else if (!live) {
    controls = <span className="g-waiting">{T(me.lost ? '比牌输了' : '已弃牌')}{T('，等本局结束')}</span>;
  } else if (picking) {
    controls = (
      <>
        <span className="g-waiting">{T('点一个对手的座位和他比牌（{n}）', { n: fmt(L.compareCost) })}</span>
        <button type="button" className="act fold" onClick={() => setPicking(false)}>{T('取消')}</button>
      </>
    );
  } else {
    controls = (
      <>
        {!me.seen && <button type="button" className="act check" onClick={() => act('look')}>{T('看牌')}</button>}
        <button type="button" className="act fold" onClick={() => act('fold')}>{T('弃牌')}</button>
        {L && (
          <>
            <button type="button" className="act call" disabled={!L.canCall} onClick={() => act('call')}>{T('跟注')} {fmt(L.call)}</button>
            {L.raises.map((x) => (
              <button key={x.level} type="button" className="act raise" onClick={() => act('raise', { level: x.level })}>{T('加到')} {fmt(x.cost)}</button>
            ))}
            {L.canCompare && L.targets.length > 0 && (
              <button type="button" className="act allin" onClick={() => (L.targets.length === 1 ? act('compare', { target: L.targets[0] }) : setPicking(true))}>
                {T('比牌')} {fmt(L.compareCost)}
              </button>
            )}
          </>
        )}
        {!L && <span className="g-waiting">{T('等待 {name} …', { name: state.seats[state.turn]?.name })}</span>}
      </>
    );
  }
  const mine = me.show;
  return (
    <div className="h-actionbar zjh-bar">
      {me.inHand && state.phase !== 'waiting' && (
        <div className="nn-mine">
          <div className="nn-cards">
            {mine ? mine.cards.map((c) => <Card key={c.id} card={c} />) : [0, 1, 2].map((k) => <Card key={k} faceDown />)}
          </div>
          {mine && <span className="nn-hint zjh-name">{T(mine.name)}</span>}
        </div>
      )}
      <div className="nn-controls">{controls}</div>
    </div>
  );
}

export default function ZhajinhuaTable({ state }) {
  const { send } = useStore();
  const { fmt } = useMoney();
  const [picking, setPicking] = useState(false); // 正在选比牌对手
  useEffect(() => { if (!state.legal) setPicking(false); }, [state.legal]);
  const n = state.seats.length;
  const base = state.mySeat >= 0 ? state.mySeat : 0;
  const r = state.result;
  const pick = (target) => { setPicking(false); send('table:action', { type: 'compare', target }); };
  return (
    <div className="holdem zhajinhua">
      <div className="felt-wrap">
        <div className="felt">
          <div className="felt-center">
            <div className="h-phase">
              {T('底注')} {fmt(state.config.ante)}
              {state.phase === 'playing' && ` · ${T('第 {r}/{max} 轮 · 单注 {n}（看牌 ×2）', { r: state.round, max: state.config.maxRounds, n: fmt(state.unit) })}`}
            </div>
            {state.phase !== 'waiting' && <div className="pot">{T('底池')} <b>{fmt(r ? r.pot : state.pot)}</b></div>}
            {state.phase === 'waiting' && state.deadline && <div className="pot">{T('即将开局')} <Countdown deadline={state.deadline} total={10000} compact /></div>}
            {r && (
              <div className="h-result">
                {r.winners.map((w) => <div key={w}>🏆 {state.seats[w]?.name ?? T('玩家')} {r.hands[w] ? T('（{x}）', { x: T(r.hands[w].name) }) : ''}</div>)}
                {r.showdown && <div className="sub">{T('打满 {n} 轮，系统比牌', { n: state.config.maxRounds })}</div>}
              </div>
            )}
            {state.phase === 'handEnd' && <NextRound state={state} />}
          </div>
        </div>
        {state.seats.map((s, seat) => {
          const pos = POS[(seat - base + n) % n];
          if (!s) {
            return state.canBots ? (
              <button key={seat} type="button" className="h-empty add-bot" style={{ left: `${pos.left}%`, top: `${pos.top}%` }}
                onClick={() => send('table:fillBots')}>{T('🤖 机器人坐满')}</button>
            ) : <div key={seat} className="h-empty" style={{ left: `${pos.left}%`, top: `${pos.top}%` }}>{T('空位')}</div>;
          }
          return <Seat key={seat} s={s} seat={seat} pos={pos} state={state} picking={picking} onPick={pick} />;
        })}
      </div>
      <MyBar state={state} picking={picking} setPicking={setPicking} />
    </div>
  );
}
