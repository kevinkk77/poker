/**
 * @file 双扣牌桌界面（布局、样式沿用掼蛋：对家在上、上家在左、下家在右，底部是我的手牌）
 *
 * 和掼蛋的区别：不打级、不进贡；顶部显示两队本局抓到的分和这一轮桌上的分，
 * 每个玩家旁边显示自己抓到的分；结算画面显示名次、抓分和倍数。
 * 前端用共享规则（shared/doukou-rules.js）实时判断选中的牌能不能出、是什么牌型，以及“提示”；最终以服务端判定为准。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store.jsx';
import { useMoney } from '../money.jsx';
import { BotTag, Card, Countdown } from '../components/common.jsx';
import SeatAvatar from '../components/SeatAvatar.jsx';
import { sfx } from '../sound.js';
import NextRound from '../components/NextRound.jsx';
import { dkChoose, dkFindPlays, dkDescribe } from '../../../shared/doukou-rules.js';
import { useAutoHint } from '../useAutoHint.js';
import { T } from '../i18n.js';

/** 名次文字，下标为名次（1~4） */
const PLACE = ['', T('头游'), T('二游'), T('三游'), T('末游')];
/** 队伍名：0=红队（座位 1、3 号，即下标 0、2），1=蓝队 */
const TEAM = [T('红队'), T('蓝队')];
/** 结算方式 */
const KIND = { double: T('双扣'), first_third: T('头游 + 三游'), points: T('头游 + 末游，比抓分'), draw: T('头游 + 末游，抓分打平') };

/** 某玩家本轮最近一次操作：出的牌（迷你牌 + 牌型名）或“不出” */
function PlayedCards({ action }) {
  if (!action) return null;
  if (action.type === 'pass') return <div className="g-pass">{T('不出')}</div>;
  return (
    <div className="g-played">
      <div className="g-played-cards">
        {action.cards.map((c) => <Card key={c.id} card={c} mini />)}
      </div>
      <span className="g-played-desc">{T(action.desc)}</span>
    </div>
  );
}

/** 其他玩家（对家、上家、下家）的信息框 */
function Opponent({ s, seat, state, where }) {
  const { send } = useStore();
  if (!s) {
    return state.canBots ? (
      <button type="button" className={`g-opp g-${where} empty add-bot`} onClick={() => send('table:fillBots')}>
        {T('等待玩家加入…')}<b>{T('🤖 机器人坐满')}</b>
      </button>
    ) : <div className={`g-opp g-${where} empty`}>{T('等待玩家加入…')}</div>;
  }
  const isTurn = state.phase === 'playing' && state.turn === seat;
  const isPartner = state.mySeat >= 0 && (state.mySeat + 2) % 4 === seat;
  return (
    <div className={`g-opp g-${where} ${isTurn ? 'turn' : ''}`}>
      <div className="g-opp-head">
        <SeatAvatar seat={s} size={46} />
        <div className="g-opp-info">
          <div className="g-opp-name">
            <span className={`team-dot t${s.team}`} />{s.name}{isPartner && <em className="partner">{T('对家')}</em>}
            {s.bot && <BotTag onRemove={state.phase === 'waiting' ? () => send('table:removeBot', { seat }) : null} />}
          </div>
          {state.phase === 'waiting'
            ? <div className={`ready-tag ${s.ready ? 'ok' : ''}`}>{T(s.ready ? '已准备' : '未准备')}</div>
            : (
              <div className="g-count">
                {s.finished ? <b className="place">{PLACE[s.finished]}</b> : <>🂠 <b className={s.cardCount <= 10 ? 'warn' : ''}>{s.cardCount}</b> {T('张')}</>}
                {s.points > 0 && <em className="dk-pts">{T('{n} 分', { n: s.points })}</em>}
                {(!s.online || state.auto?.[seat]) && <em className="offline">{T('托管中')}</em>}
              </div>
            )}
        </div>
        {isTurn && <Countdown deadline={state.deadline} total={30000} compact />}
      </div>
      <PlayedCards action={s.lastAction} />
    </div>
  );
}

