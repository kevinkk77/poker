/**
 * @file 掼蛋牌桌界面
 *
 * 布局：顶部为级牌与两队级数；中间牌桌上，对家在上、上家在左、下家在右，中央显示
 * 准备/进贡/结算信息；底部是我的手牌和操作按钮。
 *
 * 选牌：点击切换选中；按住鼠标划过多张牌可以连续选择/取消。
 * 理牌：点“一键理牌”后，手牌按牌型分组显示（炸弹、同花顺、顺子、三连对……），
 * 点每组下方的牌型标签可以一下选中整组；再点“按大小排”恢复普通排列。偏好保存在本地。
 * 前端用共享规则（shared/guandan-rules.js）实时判断选中的牌是否能出、是什么牌型，
 * 以及“提示”功能；最终是否合法仍以服务端判定为准。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store.jsx';
import { useMoney } from '../money.jsx';
import { BotTag, Card, Countdown } from '../components/common.jsx';
import SeatAvatar from '../components/SeatAvatar.jsx';
import { sfx } from '../sound.js';
import NextRound from '../components/NextRound.jsx';
import { useAutoHint } from '../useAutoHint.js';
import {
  chooseInterpretation, findPlays, isWild, levelLabel, describePlay, arrangeHand,
} from '../../../shared/guandan-rules.js';
import { T } from '../i18n.js';

/** localStorage 中保存“是否理牌显示”的键名 */
const ARRANGE_KEY = 'quwan_arrange';

/** 名次文字，下标为名次（1~4） */
const PLACE = ['', T('头游'), T('二游'), T('三游'), T('末游')];
/** 队伍名：0=红队（座位 1、3 号，即下标 0、2），1=蓝队 */
const TEAM = [T('红队'), T('蓝队')];

/**
 * 某玩家本轮最近一次操作的显示：出的牌（迷你牌 + 牌型名）或“不出”。
 * @param {object} props
 * @param {{type:'play',cards:object[],desc:string}|{type:'pass'}|null} props.action
 * @param {number} props.level 当前级牌（用于标记逢人配）
 */
function PlayedCards({ action, level }) {
  if (!action) return null;
  if (action.type === 'pass') return <div className="g-pass">{T('不出')}</div>;
  return (
    <div className="g-played">
      <div className="g-played-cards">
        {action.cards.map((c) => <Card key={c.id} card={c} mini wild={isWild(c, level)} />)}
      </div>
      <span className="g-played-desc">{T(action.desc)}</span>
    </div>
  );
}

/**
 * 其他玩家（对家、上家、下家）的信息框。
 * @param {object} props
 * @param {object|null} props.s 座位数据，null 表示空位
 * @param {number} props.seat   座位号
 * @param {object} props.state  牌桌状态
 * @param {'top'|'left'|'right'} props.where 显示位置
 */
function Opponent({ s, seat, state, where }) {
  const { send } = useStore();
  if (!s) {
    // 空位：桌上只有我一个真人时，可以叫机器人一次坐满并开局
    return state.canBots ? (
      <button type="button" className={`g-opp g-${where} empty add-bot`} onClick={() => send('table:fillBots')}>
        {T('等待玩家加入…')}<b>{T('🤖 机器人坐满')}</b>
      </button>
    ) : <div className={`g-opp g-${where} empty`}>{T('等待玩家加入…')}</div>;
  }
  const isTurn = state.phase === 'playing' && state.turn === seat;
  const isPartner = state.mySeat >= 0 && (state.mySeat + 2) % 4 === seat; // 对面坐的是队友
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
                {/* 已出完显示名次；剩 10 张及以下时数字标红（报牌） */}
                {s.finished ? <b className="place">{PLACE[s.finished]}</b> : <>🂠 <b className={s.cardCount <= 10 ? 'warn' : ''}>{s.cardCount}</b> {T('张')}</>}
                {(!s.online || state.auto?.[seat]) && <em className="offline">{T('托管中')}</em>}
              </div>
            )}
        </div>
        {isTurn && <Countdown deadline={state.deadline} total={30000} compact />}
      </div>
      <PlayedCards action={s.lastAction} level={state.level} />
    </div>
  );
}

