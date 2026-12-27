/**
 * @file 斗地主牌桌界面
 *
 * 布局：顶部显示底牌、叫分与倍数；我在下方，下家在右，上家在左；
 * 底部是我的手牌与操作按钮（叫分阶段：不叫/1分/2分/3分；出牌阶段：不出/提示/重选/出牌）。
 * 选牌方式与掼蛋相同：点击切换，按住拖动连选。前端用共享规则实时判断能否出牌。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store.jsx';
import { useMoney } from '../money.jsx';
import { BotTag, Card, Countdown } from '../components/common.jsx';
import SeatAvatar from '../components/SeatAvatar.jsx';
import { sfx } from '../sound.js';
import NextRound from '../components/NextRound.jsx';
import { ddzChoose, ddzFindPlays, ddzDescribe } from '../../../shared/doudizhu-rules.js';
import { useAutoHint } from '../useAutoHint.js';
import { T } from '../i18n.js';

/** 某玩家最近的操作：叫分 / 出的牌 / 不出 */
function ActionView({ action }) {
  if (!action) return null;
  if (action.type === 'bid') return <div className="g-pass">{action.value ? T('{n} 分', { n: action.value }) : T('不叫')}</div>;
  if (action.type === 'pass') return <div className="g-pass">{T('不出')}</div>;
  return (
    <div className="g-played">
      <div className="g-played-cards">{action.cards.map((c) => <Card key={c.id} card={c} mini />)}</div>
      <span className="g-played-desc">{T(action.desc)}</span>
    </div>
  );
}

/**
 * 对手（上家/下家）信息框。
 * @param {'left'|'right'} props.where
 */
function Opponent({ s, seat, state, where }) {
  const { send } = useStore();
  const canAdd = state.phase === 'waiting' || state.phase === 'handEnd'; // 两局之间才能移除机器人
  if (!s) {
    // 空位：桌上只有我一个真人时，可以叫机器人一次坐满并开局
    return state.canBots ? (
      <button type="button" className={`g-opp g-${where} empty add-bot`} onClick={() => send('table:fillBots')}>
        {T('等待玩家加入…')}<b>{T('🤖 机器人坐满')}</b>
      </button>
    ) : <div className={`g-opp g-${where} empty`}>{T('等待玩家加入…')}</div>;
  }
  const isTurn = (state.phase === 'bidding' || state.phase === 'playing') && state.turn === seat;
  const isLandlord = state.landlord === seat;
  return (
    <div className={`g-opp g-${where} ${isTurn ? 'turn' : ''}`}>
      <div className="g-opp-head">
        <SeatAvatar seat={s} size={46} />
        <div className="g-opp-info">
          <div className="g-opp-name">
            {state.landlord >= 0 && <em className={`role ${isLandlord ? 'landlord' : 'farmer'}`}>{T(isLandlord ? '地主' : '农民')}</em>}
            {s.name}
            {s.bot && <BotTag onRemove={canAdd ? () => send('table:removeBot', { seat }) : null} />}
          </div>
          {state.phase === 'waiting'
            ? <div className={`ready-tag ${s.ready ? 'ok' : ''}`}>{T(s.ready ? '已准备' : '未准备')}</div>
            : (
              <div className="g-count">
                🂠 <b className={s.cardCount <= 2 ? 'warn' : ''}>{s.cardCount}</b> {T('张')}
                {s.cardCount === 1 && <em className="baodan">{T('报单')}</em>}
                {s.cardCount === 2 && <em className="baodan">{T('报双')}</em>}
                {(!s.online || state.auto?.[seat]) && <em className="offline">{T('托管中')}</em>}
              </div>
            )}
        </div>
        {isTurn && <Countdown deadline={state.deadline} total={state.phase === 'bidding' ? 15000 : 25000} compact />}
      </div>
      <ActionView action={s.lastAction} />
    </div>
  );
}

