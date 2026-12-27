/**
 * @file 麻将牌桌界面
 *
 * 布局：对家在上、上家在左、下家在右，各自的牌河（打出的牌）围在中间信息区四周；
 * 底部是我的手牌（刚摸到的牌单独放在最右边）、我的副露和操作按钮。
 *
 * 杭州麻将（state.variant === 'hangzhou'）共用这个界面，额外显示：
 *   白板财神的金边标记（手牌中财神排在最左边）、飘财次数、“飘财”按钮与提示、倍数制的结算。
 *
 * 四川麻将（state.variant === 'sichuan'）也用这个界面：开局先选 3 张同花色的牌换出（换三张），再选缺哪一门（定缺）；
 * 缺门的牌排在手牌最右边，没打完缺门前其他牌变暗不能打；胡了的人显示“第 N 胡”和胡的那张牌，其余人接着打；
 * 结算列出每个人的胡牌番型和刮风下雨、查叫等明细。
 *
 * 操作：
 *   - 轮到我出牌：点一张牌选中，再点一次（或点“打出”）打出；可以自摸胡、暗杠/加杠。
 *   - 别人打出牌后：如果我能胡/杠/碰/吃，会出现对应按钮（吃有多种组合时分别列出），不要就点“过”。
 */
import { useEffect, useState } from 'react';
import { useStore } from '../store.jsx';
import { useMoney } from '../money.jsx';
import { BotTag, Countdown } from '../components/common.jsx';
import SeatAvatar from '../components/SeatAvatar.jsx';
import { Tile } from '../components/Tile.jsx';
import { sfx } from '../sound.js';
import NextRound from '../components/NextRound.jsx';
import { tileName, sortTiles } from '../../../shared/mahjong-rules.js';
import { T, dealerTag } from '../i18n.js';

const SUIT_NAME = { m: T('万'), p: T('筒'), s: T('条') };

/** 是否为财神（只有杭州麻将有财神：白板） */
const isWildTile = (t, hz) => hz && t && t.suit === 'z' && t.rank === 7;

/** 副露显示：暗杠两边扣着 */
function Melds({ melds, size = 'small' }) {
  if (!melds?.length) return null;
  return (
    <div className="mj-melds">
      {melds.map((m, k) => (
        <div key={k} className="mj-meld">
          {m.hidden
            ? [0, 1, 2, 3].map((i) => <Tile key={i} back size={size} />)
            : m.tiles.map((t, i) => (
              <Tile key={t.id} tile={t} size={size} back={m.type === 'ankong' && (i === 0 || i === 3)} />
            ))}
        </div>
      ))}
    </div>
  );
}

/** 牌河：某玩家打出的牌；最新打出的一张高亮，被别人拿走的变暗 */
function River({ discards, isLast, where, hz }) {
  return (
    <div className={`mj-river mj-river-${where}`}>
      {discards.map((t, k) => (
        <Tile key={t.id} tile={t} size="small" dim={t.taken} wild={isWildTile(t, hz)} highlight={isLast && k === discards.length - 1} />
      ))}
    </div>
  );
}

