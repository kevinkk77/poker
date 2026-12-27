/**
 * @file 升级牌桌界面
 *
 * 布局和掼蛋一样：顶部是级牌、主牌、庄家、闲家得分；对家在上、上家在左、下家在右，各自面前是本轮出的牌；
 * 底部是我的手牌和操作按钮。
 *
 * 阶段：亮主（点按钮亮级牌 / 一对王无主，或“不亮”）→ 扣底（庄家选 8 张）→ 出牌 → 结算。
 * 前端用共享规则（shared/shengji-rules.js）实时判断选的牌能不能出，并提供“提示”；最终以服务端判定为准。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store.jsx';
import { useMoney } from '../money.jsx';
import { BotTag, Card, Countdown } from '../components/common.jsx';
import SeatAvatar from '../components/SeatAvatar.jsx';
import { sfx } from '../sound.js';
import NextRound from '../components/NextRound.jsx';
import {
  analyzeLead, validateFollow, legalFollow, suggestLead, suggestBury, isTrump, declarationLabel,
  levelLabel, trumpLabel, KITTY_SIZE,
} from '../../../shared/shengji-rules.js';
import { T, dealerTag } from '../i18n.js';

const TEAM = [T('红队'), T('蓝队')];

/** 某个座位在本轮出的牌 */
function TrickCards({ state, seat }) {
  const p = state.trick?.plays.find((x) => x.seat === seat);
  if (!p) return null;
  const isLead = state.trick.plays[0].seat === seat;
  const won = state.trick.winner === seat;
  return (
    <div className={`g-played ${won ? 'sj-won' : ''}`}>
      <div className="g-played-cards">{p.cards.map((c) => <Card key={c.id} card={c} mini />)}</div>
      {isLead && <span className="g-played-desc">{T(state.trick.lead?.desc || "")}</span>}
      {won && <span className="g-played-desc sj-won-tag">{T('最大')}{state.trick.points ? ` · ${T('{n} 分', { n: state.trick.points })}` : ''}</span>}
    </div>
  );
}

/** 亮主阶段某座位的状态：亮了什么 / 不亮 / 考虑中 */
function BidStatus({ state, seat }) {
  if (state.phase !== 'bidding') return null;
  const d = state.declaration;
  if (d && d.seat === seat) {
    return (
      <div className="g-played">
        <div className="g-played-cards">{d.cards.map((c) => <Card key={c.id} card={c} mini />)}</div>
        <span className="g-played-desc">{T('亮主')} {T(declarationLabel(d, state.level))}</span>
      </div>
    );
  }
  return state.bidPassed.includes(seat) ? <div className="g-pass">{T('不亮')}</div> : null;
}

/** 其他玩家（对家、上家、下家） */
function Opponent({ s, seat, state, where }) {
  const { send } = useStore();
  if (!s) {
    return state.canBots ? (
      <button type="button" className={`g-opp g-${where} empty add-bot`} onClick={() => send('table:fillBots')}>
        {T('等待玩家加入…')}<b>{T('🤖 机器人坐满')}</b>
      </button>
    ) : <div className={`g-opp g-${where} empty`}>{T('等待玩家加入…')}</div>;
  }
  const isTurn = (state.phase === 'playing' && state.turn === seat) || (state.phase === 'burying' && state.dealer === seat);
  const isPartner = state.mySeat >= 0 && (state.mySeat + 2) % 4 === seat;
  return (
    <div className={`g-opp g-${where} ${isTurn ? 'turn' : ''}`}>
      <div className="g-opp-head">
        <SeatAvatar seat={s} size={46} />
        <div className="g-opp-info">
          <div className="g-opp-name">
            <span className={`team-dot t${s.team}`} />{s.name}
            {isPartner && <em className="partner">{T('对家')}</em>}
            {state.dealer === seat && state.phase !== 'waiting' && <em className="sj-dealer">{dealerTag()}</em>}
            {s.bot && <BotTag onRemove={state.phase === 'waiting' ? () => send('table:removeBot', { seat }) : null} />}
          </div>
          {state.phase === 'waiting'
            ? <div className={`ready-tag ${s.ready ? 'ok' : ''}`}>{T(s.ready ? '已准备' : '未准备')}</div>
            : (
              <div className="g-count">
                🂠 <b>{s.cardCount}</b> {T('张')}
                {(!s.online || state.auto?.[seat]) && <em className="offline">{T('托管中')}</em>}
              </div>
            )}
        </div>
        {isTurn && <Countdown deadline={state.deadline} total={state.phase === 'burying' ? 45000 : 30000} compact />}
      </div>
      <BidStatus state={state} seat={seat} />
      <TrickCards state={state} seat={seat} />
    </div>
  );
}

