/**
 * @file 牛牛牌桌界面（看牌抢庄）
 *
 * 用德州的椭圆牌桌布局：6 个座位绕桌一圈，自己总在正下方。
 * 流程：准备 → 抢庄（看 4 张，选不抢 / 1~4 倍）→ 闲家下注（1~5 倍）→ 亮牌结算 → 进入下一局。
 * 亮牌后每家的牌按“凑成 10 的 3 张 + 剩下 2 张”分开摆，旁边显示牌型和倍数。
 */
import { useStore } from '../store.jsx';
import { useMoney } from '../money.jsx';
import { BotTag, Card, Countdown } from '../components/common.jsx';
import SeatAvatar from '../components/SeatAvatar.jsx';
import NextRound from '../components/NextRound.jsx';
import { T, dealerTag } from '../i18n.js';

/** 座位位置（相对我：0 = 我在正下方，然后顺时针），同德州 */
const POS = [
  { left: 50, top: 86 },
  { left: 9, top: 68 },
  { left: 9, top: 26 },
  { left: 50, top: 14 },
  { left: 91, top: 26 },
  { left: 91, top: 68 },
];
const PHASE_NAME = { waiting: T('等待开局'), grab: T('看牌抢庄'), bet: T('闲家下注'), handEnd: T('亮牌结算') };

/** 一家的 5 张牌：亮牌后把凑成 10 的 3 张和剩下 2 张分开 */
function NiuCards({ cards, evalInfo, count, small = true }) {
  if (!cards) return <div className="nn-cards">{Array.from({ length: count }, (_, k) => <Card key={k} faceDown small={small} />)}</div>;
  const pick = evalInfo?.pick;
  const order = pick ? [...pick, ...[0, 1, 2, 3, 4].filter((k) => !pick.includes(k))] : cards.map((_, k) => k);
  return (
    <div className={`nn-cards ${pick ? 'split' : ''}`}>
      {order.map((k, n) => <Card key={cards[k]?.id ?? k} card={cards[k]} small={small} style={pick && n === 3 ? { marginLeft: 10 } : undefined} />)}
    </div>
  );
}

/** 一个座位 */
function Seat({ s, seat, pos, state }) {
  const { send } = useStore();
  const { signed } = useMoney();
  const isMe = seat === state.mySeat;
  const banker = state.banker === seat && state.phase !== 'waiting';
  const ended = state.phase === 'handEnd' && state.result;
  const choosing = (state.phase === 'grab' && s.grab == null) || (state.phase === 'bet' && !banker && s.bet == null);
  let tag = null;
  if (state.phase === 'waiting') tag = <div className={`ready-tag ${s.ready ? 'ok' : ''}`}>{T(s.ready ? '已准备' : '未准备')}</div>;
  else if (!s.inHand) tag = <div className="h-action">{T('旁观')}</div>;
  else if (state.phase === 'grab') tag = s.grab != null && <div className="h-action">{s.grab ? T('抢 {n} 倍', { n: s.grab }) : T('不抢')}</div>;
  else if (!banker && s.bet != null) tag = <div className="h-action">{T('下注')} ×{s.bet}</div>;
  return (
    <div className={`h-seat nn-seat ${isMe ? 'me' : ''} ${ended && s.delta > 0 ? 'winner' : ''} ${choosing && s.inHand ? 'turn' : ''}`}
      style={{ left: `${pos.left}%`, top: `${pos.top}%` }}>
      {/* 我的牌显示在下方操作栏上，这里不重复 */}
      {!isMe && s.inHand && <NiuCards cards={s.cards} evalInfo={s.eval} count={5} />}
      <div className="h-player">
        <SeatAvatar seat={s} size={44} />
        <div className="h-info">
          <div className="h-name">{s.name}{!s.online && <em>{T('（离线）')}</em>}</div>
          {s.bot && state.mySeat >= 0 && (state.phase === 'waiting' || state.phase === 'handEnd') && <BotTag onRemove={() => send('table:removeBot', { seat })} />}
        </div>
        {banker && <span className="dealer-btn nn-banker" title={T('庄家')}>{dealerTag()}</span>}
      </div>
      {tag}
      {ended && s.eval && (
        <div className="nn-res">
          <span className={`nn-type t${s.eval.type}`}>{T(s.eval.name)}{s.eval.mult > 1 ? ` ×${s.eval.mult}` : ''}</span>
          {s.delta != null && <b className={s.delta < 0 ? 'neg' : ''}>{signed(s.delta)}</b>}
        </div>
      )}
    </div>
  );
}