/** 其他玩家的信息框 */
function Player({ s, seat, state, where }) {
  const { send } = useStore();
  const canAdd = state.phase === 'waiting' || state.phase === 'handEnd'; // 两局之间才能移除机器人
  if (!s) {
    // 空位：桌上只有我一个真人时，可以叫机器人一次坐满并开局
    return state.canBots ? (
      <button type="button" className={`mj-player mj-${where} empty add-bot`} onClick={() => send('table:fillBots')}>
        {T('等待玩家加入…')}<b>{T('🤖 机器人坐满')}</b>
      </button>
    ) : <div className={`mj-player mj-${where} empty`}>{T('等待玩家加入…')}</div>;
  }
  const isTurn = state.step === 'discard' && state.turn === seat;
  const thinking = state.claimWaiting.includes(seat);
  return (
    <div className={`mj-player mj-${where} ${isTurn ? 'turn' : ''}`}>
      <div className="g-opp-head">
        <SeatAvatar seat={s} size={42} />
        <div className="g-opp-info">
          <div className="g-opp-name">
            {state.dealer === seat && state.phase !== 'waiting' && <em className="mj-dealer">{dealerTag()}</em>}
            {s.name}
            {s.bot && <BotTag onRemove={canAdd ? () => send('table:removeBot', { seat }) : null} />}
          </div>
          {state.phase === 'waiting'
            ? <div className={`ready-tag ${s.ready ? 'ok' : ''}`}>{T(s.ready ? '已准备' : '未准备')}</div>
            : (
              <div className="g-count">
                🀫 {s.handCount} {T('张')}
                {s.piao > 0 && <em className="mj-piao">{s.piao > 1 ? T('{n}飘', { n: s.piao }) : T('飘财')}</em>}
                {s.que && <em className="mj-que">{T('缺{s}', { s: SUIT_NAME[s.que] })}</em>}
                {state.step === 'swap' && <em className="mj-que">{T(s.swapped ? '已选好' : '选牌中')}</em>}
                {state.step === 'que' && <em className="mj-que">{T(s.queChosen ? '已定缺' : '定缺中')}</em>}
                {thinking && <em className="thinking">{T('思考中…')}</em>}
                {(!s.online || state.auto?.[seat]) && <em className="offline">{T('托管中')}</em>}
              </div>
            )}
        </div>
        {isTurn && <Countdown deadline={state.deadline} total={20000} compact />}
      </div>
      <Melds melds={s.melds} size="mini" />
      {s.won && <WonTag won={s.won} />}
      {s.lastAction && <div className="mj-action-bubble">{T(s.lastAction)}</div>}
    </div>
  );
}

/** 四川麻将：已经胡了的标记（第几个胡、胡的那张牌） */
function WonTag({ won }) {
  return (
    <div className="mj-won">
      {T('第 {n} 胡', { n: won.order })} · {T(won.selfDraw ? '自摸' : '点炮')}
      {won.tile && <Tile tile={won.tile} size="mini" highlight />}
    </div>
  );
}