/** 升级牌桌主组件 */
export default function ShengjiTable({ state }) {
  const { send } = useStore();
  const { fmt, cur } = useMoney();
  const [selected, setSelected] = useState(new Set());
  const [showKitty, setShowKitty] = useState(false);
  const drag = useRef(null);
  const me = state.mySeat;
  const mine = state.seats[me];
  const ctx = { level: state.level, trump: state.trump ?? null };
  const bidding = state.phase === 'bidding';
  const burying = state.phase === 'burying' && state.dealer === me;
  const myTurn = state.phase === 'playing' && state.turn === me;
  const plays = state.trick?.plays || [];

  // 手牌变化时清理已不在手里的选中牌
  useEffect(() => {
    const ids = new Set(state.hand.map((c) => c.id));
    setSelected((sel) => new Set([...sel].filter((id) => ids.has(id))));
  }, [state.hand]);
  useEffect(() => {
    const up = () => { drag.current = null; };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => { window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
  }, []);

  const selectedCards = state.hand.filter((c) => selected.has(c.id));
  // 首家的牌型（跟牌时用来校验）
  const lead = useMemo(() => (plays.length ? analyzeLead(plays[0].cards, ctx) : null), // eslint-disable-line react-hooks/exhaustive-deps
    [plays, state.level, state.trump]);
  // 选中的牌能不能出：返回 null 表示可以，否则是原因
  const playError = useMemo(() => {
    if (!myTurn) return '还没轮到你';
    if (!selectedCards.length) return '请选择要出的牌';
    if (!lead) { const a = analyzeLead(selectedCards, ctx); return a.error || null; }
    return validateFollow(state.hand, selectedCards, lead, ctx);
  }, [myTurn, selectedCards, lead, state.hand]); // eslint-disable-line react-hooks/exhaustive-deps
  const leadDesc = !lead && myTurn && !playError ? analyzeLead(selectedCards, ctx).desc : '';

  const toggle = (id, value) => setSelected((sel) => {
    const next = new Set(sel);
    const on = value ?? !next.has(id);
    if (on) next.add(id); else next.delete(id);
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
  const pick = (cards) => { sfx.play('click'); setSelected(new Set(cards.map((c) => c.id))); };

  const act = async (action) => {
    const res = await send('table:action', action);
    if (res?.ok) setSelected(new Set());
  };
  const play = () => act({ type: 'play', cardIds: [...selected] });
  const bury = () => act({ type: 'bury', cardIds: [...selected] });
  const hint = () => pick(lead ? legalFollow(state.hand, lead, ctx) : suggestLead(state.hand, ctx));

  const seatAt = (offset) => (me + offset + 4) % 4;
  const myTeam = me % 2;
  const dealerTeam = state.dealer == null ? null : state.dealer % 2;
  const kittySet = state.kittyIds ? new Set(state.kittyIds) : null;
  const rr = state.roundResult;

  return (
    <div className="guandan shengji">
      <div className="g-header">
        <span className="g-level">{T('打')} <b>{levelLabel(state.level)}</b></span>
        <span className="sj-trump">{T('主：')}<b>{state.trump === undefined
          ? (state.declaration ? `${T(declarationLabel(state.declaration, state.level))}${T('（亮主中）')}` : T('亮主中'))
          : T(trumpLabel(state.trump))}</b></span>
        {[0, 1].map((t) => (
          <span key={t} className={`g-team t${t} ${dealerTeam === t ? 'active' : ''}`}>
            {TEAM[t]}{t === myTeam ? T('（我方）') : ''} {T('打 {lv}', { lv: levelLabel(state.teamLevels[t]) })}{dealerTeam === t ? ` · ${dealerTag()}` : ''}
          </span>
        ))}
        {state.phase !== 'waiting' && (
          <span className="sj-points">{T('闲家得分')} <b>{state.defenderPoints}</b></span>
        )}
        {state.roundNo > 0 && <span className="g-round">{T('第 {n} 局', { n: state.roundNo })}</span>}
        {state.myKitty && (
          <button type="button" className="sj-kitty-btn" onClick={() => setShowKitty((v) => !v)}>{T(showKitty ? '收起底牌' : '看底牌')}</button>
        )}
      </div>

      <div className="g-board">
        <Opponent s={state.seats[seatAt(2)]} seat={seatAt(2)} state={state} where="top" />
        <Opponent s={state.seats[seatAt(3)]} seat={seatAt(3)} state={state} where="left" />
        <Opponent s={state.seats[seatAt(1)]} seat={seatAt(1)} state={state} where="right" />

        <div className="g-center">
          {state.phase === 'waiting' && (
            <div className="g-wait">
              <p>{T('四人全部准备后开始比赛（{n}/4 人）', { n: state.seats.filter(Boolean).length })}</p>
              <p className="sub">{T('你和对家一队；')}{T(state.canBots ? '人不够可以点空位，让机器人坐满开局（人机对战不结算趣豆）' : '等其他玩家入座')}</p>
              <button type="button" className={mine?.ready ? 'btn-ghost dark btn-lg' : 'btn-primary btn-lg'} onClick={() => send('table:ready')}>
                {T(mine?.ready ? '取消准备' : '准 备')}
              </button>
            </div>
          )}
          {bidding && (
            <div className="g-tribute">
              <div>{T('亮主：亮一张{lv}定主花色，一对王为无主；别人可以用更大的反主', { lv: levelLabel(state.level) })}</div>
              <p className="sub">{state.dealer == null ? T('第一局亮主的人坐庄') : T('{name} 坐庄', { name: state.seats[state.dealer]?.name })}
                {' '}<Countdown deadline={state.deadline} total={15000} compact /></p>
            </div>
          )}
          {state.phase === 'burying' && !burying && (
            <div className="g-tribute"><div>{T('{name} 正在扣底…', { name: state.seats[state.dealer]?.name })}</div></div>
          )}
          {burying && <div className="g-tribute"><div>{T('你是庄家：已拿起 8 张底牌（标“底”），请选 {n} 张扣下', { n: KITTY_SIZE })}</div></div>}
          {showKitty && state.myKitty && (
            <div className="g-tribute sj-kitty">
              <div>{T('我扣的底牌（{n} 张）', { n: state.myKitty.length })}</div>
              <div className="g-played-cards">{state.myKitty.map((c) => <Card key={c.id} card={c} mini />)}</div>
            </div>
          )}
          {(state.phase === 'roundEnd' || state.phase === 'matchEnd') && rr && (
            <div className="g-result">
              <h3>{state.phase === 'matchEnd' ? T('🎉 {team} 赢得整场比赛！', { team: TEAM[rr.winTeam] }) : T('{team} 获胜', { team: TEAM[rr.winTeam] })}</h3>
              <p>{T('闲家得分：')}<b>{rr.defenderPoints}</b>{rr.kittyBonus ? T('（含抠底 {n} 分）', { n: rr.kittyBonus }) : ''}</p>
              <div className="sj-result-kitty">
                <span>{T('底牌 {n} 分：', { n: rr.kittyPoints })}</span>
                <div className="g-played-cards">{rr.kitty.map((c) => <Card key={c.id} card={c} mini />)}</div>
              </div>
              <p>
                {T(rr.winTeam === rr.dealerTeam ? '庄家守住，' : '闲家上台，')}
                {rr.steps ? T('升 {n} 级：{a} → {b}', { n: rr.steps, a: levelLabel(rr.levelFrom), b: levelLabel(rr.levelTo) }) : T('不升级')}
              </p>
              <p className={rr.winTeam === myTeam ? 'gain' : 'loss'}>
                {rr.winTeam === myTeam ? '+' : '-'}{fmt(rr.coins)} {cur.name}
              </p>
              <NextRound state={state} />
            </div>
          )}
        </div>

        <div className="g-me-played">
          <BidStatus state={state} seat={me} />
          <TrickCards state={state} seat={me} />
        </div>
      </div>

      <div className={`g-me ${myTurn || burying ? 'turn' : ''}`}>
        <div className="g-controls">
          {bidding && mine && !state.bidPassed.includes(me) && (
            <>
              {state.declareOptions.map((o) => (
                <button key={`${o.suit}${o.count}${o.strength}`} type="button" className="act raise"
                  onClick={() => act({ type: 'declare', suit: o.suit, count: o.count })}>
                  {T(state.declaration ? (state.declaration.seat === me ? '加固' : '反主') : '亮')} {T(declarationLabel(o, state.level))}
                </button>
              ))}
              <button type="button" className="act fold" onClick={() => act({ type: 'passBid' })}>
                {T(state.declareOptions.length ? '不亮' : '没有可亮的')}
              </button>
            </>
          )}
          {bidding && state.bidPassed.includes(me) && <span className="g-waiting">{T('等待其他人亮主…')}</span>}
          {burying && (
            <>
              <Countdown deadline={state.deadline} total={45000} compact />
              <button type="button" className="act check" onClick={() => pick(suggestBury(state.hand, ctx))}>{T('提示')}</button>
              <button type="button" className="act check" onClick={() => setSelected(new Set())}>{T('重选')}</button>
              <button type="button" className="act raise" disabled={selectedCards.length !== KITTY_SIZE} onClick={bury}>
                {T('扣底（{a}/{b}）', { a: selectedCards.length, b: KITTY_SIZE })}
              </button>
            </>
          )}
          {myTurn && (
            <>
              <Countdown deadline={state.deadline} total={30000} compact />
              <button type="button" className="act check" onClick={hint}>{T('提示')}</button>
              <button type="button" className="act check" onClick={() => setSelected(new Set())}>{T('重选')}</button>
              <button type="button" className="act raise" disabled={!!playError} onClick={play}>
                {T('出牌')}{leadDesc ? T('（{x}）', { x: T(leadDesc) }) : ''}
              </button>
              {playError && selectedCards.length > 0 && <span className="g-waiting sj-err">{T(playError)}</span>}
            </>
          )}
          {state.phase === 'playing' && !myTurn && state.turn >= 0 && (
            <span className="g-waiting">{T('等待 {name} 出牌…', { name: state.seats[state.turn]?.name })}{lead ? T('（首家：{desc}）', { desc: T(lead.desc) }) : ''}</span>
          )}
        </div>
        <div className="g-hand" onDragStart={(e) => e.preventDefault()}>
          {state.hand.map((c, k) => (
            <Card
              key={c.id}
              card={c}
              selected={selected.has(c.id)}
              tag={kittySet?.has(c.id) ? '底' : (!bidding && isTrump(c, ctx) ? '主' : undefined)}
              onClick={() => startDrag(c)}
              onMouseEnter={() => dragOver(c)}
              style={{ zIndex: k }}
            />
          ))}
        </div>
        <div className="g-me-name">
          {mine && <><span className={`team-dot t${mine.team}`} />{mine.name}{state.dealer === me && state.phase !== 'waiting' ? T('（庄家）') : ''} · {T('剩 {n} 张', { n: state.hand.length })}</>}
        </div>
      </div>
    </div>
  );
}