/** 底部：我的牌 + 抢庄 / 下注按钮 */
function MyBar({ state }) {
  const { send } = useStore();
  const { fmt, signed } = useMoney();
  const me = state.seats[state.mySeat];
  if (!me) return <div className="h-actionbar idle">{T('旁观中')}</div>;
  const iBanker = state.banker === state.mySeat;
  const act = (type, value) => send('table:action', { type, value });
  let controls;
  if (state.phase === 'waiting') {
    const n = state.seats.filter(Boolean).length;
    controls = (
      <>
        <span className="g-waiting">{T(n < 2 ? (state.canBots ? '等其他玩家入座，或点空位让机器人坐满' : '等其他玩家入座（2 人起）') : '在座的都准备后开局（至少 2 人准备，10 秒后开）')}</span>
        <button type="button" className={me.ready ? 'act fold' : 'act call'} onClick={() => send('table:ready')}>{T(me.ready ? '取消准备' : '准 备')}</button>
      </>
    );
  } else if (!me.inHand) {
    controls = <span className="g-waiting">{T('本局旁观，下一局一起玩')}</span>;
  } else if (state.phase === 'grab') {
    controls = me.grab != null ? <span className="g-waiting">{me.grab ? T('已抢庄 {n} 倍', { n: me.grab }) : T('不抢')}{T('，等其他人…')}</span> : (
      <>
        <span className="g-waiting">{T('看牌抢庄：')}</span>
        {state.config.grab.map((v) => (
          <button key={v} type="button" className={`act ${v ? 'raise' : 'fold'}`} onClick={() => act('grab', v)}>{v ? T('抢 {n} 倍', { n: v }) : T('不抢')}</button>
        ))}
      </>
    );
  } else if (state.phase === 'bet') {
    controls = iBanker ? <span className="g-waiting">{T('你是庄家（{n} 倍），等闲家下注…', { n: state.bankerGrab })}</span>
      : me.bet != null ? <span className="g-waiting">{T('已下注')} ×{me.bet}{T('，等其他人…')}</span> : (
        <>
          <span className="g-waiting">{T('下注倍数：')}</span>
          {state.config.bet.map((v) => (
            <button key={v} type="button" className="act call" onClick={() => act('bet', v)}>×{v}</button>
          ))}
        </>
      );
  } else if (state.phase === 'handEnd' && state.result) {
    const d = me.delta;
    controls = <span className="g-waiting">{T(me.eval?.name || '')} · {T('本局')} <b className={d >= 0 ? 'gain' : 'loss'}>{signed(d ?? 0)}</b>{state.result.short ? T('（庄家不够赔，按比例赔付）') : ''}</span>;
  }
  return (
    <div className="h-actionbar nn-bar">
      {state.hand.length > 0 && (
        <div className="nn-mine">
          <NiuCards cards={state.phase === 'handEnd' ? state.hand : [...state.hand, null]} evalInfo={state.phase === 'handEnd' ? me.eval : null} count={5} small={false} />
          {state.phase !== 'handEnd' && <span className="nn-hint">{T('第 5 张亮牌时翻开 · 底分')} {fmt(state.config.base)}</span>}
        </div>
      )}
      <div className="nn-controls">
        {controls}
        {(state.phase === 'grab' || state.phase === 'bet') && <Countdown deadline={state.deadline} total={state.phase === 'grab' ? state.config.grabMs : state.config.betMs} compact />}
      </div>
    </div>
  );
}

export default function NiuniuTable({ state }) {
  const { send } = useStore();
  const { fmt } = useMoney();
  const n = state.seats.length;
  const base = state.mySeat >= 0 ? state.mySeat : 0;
  const banker = state.banker >= 0 ? state.seats[state.banker] : null;
  return (
    <div className="holdem niuniu">
      <div className="felt-wrap">
        <div className="felt">
          <div className="felt-center">
            <div className="h-phase">{PHASE_NAME[state.phase]}{state.handNo > 0 && ` · ${T('第 {n} 局', { n: state.handNo })}`} · {T('底分')} {fmt(state.config.base)}</div>
            {banker && state.phase !== 'waiting' && <div className="pot">{T('庄家')} <b>{banker.name}</b>{state.phase !== 'grab' && ` · ${T('抢庄')} ×${state.bankerGrab}`}</div>}
            {state.phase === 'waiting' && state.deadline && <div className="pot">{T('即将开局')} <Countdown deadline={state.deadline} total={10000} compact /></div>}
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
          return <Seat key={seat} s={s} seat={seat} pos={pos} state={state} />;
        })}
      </div>
      <MyBar state={state} />
    </div>
  );
}