export default function MahjongTable({ state }) {
  const { send } = useStore();
  const { fmt, signed, cur } = useMoney();
  const [selectedId, setSelectedId] = useState(null);
  const me = state.mySeat;
  const mine = state.seats[me];
  const o = state.options;
  const canDiscard = !!o?.discard;
  const hz = state.variant === 'hangzhou';
  const sc = state.variant === 'sichuan';
  const que = sc ? state.myQue : null;
  // 杭州麻将：手牌里的财神排在最左边；四川麻将：缺门的牌排在最右边
  const hand = hz ? [...state.hand.filter((t) => isWildTile(t, hz)), ...state.hand.filter((t) => !isWildTile(t, hz))]
    : que ? [...state.hand.filter((t) => t.suit !== que), ...state.hand.filter((t) => t.suit === que)] : state.hand;
  /** 四川麻将：还有缺门时只能打缺门的牌 */
  const blocked = (t) => !!state.mustQue && t.suit !== state.mustQue;
  // 换三张：多选（最多 3 张，同花色）
  const [swapSel, setSwapSel] = useState([]);
  useEffect(() => { setSwapSel(o?.swap ? o.suggest || [] : []); }, [o?.swap, state.handNo]); // eslint-disable-line react-hooks/exhaustive-deps
  const swapTiles = swapSel.map((id) => state.hand.find((t) => t.id === id)).filter(Boolean);
  const swapOk = swapTiles.length === 3 && new Set(swapTiles.map((t) => t.suit)).size === 1;

  // 轮次变化时取消选中
  useEffect(() => { setSelectedId(null); }, [state.turn, state.step, state.drawn?.id]);

  /** 点手牌：第一次选中，再点一次打出 */
  const clickTile = (t) => {
    if (o?.swap) {
      sfx.play('click');
      setSwapSel((cur) => (cur.includes(t.id) ? cur.filter((x) => x !== t.id) : [...cur, t.id].slice(-3)));
      return;
    }
    if (!canDiscard || blocked(t)) return;
    if (selectedId === t.id) {
      send('table:action', { type: 'discard', tileId: t.id });
      setSelectedId(null);
    } else {
      sfx.play('click');
      setSelectedId(t.id);
    }
  };

  const at = (offset) => (me + offset + 4) % 4; // 1=下家（右） 2=对家（上） 3=上家（左）
  const last = state.lastDiscard;
  const r = state.result;
  const turnName = state.step === 'discard' ? state.seats[state.turn]?.name : null;

  return (
    <div className="mahjong">
      <div className="g-header">
        {state.handNo > 0 && <span className="g-round">{T('第 {n} 局', { n: state.handNo })}</span>}
        {state.dealer >= 0 && state.phase !== 'waiting' && <span className="g-team">{T('庄家：')}{state.seats[state.dealer]?.name}</span>}
        {state.phase === 'playing' && <span className="g-team">{T('剩余')} <b>{state.wallCount - (state.wallReserve || 0)}</b> {T('张')}{hz ? T('（另留 20 张不摸）') : ''}</span>}
        {hz && <span className="g-team mj-wild-info"><Tile tile={{ id: -1, suit: 'z', rank: 7 }} size="mini" wild /> {T('白板财神')}</span>}
        {state.piaoSeat >= 0 && <span className="g-team mj-piao-info">{T('{name} 飘财中，其他人不能吃碰', { name: state.seats[state.piaoSeat]?.name })}</span>}
        {sc && state.swapDir && <span className="g-team">{T('换三张：')}{T({ 1: '顺时针', 3: '逆时针', 2: '对家' }[state.swapDir])}</span>}
        <span className="g-tip">{T(hz ? '杭州麻将 · 只能自摸 · 有财必爆头 · 飘财、杠开翻倍 · 三摊承包'
              : sc ? '四川麻将 · 血战到底 · 换三张 · 定缺 · 只碰不吃 · 刮风下雨' : '大众麻将 · 可吃碰杠 · 自摸点炮都能胡')}</span>
      </div>

      <div className="mj-board">
        <Player s={state.seats[at(2)]} seat={at(2)} state={state} where="top" />
        <Player s={state.seats[at(3)]} seat={at(3)} state={state} where="left" />
        <Player s={state.seats[at(1)]} seat={at(1)} state={state} where="right" />

        {/* 中间：四家牌河 + 信息区 */}
        <div className="mj-center">
          {[2, 3, 1, 0].map((off) => {
            const s = state.seats[at(off)];
            const where = ['bottom', 'right', 'top', 'left'][off];
            return s ? <River key={off} discards={s.discards} where={where} hz={hz} isLast={last?.seat === at(off)} /> : null;
          })}
          <div className="mj-info">
            {state.phase === 'waiting' && (
              <div className="g-wait">
                <p>{T('四人全部准备后开始（{n}/4 人）', { n: state.seats.filter(Boolean).length })}</p>
                <button type="button" className={mine?.ready ? 'btn-ghost dark' : 'btn-primary'} onClick={() => send('table:ready')}>
                  {T(mine?.ready ? '取消准备' : '准 备')}
                </button>
              </div>
            )}
            {state.phase === 'playing' && (
              <>
                <div className="mj-wall">{T('剩')} {state.wallCount - (state.wallReserve || 0)}</div>
                {state.step === 'claim' && last && (
                  <div className="mj-last">
                    {T('{name} 打出', { name: state.seats[last.seat]?.name })}
                    <Tile tile={last.tile} size="normal" highlight />
                  </div>
                )}
                {turnName && <div className="mj-turn">{T('轮到 {name}', { name: turnName })}</div>}
                {state.step === 'swap' && <div className="mj-turn">{T('换三张：每人选 3 张同花色的牌')}</div>}
                {state.step === 'que' && <div className="mj-turn">{T('定缺：选一门不要的花色')}</div>}
              </>
            )}
          </div>
        </div>

        {/* 结算 */}
        {state.phase === 'handEnd' && r && r.sichuan && <ScResult state={state} r={r} signed={signed} />}
        {state.phase === 'handEnd' && r && !r.sichuan && (
          <div className="g-result mj-result">
            <h3>
              {r.winner === null ? T('流局')
                : r.winner === me ? T(r.selfDraw ? '🎉 你自摸了！' : '🎉 你胡了！')
                  : `${state.seats[r.winner]?.name} ${r.selfDraw ? T('自摸') : T('胡了 {name} 的牌', { name: state.seats[r.from]?.name })}`}
            </h3>
            {r.winner !== null && (
              <>
                <div className="mj-win-hand">
                  {sortTiles(r.hands[r.winner].hand).map((t) => (
                    <Tile key={t.id} tile={t} size="small" wild={isWildTile(t, hz)} highlight={r.tile && t.id === r.tile.id} />
                  ))}
                  <Melds melds={r.hands[r.winner].melds} />
                </div>
                {r.unitText === '倍' ? (
                  // 杭州麻将：倍数相乘
                  <p>
                    {r.fans.map((f) => (f.fan > 1 ? `${T(f.name)} ×${f.fan}` : T(f.name))).join(' · ')} · {T('共')} <b>×{r.total}</b>
                    {r.chengbao !== null && <><br />{T('三摊承包：{name} 包赔', { name: state.seats[r.chengbao]?.name })}</>}
                  </p>
                ) : (
                  <p>
                    {r.fans.filter((f) => f.fan).map((f) => `${T(f.name)} ${T('{n}番', { n: f.fan })}`).join(' · ')}
                    {r.selfDraw ? ` · ${T('自摸（三家付）')}` : ''} · {T('共')} <b>{r.total}</b> {T('番')}
                  </p>
                )}
              </>
            )}
            <ol>
              {state.seats.map((s, i) => s && (
                <li key={i}>
                  {state.dealer === i && <em className="mj-dealer">{dealerTag()}</em>}{s.name}：
                  <b className={r.delta[i] >= 0 ? 'gain' : 'loss'}>{signed(r.delta[i])}</b>
                </li>
              ))}
            </ol>
            <NextRound state={state} />
          </div>
        )}
      </div>

      {/* 底部：操作按钮、我的手牌与副露 */}
      <div className={`g-me ${canDiscard || o?.claim ? 'turn' : ''}`}>
        <div className="g-controls">
          {canDiscard && (
            <>
              <Countdown deadline={state.deadline} total={20000} compact />
              {o.hu && <button type="button" className="act allin" onClick={() => send('table:action', { type: 'hu' })}>{T('自摸 胡')}</button>}
              {state.canPiao && (
                <button type="button" className="act raise" title={T('打出一张财神不胡，下次摸牌爆头时倍数翻倍')}
                  onClick={() => send('table:action', { type: 'discard', tileId: hand.find((t) => isWildTile(t, hz)).id })}>
                  {T('飘财（下次爆头翻倍）')}
                </button>
              )}
              {o.kongs.map((id) => {
                const t = [...state.hand, state.drawn].find((x) => x && x.id === id);
                return (
                  <button key={id} type="button" className="act check" onClick={() => send('table:action', { type: 'kong', tileId: id })}>
                    {T('杠')} {t ? T(tileName(t)) : ''}
                  </button>
                );
              })}
              <button type="button" className="act raise" disabled={!selectedId}
                onClick={() => send('table:action', { type: 'discard', tileId: selectedId })}>{T('打出')}</button>
              <span className="g-waiting">{T('点一张牌选中，再点一次打出')}</span>
            </>
          )}
          {o?.swap && (
            <>
              <Countdown deadline={state.deadline} total={20000} compact />
              <button type="button" className="act raise" disabled={!swapOk}
                onClick={() => send('table:action', { type: 'swap', tileIds: swapSel })}>{T('换出这 3 张')}</button>
              <span className="g-waiting">{T(swapOk ? '已选好，点“换出”' : '选 3 张同一花色的牌（已帮你选好推荐的）')}</span>
            </>
          )}
          {o?.que && (
            <>
              <Countdown deadline={state.deadline} total={15000} compact />
              {['m', 'p', 's'].map((su) => (
                <button key={su} type="button" className={`act ${su === o.suggest ? 'raise' : 'check'}`}
                  onClick={() => send('table:action', { type: 'que', suit: su })}>{T('缺{s}', { s: SUIT_NAME[su] })}{su === o.suggest ? T('（推荐）') : ''}</button>
              ))}
              <span className="g-waiting">{T('缺的那门要先打光，打光前不能胡')}</span>
            </>
          )}
          {sc && state.phase === 'playing' && mine?.won && <span className="g-waiting">{T('你已经胡了，等其他人打完…')}</span>}
          {o?.claim && (
            <>
              <Countdown deadline={state.deadline} total={10000} compact />
              {o.hu && <button type="button" className="act allin" onClick={() => send('table:action', { type: 'hu' })}>{T('胡')}</button>}
              {o.kong && <button type="button" className="act check" onClick={() => send('table:action', { type: 'kong' })}>{T('杠')}</button>}
              {o.pung && <button type="button" className="act check" onClick={() => send('table:action', { type: 'pung' })}>{T('碰')}</button>}
              {o.chows.map((ids) => (
                <button key={ids.join()} type="button" className="act check mj-chow-btn"
                  onClick={() => send('table:action', { type: 'chow', tileIds: ids })}>
                  {T('吃')}
                  {sortTiles([...ids.map((id) => state.hand.find((t) => t.id === id)), last.tile]).map((t) => (
                    <Tile key={t.id} tile={t} size="mini" />
                  ))}
                </button>
              ))}
              <button type="button" className="act fold" onClick={() => send('table:action', { type: 'pass' })}>{T('过')}</button>
            </>
          )}
          {state.phase === 'playing' && !canDiscard && !o && !mine?.won && (
            <span className="g-waiting">{state.step === 'claim' ? T('等待其他玩家表态…')
              : state.step === 'swap' ? T('等待其他人换三张…') : state.step === 'que' ? T('等待其他人定缺…') : T('等待 {name} 出牌…', { name: turnName || '' })}</span>
          )}
          {canDiscard && state.mustQue && <span className="g-waiting mj-must">{T('请先打缺门（{s}）', { s: SUIT_NAME[state.mustQue] })}</span>}
        </div>
        <div className="mj-hand">
          {hand.map((t) => (
            <Tile key={t.id} tile={t} wild={isWildTile(t, hz)} selected={selectedId === t.id || swapSel.includes(t.id)}
              dim={blocked(t)}
              highlight={state.step === 'que' && (state.mySwapIn || []).includes(t.id)}
              onClick={canDiscard || o?.swap ? () => clickTile(t) : undefined} />
          ))}
          {state.drawn && (
            <span className="mj-drawn">
              <Tile tile={state.drawn} wild={isWildTile(state.drawn, hz)} dim={blocked(state.drawn)} highlight selected={selectedId === state.drawn.id}
                onClick={canDiscard ? () => clickTile(state.drawn) : undefined} />
            </span>
          )}
          {mine && <Melds melds={mine.melds} />}
        </div>
        <div className="g-me-name">
          {mine && <>{state.dealer === me && state.phase !== 'waiting' && <em className="mj-dealer">{dealerTag()}</em>}{mine.name}{mine.lastAction ? ` · ${T(mine.lastAction)}` : ''}</>}
          {que && <em className="mj-que">{T('缺{s}', { s: SUIT_NAME[que] })}</em>}
          {sc && mine?.won && <WonTag won={mine.won} />}
        </div>
      </div>
    </div>
  );
}