/** 掼蛋牌桌主组件 */
export default function GuandanTable({ state }) {
  const { send } = useStore();
  const { fmt, signed, cur } = useMoney();
  const [selected, setSelected] = useState(new Set()); // 选中的牌 id
  const [hintIdx, setHintIdx] = useState(0); // 连续点“提示”时轮换到第几个方案
  const drag = useRef(null); // 拖动连选：null=未拖动，true=拖过的牌设为选中，false=设为未选中
  const me = state.mySeat; // 我的座位号
  const L = state.level;
  const myTurn = state.phase === 'playing' && state.turn === me;
  const lastPlay = state.lastPlay?.play || null; // 需要压过的上家牌型；null 表示我首出

  // 手牌变化时清理已不在手里的选中牌
  useEffect(() => {
    const ids = new Set(state.hand.map((c) => c.id));
    setSelected((sel) => new Set([...sel].filter((id) => ids.has(id))));
  }, [state.hand]);
  // 轮次变化后，“提示”从最小的方案重新开始
  useEffect(() => { setHintIdx(0); }, [state.turn, state.lastPlay]);
  // 轮到我出牌时自动选好最优的一手，直接点“出牌”即可
  useAutoHint({ myTurn, state, find: () => findPlays(state.hand, L, lastPlay), setSelected, setHintIdx });
  // 在任何地方松开鼠标 / 抬起手指都结束拖动
  useEffect(() => {
    const up = () => { drag.current = null; };
    // pointerup / pointercancel：鼠标松开、手指抬起或触摸被系统打断
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => { window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
  }, []);

  // 是否按牌型分组显示（理牌）；记住玩家的选择
  const [arranged, setArranged] = useState(() => {
    try { return localStorage.getItem(ARRANGE_KEY) === '1'; } catch { return false; }
  });
  const toggleArrange = () => {
    sfx.play('cards');
    setArranged((v) => {
      try { localStorage.setItem(ARRANGE_KEY, v ? '0' : '1'); } catch { /* 忽略 */ }
      return !v;
    });
  };
  // 理牌分组：手牌或级牌变化时重新计算
  const groups = useMemo(() => (arranged ? arrangeHand(state.hand, L) : null), [arranged, state.hand, L]);
  /** 点牌型标签：选中整组；若整组已选中则取消 */
  const selectGroup = (g) => {
    if (state.mustReturn) return;
    sfx.play('click');
    const allOn = g.cards.every((c) => selected.has(c.id));
    setSelected(allOn ? new Set() : new Set(g.cards.map((c) => c.id)));
  };

  const selectedCards = state.hand.filter((c) => selected.has(c.id));
  // 选中的牌能否出、是什么牌型（null 表示不能出），用于启用“出牌”按钮并显示牌型名
  const interp = useMemo(
    () => (selectedCards.length ? chooseInterpretation(selectedCards, L, lastPlay) : null),
    [selectedCards, L, lastPlay],
  );

  /** 切换某张牌的选中状态；value 指定时强制设为该值 */
  const toggle = (id, value) => {
    setSelected((sel) => {
      const next = new Set(sel);
      const on = value ?? !next.has(id);
      if (on) next.add(id); else next.delete(id);
      return next;
    });
  };
  /** 在某张牌上按下鼠标：开始拖动连选（还贡时只能单选） */
  const startDrag = (c) => {
    if (state.mustReturn) { setSelected(new Set([c.id])); sfx.play('click'); return; }
    const value = !selected.has(c.id);
    drag.current = value;
    toggle(c.id, value);
    sfx.play('click');
  };
  /** 拖动经过某张牌：设为与起点相同的选中状态 */
  const dragOver = (c) => {
    if (drag.current === null || state.mustReturn) return;
    if (selected.has(c.id) !== drag.current) sfx.play('click');
    toggle(c.id, drag.current);
  };

  /** 出牌 */
  const play = async () => {
    const res = await send('table:action', { type: 'play', cardIds: [...selected] });
    if (res?.ok) setSelected(new Set());
  };
  /** 不出 */
  const pass = async () => {
    const res = await send('table:action', { type: 'pass' });
    if (res?.ok) setSelected(new Set());
  };
  /** 提示：从小到大轮流选中能出的牌；没有能出的则清空选择 */
  const hint = () => {
    sfx.play('click');
    const plays = findPlays(state.hand, L, lastPlay);
    if (!plays.length) { setSelected(new Set()); return; }
    const p = plays[hintIdx % plays.length];
    setSelected(new Set(p.cards.map((c) => c.id)));
    setHintIdx(hintIdx + 1);
  };
  /** 还贡：把选中的一张牌还给进贡者 */
  const returnCard = async () => {
    const [id] = [...selected];
    const res = await send('table:action', { type: 'return', cardId: id });
    if (res?.ok) setSelected(new Set());
  };

  /** 相对我偏移 offset 的座位：1=下家（右边），2=对家（上边），3=上家（左边） */
  const seatAt = (offset) => (me + offset + 4) % 4;
  const mine = state.seats[me];
  const myTeam = me % 2;
  // 还贡阶段可以选择的牌（其余牌变暗）
  const allowedReturn = state.mustReturn ? new Set(state.mustReturn.allowed) : null;
  const rr = state.roundResult; // 上一局结算结果

  return (
    <div className="guandan">
      {/* 顶部：级牌、两队级数、局数 */}
      <div className="g-header">
        <span className="g-level">{T('本局打')} <b>{levelLabel(L)}</b></span>
        {[0, 1].map((t) => (
          <span key={t} className={`g-team t${t} ${state.levelTeam === t ? 'active' : ''}`}>
            {TEAM[t]}{t === myTeam ? T('（我方）') : ''} {T('打 {lv}', { lv: levelLabel(state.teamLevels[t]) })}
          </span>
        ))}
        {state.roundNo > 0 && <span className="g-round">{T('第 {n} 局', { n: state.roundNo })}</span>}
        <span className="g-tip">{T('红桃{lv}为逢人配', { lv: levelLabel(L) })}</span>
      </div>

      <div className="g-board">
        <Opponent s={state.seats[seatAt(2)]} seat={seatAt(2)} state={state} where="top" />
        <Opponent s={state.seats[seatAt(3)]} seat={seatAt(3)} state={state} where="left" />
        <Opponent s={state.seats[seatAt(1)]} seat={seatAt(1)} state={state} where="right" />

        {/* 牌桌中央：根据阶段显示 准备 / 进贡信息 / 抗贡 / 结算 */}
        <div className="g-center">
          {state.phase === 'waiting' && (
            <div className="g-wait">
              <p>{T('四人全部准备后开始比赛（{n}/4 人）', { n: state.seats.filter(Boolean).length })}</p>
              <p className="sub">{T('你和对家一队，座位 1、3 为红队，2、4 为蓝队；')}{T(state.canBots ? '人不够可以点空位，让机器人坐满开局（人机对战不结算趣豆）' : '等其他玩家入座')}</p>
              <button type="button" className={mine?.ready ? 'btn-ghost dark btn-lg' : 'btn-primary btn-lg'} onClick={() => send('table:ready')}>
                {T(mine?.ready ? '取消准备' : '准 备')}
              </button>
            </div>
          )}
          {state.phase === 'tribute' && state.tribute && (
            <div className="g-tribute">
              {state.tribute.gives.map((g) => (
                <div key={g.from}>
                  {state.seats[g.from]?.name} {T('进贡')} <Card card={g.card} mini /> {T('给')} {state.seats[g.to]?.name}
                </div>
              ))}
              {state.mustReturn
                ? <p className="g-ask">{T('请选择一张 10 及以下的牌还给')} <b>{state.seats[state.mustReturn.to]?.name}</b></p>
                : <p className="sub">{T('等待还贡…')} <Countdown deadline={state.deadline} total={20000} compact /></p>}
            </div>
          )}
          {state.phase === 'playing' && state.tribute?.anti && state.lastPlay == null && state.seats.every((s) => !s.lastAction) && (
            <div className="g-anti">{T('抗贡！')}</div>
          )}
          {(state.phase === 'roundEnd' || state.phase === 'matchEnd') && rr && (
            <div className="g-result">
              <h3>{state.phase === 'matchEnd' ? T('🎉 {team} 赢得整场比赛！', { team: TEAM[rr.team] }) : T('{team} 获胜', { team: TEAM[rr.team] })}</h3>
              <ol>
                {rr.finishOrder.map((seat, k) => (
                  <li key={seat}><span className={`team-dot t${seat % 2}`} />{PLACE[k + 1]}：{state.seats[seat]?.name}</li>
                ))}
              </ol>
              <p>
                {rr.levelFrom === rr.levelTo && !rr.matchWon
                  ? T('打 A 未过（对家末游）')
                  : T('升 {n} 级：{a} → {b}', { n: rr.steps, a: levelLabel(rr.levelFrom), b: levelLabel(rr.levelTo) })}
              </p>
              <p className={rr.team === myTeam ? 'gain' : 'loss'}>
                {rr.team === myTeam ? '+' : '-'}{fmt(rr.coins)} {cur.name}
              </p>
              <NextRound state={state} />
            </div>
          )}
        </div>

        {/* 我本轮出的牌，显示在牌桌下方 */}
        <div className="g-me-played">
          <PlayedCards action={mine?.lastAction} level={L} />
        </div>
      </div>

      {/* 底部：操作按钮与我的手牌 */}
      <div className={`g-me ${myTurn ? 'turn' : ''}`}>
        <div className="g-controls">
          {myTurn && (
            <>
              <Countdown deadline={state.deadline} total={30000} compact />
              <button type="button" className="act fold" disabled={!state.lastPlay} onClick={pass}>{T('不出')}</button>
              <button type="button" className="act check" onClick={hint}>{T('提示')}</button>
              <button type="button" className="act check" onClick={() => setSelected(new Set())}>{T('重选')}</button>
              <button type="button" className="act raise" disabled={!interp} onClick={play}>
                {T('出牌')}{interp ? T('（{x}）', { x: T(describePlay(interp, L)) }) : ''}
              </button>
            </>
          )}
          {state.mustReturn && (
            <button type="button" className="act raise" disabled={selectedCards.length !== 1 || !allowedReturn.has(selectedCards[0].id)} onClick={returnCard}>
              {T('还贡')}
            </button>
          )}
          {state.phase === 'playing' && !myTurn && mine && !mine.finished && <span className="g-waiting">{T('等待 {name} 出牌…', { name: state.seats[state.turn]?.name })}</span>}
          {mine?.finished > 0 && state.phase === 'playing' && <span className="g-waiting">{T('你已{place}，等待本局结束', { place: PLACE[mine.finished] })}</span>}
        </div>
        {/* 一键理牌 / 按大小排 切换按钮 */}
        {state.hand.length > 0 && (
          <button type="button" className={`g-arrange-btn ${arranged ? 'on' : ''}`} onClick={toggleArrange}>
            {T(arranged ? '↺ 按大小排' : '🧩 一键理牌')}
          </button>
        )}
        <div className={`g-hand ${arranged ? 'arranged' : ''}`} onDragStart={(e) => e.preventDefault()}>
          {(() => {
            /** 渲染一张手牌（两种排列方式共用） */
            const renderCard = (c, k) => (
              <Card
                key={c.id}
                card={c}
                selected={selected.has(c.id)}
                wild={isWild(c, L)}
                dim={allowedReturn && !allowedReturn.has(c.id)}
                onClick={() => startDrag(c)}
                onMouseEnter={() => dragOver(c)}
                style={{ zIndex: k }}
              />
            );
            if (!groups) return state.hand.map(renderCard);
            // 理牌模式：每组一列，组下方是牌型标签（单张组的标签不可点）
            return groups.map((g) => (
              <div key={g.cards[0].id} className={`g-group g-group-${g.type}`}>
                <div className="g-group-cards">{g.cards.map(renderCard)}</div>
                {g.type === 'single'
                  ? <span className="g-group-label plain">{g.label}</span>
                  : (
                    <button type="button" className="g-group-label" title={T('选中这一组')} onClick={() => selectGroup(g)}>
                      {g.label}
                    </button>
                  )}
              </div>
            ));
          })()}
        </div>
        <div className="g-me-name">
          {mine && <><span className={`team-dot t${mine.team}`} />{mine.name} · {T('剩 {n} 张', { n: state.hand.length })}</>}
        </div>
      </div>
    </div>
  );
}