/** 双扣牌桌主组件 */
export default function DoukouTable({ state }) {
  const { send } = useStore();
  const { signed } = useMoney();
  const [selected, setSelected] = useState(new Set());
  const [hintIdx, setHintIdx] = useState(0);
  const drag = useRef(null); // 拖动连选：null=未拖动，true=拖过的牌设为选中，false=设为未选中
  const me = state.mySeat;
  const myTurn = state.phase === 'playing' && state.turn === me;
  const lastPlay = state.lastPlay?.play || null;

  // 手牌变化时清理已不在手里的选中牌
  useEffect(() => {
    const ids = new Set(state.hand.map((c) => c.id));
    setSelected((sel) => new Set([...sel].filter((id) => ids.has(id))));
  }, [state.hand]);
  useEffect(() => { setHintIdx(0); }, [state.turn, state.lastPlay]);
  // 轮到我出牌时自动选好最优的一手，直接点“出牌”即可
  useAutoHint({ myTurn, state, find: () => dkFindPlays(state.hand, lastPlay), setSelected, setHintIdx });
  useEffect(() => {
    const up = () => { drag.current = null; };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => { window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
  }, []);

  const selectedCards = state.hand.filter((c) => selected.has(c.id));
  const interp = useMemo(() => (selectedCards.length ? dkChoose(selectedCards, lastPlay) : null), [selectedCards, lastPlay]);

  const toggle = (id, value) => {
    setSelected((sel) => {
      const next = new Set(sel);
      const on = value ?? !next.has(id);
      if (on) next.add(id); else next.delete(id);
      return next;
    });
  };
  const startDrag = (c) => {
    const value = !selected.has(c.id);
    drag.current = value;
    toggle(c.id, value);
    sfx.play('click');
  };
  const dragOver = (c) => {
    if (drag.current === null) return;
    if (selected.has(c.id) !== drag.current) sfx.play('click');
    toggle(c.id, drag.current);
  };

  const play = async () => {
    const res = await send('table:action', { type: 'play', cardIds: [...selected] });
    if (res?.ok) setSelected(new Set());
  };
  const pass = async () => {
    const res = await send('table:action', { type: 'pass' });
    if (res?.ok) setSelected(new Set());
  };
  /** 提示：从小到大轮流选中能出的牌 */
  const hint = () => {
    sfx.play('click');
    const plays = dkFindPlays(state.hand, lastPlay);
    if (!plays.length) { setSelected(new Set()); return; }
    const p = plays[hintIdx % plays.length];
    setSelected(new Set(p.cards.map((c) => c.id)));
    setHintIdx(hintIdx + 1);
  };

  const seatAt = (offset) => (me + offset + 4) % 4;
  const mine = state.seats[me];
  const myTeam = me % 2;
  const r = state.result;
  const playing = state.phase === 'playing';
  // 结算画面显示最终抓分（含末游剩下的分），出牌中显示实时抓分
  const teamPoints = state.phase === 'handEnd' && r ? r.teamPoints : state.teamPoints;

  return (
    <div className="guandan doukou">
      {/* 顶部：两队抓分、这一轮桌上的分、局数 */}
      <div className="g-header">
        {[0, 1].map((t) => (
          <span key={t} className={`g-team t${t}`}>
            {TEAM[t]}{t === myTeam ? T('（我方）') : ''} {T('抓分')} <b>{teamPoints[t]}</b>
          </span>
        ))}
        {playing && <span className="g-level">{T('本轮桌上')} <b>{state.trickPoints}</b> {T('分')}</span>}
        {state.handNo > 0 && <span className="g-round">{T('第 {n} 局', { n: state.handNo })}</span>}
        <span className="g-tip">{T('5、10、K 是分；双扣 3 倍')}</span>
      </div>

      <div className="g-board">
        <Opponent s={state.seats[seatAt(2)]} seat={seatAt(2)} state={state} where="top" />
        <Opponent s={state.seats[seatAt(3)]} seat={seatAt(3)} state={state} where="left" />
        <Opponent s={state.seats[seatAt(1)]} seat={seatAt(1)} state={state} where="right" />

        <div className="g-center">
          {state.phase === 'waiting' && (
            <div className="g-wait">
              <p>{T('四人全部准备后开始（{n}/4 人）', { n: state.seats.filter(Boolean).length })}</p>
              <p className="sub">{T('你和对家一队，座位 1、3 为红队，2、4 为蓝队；')}{T(state.canBots ? '人不够可以点空位，让机器人坐满开局（人机对战不结算趣豆）' : '等其他玩家入座')}</p>
              <button type="button" className={mine?.ready ? 'btn-ghost dark btn-lg' : 'btn-primary btn-lg'} onClick={() => send('table:ready')}>
                {T(mine?.ready ? '取消准备' : '准 备')}
              </button>
            </div>
          )}
          {state.phase === 'handEnd' && r && (
            <div className="g-result">
              <h3>{r.team === null ? T('平局') : `${T('{team}获胜', { team: TEAM[r.team] })}${r.team === myTeam ? ' 🎉' : ''}`}</h3>
              <p>
                {KIND[r.kind]}{r.multiple ? ` · ${T('{n} 倍', { n: r.multiple })}` : ''} · {T('抓分')} {TEAM[0]} {r.teamPoints[0]} : {r.teamPoints[1]} {TEAM[1]}
                {r.leftPoints > 0 && <><br /><small>{T('末游 {name} 手里剩 {n} 分，算给对方', { name: state.seats[r.leftSeat]?.name, n: r.leftPoints })}</small></>}
              </p>
              <ol>
                {r.finishOrder.map((seat, k) => (
                  <li key={seat}>
                    <span className={`team-dot t${seat % 2}`} />{PLACE[k + 1]}：{state.seats[seat]?.name}
                    {r.seatPoints[seat] > 0 && <small> · {T('{n} 分', { n: r.seatPoints[seat] })}</small>}
                    {' '}<b className={r.delta[seat] > 0 ? 'gain' : r.delta[seat] < 0 ? 'loss' : ''}>{signed(r.delta[seat])}</b>
                  </li>
                ))}
              </ol>
              <NextRound state={state} />
            </div>
          )}
        </div>

        <div className="g-me-played">
          <PlayedCards action={mine?.lastAction} />
        </div>
      </div>

      <div className={`g-me ${myTurn ? 'turn' : ''}`}>
        <div className="g-controls">
          {myTurn && (
            <>
              <Countdown deadline={state.deadline} total={30000} compact />
              <button type="button" className="act fold" disabled={!state.lastPlay} onClick={pass}>{T('不出')}</button>
              <button type="button" className="act check" onClick={hint}>{T('提示')}</button>
              <button type="button" className="act check" onClick={() => setSelected(new Set())}>{T('重选')}</button>
              <button type="button" className="act raise" disabled={!interp} onClick={play}>
                {T('出牌')}{interp ? T('（{x}）', { x: T(dkDescribe(interp)) }) : ''}
              </button>
            </>
          )}
          {playing && !myTurn && mine && !mine.finished && <span className="g-waiting">{T('等待 {name} 出牌…', { name: state.seats[state.turn]?.name })}</span>}
          {mine?.finished > 0 && playing && <span className="g-waiting">{T('你已{place}，等待本局结束', { place: PLACE[mine.finished] })}</span>}
        </div>
        <div className="g-hand" onDragStart={(e) => e.preventDefault()}>
          {state.hand.map((c, k) => (
            <Card
              key={c.id}
              card={c}
              selected={selected.has(c.id)}
              onClick={() => startDrag(c)}
              onMouseEnter={() => dragOver(c)}
              style={{ zIndex: k }}
            />
          ))}
        </div>
        <div className="g-me-name">
          {mine && <><span className={`team-dot t${mine.team}`} />{mine.name} · {T('剩 {n} 张', { n: state.hand.length })}{mine.points > 0 ? ` · ${T('抓了 {n} 分', { n: mine.points })}` : ''}</>}
        </div>
      </div>
    </div>
  );
}
