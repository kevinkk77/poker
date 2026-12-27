/**
 * @file 21 点牌桌界面
 *
 * 所有玩家都和平台（庄家）对赌，没有机器人。
 * 上方是庄家（澳门玩法：开局只有一张明牌，闲家都操作完才补第二张），
 * 下方弧形排列 5 个座位，每个座位显示下注和手牌（分牌后会有多手）。
 * 底部：下注阶段选筹码下注；轮到自己时 要牌 / 停牌 / 加倍 / 分牌，
 * 并提示“基本策略建议”（数学上最优的打法，供新手参考）。
 */
import { useState } from 'react';
import { useStore } from '../store.jsx';
import { useMoney } from '../money.jsx';
import { Card, Countdown } from '../components/common.jsx';
import SeatAvatar from '../components/SeatAvatar.jsx';
import { ChipSelector, BetStack } from '../components/Chips.jsx';
import { tierOf } from '../../../shared/tiers.js';
import { sfx } from '../sound.js';
import { basicStrategy, BJ_ACTION_NAME } from '../../../shared/blackjack-rules.js';
import MyTally from '../components/MyTally.jsx';
import { T } from '../i18n.js';

const RESULT_TEXT = { blackjack: T('黑杰克！'), win: T('赢'), push: T('平'), lose: T('输'), bust: T('爆牌') };

/** 一手牌：牌 + 点数 + 状态 */
function HandView({ hand, active, showResult }) {
  const total = hand.soft && hand.total < 21 && hand.cards.length ? `${hand.total - 10}/${hand.total}` : hand.total;
  return (
    <div className={`bj-hand ${active ? 'active' : ''}`}>
      <div className="bj-cards">{hand.cards.map((c) => <Card key={c.id} card={c} small />)}</div>
      <div className="bj-total">
        {hand.blackjack ? T('黑杰克') : hand.total > 21 ? T('{n} 爆', { n: hand.total }) : total}
        {hand.doubled && <em>{T('加倍')}</em>}
      </div>
      <BetStack amount={hand.bet} />
      {showResult && hand.result && <div className={`bj-result ${hand.result}`}>{RESULT_TEXT[hand.result]}</div>}
    </div>
  );
}