/** 四川麻将结算：每个人胡牌的番型、刮风下雨 / 查叫等明细、本局输赢 */
function ScResult({ state, r, signed }) {
  const me = state.mySeat;
  const names = state.seats.map((s) => s?.name || '');
  const counts = {};
  for (const e of r.events) if (['刮风', '下雨', '查叫', '花猪', '退税'].includes(e.type)) counts[e.type] = (counts[e.type] || 0) + 1;
  return (
    <div className="g-result mj-result">
      <h3>{r.winOrder.length ? (r.wins[me] ? T('🎉 你第 {n} 个胡牌！', { n: r.wins[me].order }) : T(r.draw ? '牌墙摸完，本局结束' : '本局结束')) : T('流局')}</h3>
      {r.winOrder.map((i) => {
        const w = r.wins[i];
        return (
          <p key={i}>
            {T('第 {n} 胡', { n: w.order })} <b>{names[i]}</b> {w.selfDraw ? T('自摸') : T('胡 {name}', { name: names[w.from] })}：
            {w.fans.filter((f) => f.fan).map((f) => `${T(f.name)} ${T('{n}番', { n: f.fan })}`).join(' · ') || T('平胡')} · {T('{n} 倍', { n: 2 ** w.fan })}
          </p>
        );
      })}
      {Object.keys(counts).length > 0 && <p className="mj-events">{Object.entries(counts).map(([k, n]) => `${T(k)} ${T('{n} 笔', { n })}`).join(' · ')}</p>}
      <ol>
        {state.seats.map((s, i) => s && (
          <li key={i}>
            {state.dealer === i && <em className="mj-dealer">{dealerTag()}</em>}{s.name}{r.wins[i] ? T('（第 {n} 胡）', { n: r.wins[i].order }) : ''}：
            <b className={r.delta[i] >= 0 ? 'gain' : 'loss'}>{signed(r.delta[i])}</b>
          </li>
        ))}
      </ol>
      <NextRound state={state} />
    </div>
  );
}