export default function DoudizhuTable({ state }) {
  const { send } = useStore();
  const { fmt, signed, cur } = useMoney();
  const [selected, setSelected] = useState(new Set());
  const [hintIdx, setHintIdx] = useState(0);
  const drag = useRef(null);
  const me = state.mySeat;
  const mine = state.seats[me];
  const myTurn = state.turn === me && (state.phase === 'bidding' || state.phase === 'playing');
  const lastPlay = state.lastPlay?.play || null;

  // 手牌变化时清理选中；轮次变化时提示从头开始
  useEffect(() => {
    const ids = new Set(state.hand.map((c) => c.id));
    setSelected((sel) => new Set([...sel].filter((id) => ids.has(id))));
  }, [state.hand]);
  useEffect(() => { setHintIdx(0); }, [state.turn, state.lastPlay]);
  // 轮到我出牌时自动选好最优的一手，直接点“出牌”即可
  useAutoHint({ myTurn: myTurn && state.phase === 'playing', state, find: () => ddzFindPlays(state.hand, lastPlay), setSelected, setHintIdx });
  useEffect(() => {
    const up = () => { drag.current = null; };
    // pointerup / pointercancel：鼠标松开、手指抬起或触摸被系统打断
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => { window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
  }, []);

  const selectedCards = state.hand.filter((c) => selected.has(c.id));
  const interp = useMemo(() => (selectedCards.length ? ddzChoose(selectedCards, lastPlay) : null), [selectedCards, lastPlay]);

  const toggle = (id, value) => setSelected((sel) => {
    const next = new Set(sel);
    if (value ?? !next.has(id)) next.add(id); else next.delete(id);
    return next;
  });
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
  /** 提示：轮流选中能出的牌 */
  const hint = () => {
    sfx.play('click');
    const plays = ddzFindPlays(state.hand, lastPlay);
    if (!plays.length) { setSelected(new Set()); return; }
    setSelected(new Set(plays[hintIdx % plays.length].cards.map((c) => c.id)));
    setHintIdx(hintIdx + 1);
  };

  const right = (me + 1) % 3; // 下家
  const left = (me + 2) % 3; // 上家
  const r = state.result;
  const iAmLandlord = state.landlord === me;

  return (
    <div className="guandan doudizhu">
      {/* 顶部：底牌、叫分、倍数 */}
      <div className="g-header">
        <span className="ddz-bottom">
          {T('底牌')}
          {state.bottom.length
            ? state.bottom.map((c) => <Card key={c.id} card={c} mini />)
            : [0, 1, 2].map((k) => <Card key={k} faceDown mini />)}
        </span>
        <span className="g-team">{T('叫分')} <b>{state.bid || '-'}</b></span>
        <span className="g-team">{T('倍数')} <b>×{state.multiple}</b></span>
        {state.handNo > 0 && <span className="g-round">{T('第 {n} 局', { n: state.handNo })}</span>}
        <span className="g-tip">{T('炸弹、王炸翻倍；春天 / 反春再翻倍')}</span>
      </div>

      <div className="g-board">
        <Opponent s={state.seats[left]} seat={left} state={state} where="left" />
        <Opponent s={state.seats[right]} seat={right} state={state} where="right" />

        <div className="g-center">
          {state.phase === 'waiting' && (
            <div className="g-wait">
              <p>{T('三人全部准备后开始（{n}/3 人）', { n: state.seats.filter(Boolean).length })}</p>
              <p className="sub">{T(state.canBots ? '人不够可以点空位，让机器人坐满开局（人机对战不结算趣豆）' : '等其他玩家入座')}</p>
              <button type="button" className={mine?.ready ? 'btn-ghost dark btn-lg' : 'btn-primary btn-lg'} onClick={() => send('table:ready')}>
                {T(mine?.ready ? '取消准备' : '准 备')}
              </button>
            </div>
          )}
          {state.phase === 'bidding' && !myTurn && (
            <div className="g-tribute"><p className="sub">{T('等待 {name} 叫分…', { name: state.seats[state.turn]?.name })}</p></div>
          )}
          {state.phase === 'handEnd' && r && (
            <div className="g-result">
              <h3>
                {T((iAmLandlord ? r.landlordWin : !r.landlordWin) ? '🎉 你赢了！' : '你输了')}
                {r.spring && <span className="spring">{T(r.landlordWin ? '春天' : '反春')}</span>}
              </h3>
              <p>{T(r.landlordWin ? '地主获胜' : '农民获胜')} · {T('叫分 {bid} · 炸弹 {bombs} 个 · 共 {score} 分', { bid: r.bid, bombs: r.bombs, score: r.score })}</p>
              <ol>
                {state.seats.map((s, i) => s && (
                  <li key={i} className="ddz-result-row">
                    <em className={`role ${i === r.landlord ? 'landlord' : 'farmer'}`}>{T(i === r.landlord ? '地主' : '农民')}</em>
                    <span className="name">{s.name}</span>
                    <b className={r.delta[i] >= 0 ? 'gain' : 'loss'}>{signed(r.delta[i])}</b>
                    <span className="left-cards">{r.hands[i].map((c) => <Card key={c.id} card={c} mini />)}</span>
                  </li>
                ))}
              </ol>
              <NextRound state={state} />
            </div>
          )}
        </div>

        <div className="g-me-played"><ActionView action={mine?.lastAction} /></div>
      </div>

      {/* 底部：操作按钮与我的手牌 */}
      <div className={`g-me ${myTurn ? 'turn' : ''}`}>
        <div className="g-controls">
          {myTurn && state.phase === 'bidding' && (
            <>
              <Countdown deadline={state.deadline} total={15000} compact />
              <button type="button" className="act fold" onClick={() => send('table:action', { type: 'bid', value: 0 })}>{T('不叫')}</button>
              {[1, 2, 3].map((v) => (
                <button key={v} type="button" className="act raise" disabled={v <= state.bid}
                  onClick={() => send('table:action', { type: 'bid', value: v })}>{T('{n} 分', { n: v })}</button>
              ))}
            </>
          )}
          {myTurn && state.phase === 'playing' && (
            <>
              <Countdown deadline={state.deadline} total={25000} compact />
              <button type="button" className="act fold" disabled={!state.lastPlay} onClick={pass}>{T('不出')}</button>
              <button type="button" className="act check" onClick={hint}>{T('提示')}</button>
              <button type="button" className="act check" onClick={() => setSelected(new Set())}>{T('重选')}</button>
              <button type="button" className="act raise" disabled={!interp} onClick={play}>
                {T('出牌')}{interp ? T('（{x}）', { x: T(ddzDescribe(interp)) }) : ''}
              </button>
            </>
          )}
          {state.phase === 'playing' && !myTurn && <span className="g-waiting">{T('等待 {name} 出牌…', { name: state.seats[state.turn]?.name })}</span>}
        </div>
        <div className="g-hand" onDragStart={(e) => e.preventDefault()}>
          {state.hand.map((c, k) => (
            <Card key={c.id} card={c} selected={selected.has(c.id)} onClick={() => startDrag(c)}
              onMouseEnter={() => dragOver(c)} style={{ zIndex: k }} />
          ))}
        </div>
        <div className="g-me-name">
          {mine && (
            <>
              {state.landlord >= 0 && <em className={`role ${iAmLandlord ? 'landlord' : 'farmer'}`}>{T(iAmLandlord ? '地主' : '农民')}</em>}
              {mine.name} · {T('剩 {n} 张', { n: state.hand.length })}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