export default function BlackjackTable({ state }) {
  const { send } = useStore();
  const { fmt, signed, balance } = useMoney();
  const mult = tierOf(state.tier).mult; // 中级场筹码面值 ×10、高级场 ×100
  const [base, setBase] = useState(100); // 选中的基础面值
  const chip = base * mult;
  const me = state.mySeat;
  const mine = state.seats[me];
  const myTurn = state.phase === 'playing' && state.turn?.seat === me;
  const a = state.allowed;
  const showResult = state.phase === 'result';

  /** 基本策略建议（轮到我时显示） */
  const advice = myTurn && a && mine
    ? basicStrategy(mine.hands[state.turn.hand].cards, state.dealer[0], { canDouble: a.double, canSplit: a.split })
    : null;

  const act = (type) => send('table:action', { type });
  const bet = async () => {
    const r = await send('table:action', { type: 'bet', amount: chip });
    if (r?.ok) sfx.play('chips');
  };

  const dealerText = !state.dealer.length ? ''
    : state.dealerBlackjack ? T('黑杰克')
      : state.dealerTotal > 21 ? T('{n} 爆牌', { n: state.dealerTotal })
        : state.dealerSoft && state.dealerTotal < 21 && state.phase !== 'result' ? `${state.dealerTotal - 10}/${state.dealerTotal}` : state.dealerTotal;

  return (
    <div className="casino blackjack">
      <div className="g-header">
        <span className="g-round">{T('第 {n} 局', { n: state.roundNo })}</span>
        <span className="g-tip">{T('6 副牌 · 庄家 17 点停牌 · 黑杰克 3 赔 2 · 保险 2 赔 1')}</span>
      </div>

      <div className="bj-felt">
        {/* 庄家 */}
        <div className="bj-dealer">
          <div className="bj-dealer-title">{T('庄家')} {dealerText !== '' && <b>{dealerText}</b>}</div>
          <div className="bj-cards">
            {state.dealer.map((c) => <Card key={c.id} card={c} small />)}
            {/* 欧式玩法：闲家操作期间，庄家第二张牌还没发，用虚线框占位 */}
            {state.dealer.length === 1 && <div className="card card-small card-slot" />}
          </div>
        </div>
        <div className="bj-printed">{T('BLACKJACK PAYS 3 TO 2 · 庄家 17 点停牌 · INSURANCE PAYS 2 TO 1')}</div>
        <div className="bj-status">
          {state.phase === 'betting' && <>{T('请下注')} <Countdown deadline={state.deadline} total={12000} compact /></>}
          {state.phase === 'insurance' && <>{T('庄家明牌是 A，是否买保险？')} <Countdown deadline={state.deadline} total={8000} compact /></>}
          {state.phase === 'playing' && state.turn && <>{T('轮到 {name}', { name: state.seats[state.turn.seat]?.name })}</>}
          {state.phase === 'dealer' && <>{T('庄家补牌…')}</>}
          {state.phase === 'waiting' && <>{T('等待开局')}</>}
        </div>

        {/* 5 个座位 */}
        <div className="bj-seats">
          {state.seats.map((s, i) => (
            <div key={i} className={`bj-seat ${i === me ? 'me' : ''} ${state.turn?.seat === i ? 'turn' : ''}`}>
              {s ? (
                <>
                  <div className="bj-hands">
                    {s.hands.length
                      ? s.hands.map((h, k) => (
                        <HandView key={k} hand={h} showResult={showResult}
                          active={state.phase === 'playing' && state.turn?.seat === i && state.turn?.hand === k} />
                      ))
                      : <BetStack amount={s.bet} mine={i === me} />}
                  </div>
                  {s.insurance > 0 && <div className="bj-ins">{T('保险')} {s.insurance}</div>}
                  <div className="bj-player">
                    <SeatAvatar seat={s} size={34} />
                    <div>
                      <div className="cp-name">{s.name}</div>
                      {showResult && s.win !== null && (
                        <b className={s.win >= 0 ? 'gain' : 'loss'}>{signed(s.win)}</b>
                      )}
                    </div>
                  </div>
                </>
              ) : (
                <div className="bj-empty">{T('空位')}</div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* 操作区 */}
      <div className="casino-controls">
        {state.mySeat >= 0 && <MyTally tally={state.tally} roundNo={state.roundNo} phase={state.phase} />}
        {state.phase === 'betting' && mine && (
          <>
            <ChipSelector value={chip} onChange={(v) => setBase(v / mult)} balance={balance} mult={mult} />
            <div className="casino-buttons">
              <span className="my-total">{T('本局下注')} <b>{fmt(mine.bet || 0)}</b></span>
              <button type="button" className="act raise" onClick={bet}>{T('下注')} {fmt(chip)}</button>
              <button type="button" className="act fold" disabled={!mine.bet} onClick={() => act('clear')}>{T('撤回')}</button>
              <button type="button" className="act check" disabled={!mine.lastBet || mine.bet > 0}
                onClick={async () => { const r = await act('rebet'); if (r?.ok) sfx.play('chips'); }}>{T('重复上局')}</button>
            </div>
          </>
        )}
        {state.needInsurance && (
          <div className="casino-buttons">
            <button type="button" className="act raise" onClick={() => send('table:action', { type: 'insurance', take: true })}>
              {T('买保险（{n}）', { n: fmt(Math.floor((mine?.hands[0]?.bet || 0) / 2)) })}
            </button>
            <button type="button" className="act fold" onClick={() => send('table:action', { type: 'insurance', take: false })}>{T('不买')}</button>
          </div>
        )}
        {myTurn && a && (
          <div className="casino-buttons">
            <Countdown deadline={state.deadline} total={15000} compact />
            <button type="button" className="act raise" onClick={() => act('hit')}>{T('要牌')}</button>
            <button type="button" className="act check" onClick={() => act('stand')}>{T('停牌')}</button>
            <button type="button" className="act allin" disabled={!a.double} onClick={() => act('double')}>{T('加倍')}</button>
            <button type="button" className="act check" disabled={!a.split} onClick={() => act('split')}>{T('分牌')}</button>
            {advice && <span className="bj-advice">💡 {T('建议：')}{T(BJ_ACTION_NAME[advice])}</span>}
          </div>
        )}
        {!mine && <div className="g-waiting">{T('你还没有入座')}</div>}
        {mine && !myTurn && !state.needInsurance && state.phase !== 'betting' && (
          <div className="g-waiting">{T(state.phase === 'result' ? '本局结束，稍后开始下一局' : mine.hands.length ? '等待其他玩家…' : '本局你没有下注，请等下一局')}</div>
        )}
      </div>
    </div>
  );
}
