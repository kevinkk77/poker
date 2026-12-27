/**
 * @file 游戏大厅页（仿 QQ 游戏大厅布局）
 *
 *   ┌──────────┬─────────────────────────────┬───────────────┐
 *   │ 游戏列表 │  当前游戏的桌子（圆桌+座位）   │ 财富/今日/总赢 │
 *   └──────────┴─────────────────────────────┴───────────────┘
 *
 * 点击空座位即入座；“快速开始”自动找一张有空位的桌子；
 * 想和机器人玩：先入座，再在牌桌上点空位或工具栏的“🤖 机器人坐满开局”（扑克、麻将类）；“其他”栏的游戏（21点、幸运7）都是和平台对赌，直接入座即可。
 * 左侧游戏列表按“扑克 / 麻将 / 其他”三大栏分组（分类和游戏列表来自服务端，下架的游戏不会出现），每栏可以折叠。
 * 入座成功后服务端会推送牌桌状态，App 中的 TableRedirect 会自动跳转到牌桌页。
 *
 * 入座不收费；真人对局赢家按盈利收服务费（费率按场次，大厅数据里的 rake，VIP 铂金起打折），场次标签上显示按自己 VIP 折扣后的费率（和平台对赌的游戏不显示）；
 * 人机对战不结算趣豆。服务费规则写在玩法说明的“平台规则”里，入座前不再弹框说明。
 * 有机器人的桌子（别人的人机对战）不能入座。
 *
 * 场次：桌子分普通场 / 中级场 / 高级场 / VIP 场，桌子列表上方的标签切换；快速开始按趣豆余额和 VIP 等级自动选场次
 * （星钻 VIP14 以上且够 1000 万进 VIP 场，够 1000 万进高级场，够 10 万进中级场，否则普通场）。普通场以外只能真人对战，没有机器人。
 * 中级、高级场有趣豆余额门槛，余额不够点入座直接弹“是否去充值”（服务端也会拒绝）；余额够更高场次却点了低场次的桌，
 * 先问“您的趣豆余额已达到中级场门槛，是否进入中级场？”，是 → 快速进那个场次，否 → 照常坐这张桌。不同场次桌子底色不同。
 *
 * 右侧三个榜单（和窄屏底部的“排行”标签）暂时关掉：玩家还不多，榜单容易让人看出活跃用户少。
 * 以后要恢复，把 SHOW_RANKS 改成 true 即可。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { lobbyPick, setLobbyPick } from '../lobbyPick.js';
import { useStore } from '../store.jsx';
import { api, formatCoins } from '../api.js';
import { Avatar } from '../components/common.jsx';
import { GAME_ICON } from '../gameNames.js';
import RulesModal from '../components/RulesModal.jsx';
import { confirmDialog } from '../dialog.jsx';
import { TIERS, tierOf, tierFor, tierMinText, tierDenied, vipOk } from '../../../shared/tiers.js';
import { rakePct } from '../../../shared/rake.js';
import { formatAmount } from '../../../shared/currency.js';
import { VIP_GROUPS, vipInfo } from '../../../shared/vip.js';
import { T, bigNum } from '../i18n.js';

/**
 * 游戏介绍里的金额写成 {数字}（普通场的数额），按场次倍数放大后显示：中级场 {20} → 200
 * @param {string} desc 服务端 GAMES 里的 desc
 * @param {number} mult 当前场次的倍数
 */
export const descFor = (desc, mult = 1) => String(desc || '').replace(/\{(\d+)\}/g, (_, n) => formatAmount(Number(n) * mult));

/** 是否显示右侧榜单（财富榜、今日赢豆榜、总赢豆榜） */
const SHOW_RANKS = false;

/**
 * 第 i 个座位在圆桌周围的位置（相对桌子区域的百分比）。
 * 座位按角度均匀分布，第 0 个在正下方，顺时针排列。
 */
function seatPos(i, n) {
  const angle = (Math.PI * 2 * i) / n + Math.PI / 2;
  return { left: `${50 + 42 * Math.cos(angle)}%`, top: `${50 + 40 * Math.sin(angle)}%` };
}

/**
 * 大厅中的一张桌子。
 * @param {object} props
 * @param {object} props.t     桌子概况（来自 lobby.tables[game]）
 * @param {(tableId:number, seat:number) => void} props.onSit 点击空座位时调用
 */
function TableCard({ t, onSit }) {
  const { user } = useStore();
  // 服务端发来的昵称是脱敏的（张*丰），自己的显示全称
  const nameOf = (s) => (s.userId === user?.id ? user.nickname : s.name);
  const tierCls = `tier-${t.tier || 'normal'}`;
  // 幸运7：一人一台，显示成机器
  if (t.game === 'slots') {
    const s = t.seats[0];
    return (
      <button type="button" className={`slot-card ${tierCls} ${s ? 'taken' : ''}`} onClick={() => !s && onSit(t.id, 0)}>
        <span className="slot-card-top">🎰</span>
        <b>{T('{n}号机', { n: t.id })}</b>
        {s ? <span className="slot-card-user"><Avatar id={s.avatar} size={20} />{nameOf(s)}</span> : <span className="slot-card-free">{T('空闲 · 点击开玩')}</span>}
      </button>
    );
  }
  const n = t.maxSeats;
  const count = t.seats.filter(Boolean).length;
  const botTable = t.seats.some((s) => s && s.bot); // 别人的人机对战，不能入座
  const locked = !!t.locked; // 好友房：只能通过邀请链接加入
  return (
    <div className={`lobby-table ${tierCls} ${t.playing ? 'playing' : ''} ${botTable ? 'bot-table' : ''} ${locked ? 'friend-table' : ''}`}>
      <div className="lobby-table-ring">
        <div className="lobby-table-center">
          <b>{T('{n}号桌', { n: t.id })}</b>
          <small>{T(botTable ? '人机对战' : locked ? '🔒 好友房' : t.playing ? '游戏中' : count ? '等待中' : '空闲')}</small>
        </div>
        {t.seats.map((s, i) => (
          <button
            key={i}
            type="button"
            className={`chair ${s ? 'taken' : botTable || locked ? 'locked' : 'free'}`}
            style={seatPos(i, n)}
            title={s ? nameOf(s) : T(botTable ? '人机对战中，不能入座' : locked ? '好友房，要通过邀请链接加入' : '点击入座')}
            disabled={!s && (botTable || locked)}
            onClick={() => !s && !botTable && !locked && onSit(t.id, i)}
          >
            {s ? <Avatar id={s.avatar} size={30} /> : <span className="chair-empty">+</span>}
            {s && <span className="chair-name">{nameOf(s)}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

export default function Lobby() {
  const { lobby, user, send, notify, setLowCoins, watchGame } = useStore();
  // 左侧当前选中的游戏、当前场次：从牌桌回来时停在刚才那桌的游戏和场次（lobbyPick.js），
  // 否则默认左侧排在最前面的游戏（顺序后台可调）的普通场
  const [game, setGame] = useState(() => lobbyPick().game || '');
  const [tier, setTier] = useState(() => tierOf(lobbyPick().tier).key);
  const [collapsed, setCollapsed] = useState({}); // 折叠了哪些分类
  const [board, setBoard] = useState([]); // 财富榜
  const [daily, setDaily] = useState([]); // 今日赢豆榜（只有今天净赢的玩家）
  const [total, setTotal] = useState([]); // 总赢豆榜（累计净赢的玩家）
  const [showRules, setShowRules] = useState(false); // 玩法说明弹窗
  const closeRules = useCallback(() => setShowRules(false), []);
  const [mtab, setMtab] = useState('tables'); // 窄屏（手机 / 平板）底部标签：tables 游戏 / me 排行榜

  // 记住当前选中的游戏和场次（刷新页面、从个人中心回来时还停在这里）
  useEffect(() => { setLobbyPick({ game, tier }); }, [game, tier]);

  // 刚离开牌桌回到大厅：余额不够这个场次的门槛（比如在高级场输了），弹“是否去充值”。
  // 稍等一会儿再查：离桌时德州的筹码退回钱包，余额随后才更新到 user
  const userRef = useRef(user);
  userRef.current = user;
  useEffect(() => {
    if (!lobbyPick().check) return undefined;
    setLobbyPick({ check: false });
    const t = setTimeout(() => {
      const u = userRef.current;
      const tr0 = tierOf(lobbyPick().tier);
      const denied = tierDenied(tr0, u?.coins, u?.vip);
      if (!denied) return;
      if (!vipOk(tr0, u?.vip)) notify(T(denied));
      else setLowCoins(T('{reason}，充值后才能继续在{tier}游戏', { reason: T(denied), tier: T(tr0.name) }));
    }, 800);
    return () => clearTimeout(t);
  }, [notify, setLowCoins]);

  // 还没选过，或者记住的游戏已经下架、不存在了：选左侧排在最前面的游戏（按分类分组后的第一个）
  useEffect(() => {
    if (!lobby?.games || lobby.games.some((g) => g.key === game && g.available)) return;
    const first = (lobby.categories || []).flatMap((c) => lobby.games.filter((g) => g.category === c.key && g.available))[0]
      || lobby.games.find((g) => g.available);
    if (first) setGame(first.key);
  }, [lobby?.games, lobby?.categories, game]);

  // 只订阅当前选中游戏的桌子列表；离开大厅时取消
  useEffect(() => {
    if (!game) return undefined;
    watchGame(game);
    return () => watchGame(null);
  }, [game, watchGame]);

  // 加载财富榜、今日赢豆榜、总赢豆榜（服务端各给最多 10 人），并每 30 秒刷新一次
  useEffect(() => {
    if (!SHOW_RANKS) return undefined;
    const load = () => api('/leaderboard').then((d) => { setBoard(d.list); setDaily(d.daily || []); setTotal(d.total || []); }).catch(() => {});
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, []);

  if (!lobby || !game) return <div className="splash">{T('正在连接游戏服务器…')}</div>;
  const meta = lobby.games.find((g) => g.key === game);
  const tables = (lobby.tables?.[game] || []).filter((t) => (t.tier || 'normal') === tier);
  const tr = tierOf(tier);

  /** 能不能进当前场次：VIP 等级不够直接提示；余额不够就弹“是否去充值” */
  const enough = () => {
    const denied = tierDenied(tr, user?.coins, user?.vip);
    if (!denied) return true;
    if (!vipOk(tr, user?.vip)) notify(T('{reason}，升级到星钻再来吧', { reason: T(denied) }));
    else setLowCoins(T('{reason}，充值后再来吧', { reason: T(denied) }));
    return false;
  };
  /**
   * 入座指定桌子的指定座位。余额够更高场次的（如 10 万 ~ 1000 万的点了普通场的桌），先问一句要不要去更高的场次：
   * 选“是”快速进那个场次的桌，选“否”照常坐下选的这张桌。
   */
  const sit = async (tableId, seat) => {
    if (!enough()) return;
    const best = tierFor(user?.coins, user?.vip);
    if (best.min > tr.min) {
      const go = await confirmDialog({
        icon: '💎',
        title: T(best.minVip ? '您已满足{tier}的门槛，是否进入{tier}？' : '您的趣豆余额已达到{tier}门槛，是否进入{tier}？', { tier: T(best.name) }),
        message: T(best.minVip ? '{tier}输赢 ×{mult}，只对星钻（VIP{vip}）及以上、趣豆 {min}以上的玩家开放。' : '{tier}输赢 ×{mult}，对手同样是趣豆 {min}以上的玩家。', { tier: T(best.name), mult: best.mult, vip: best.minVip, min: bigNum(best.min) }),
        okText: T('是，进入{tier}', { tier: T(best.name) }),
        cancelText: T('否，留在{tier}', { tier: T(tr.name) }),
      });
      if (go) {
        send('table:quick', { game, tier: best.key });
        return;
      }
    }
    send('table:sit', { game, tableId, seat });
  };
  /** 快速开始：不指定场次，服务端按趣豆余额自动进够得上的最高场次（满了往下一级找） */
  /** 场次标签上的服务费：按我的 VIP 折扣后的实际费率；和平台对赌的游戏不收，不显示 */
  const feeText = (k) => {
    const pct = rakePct(lobby.rake?.[k] ?? 0, user?.vip || 0);
    return pct > 0 ? T('赢家服务费 {n}%', { n: pct }) : T('免服务费');
  };
  const quick = () => send('table:quick', { game });

  return (
    <div className={`lobby ${SHOW_RANKS ? '' : 'no-side'}`} data-mtab={mtab}>
      {/* 左栏：游戏列表 */}
      <aside className="game-tree">
        <div className="panel-title">{T('游戏列表')}</div>
        {(lobby.categories || []).map((cat) => {
          const list = lobby.games.filter((g) => g.category === cat.key);
          const open = !collapsed[cat.key];
          return (
            <div key={cat.key} className="game-cat">
              {/* 分类标题：点击折叠 / 展开 */}
              <button type="button" className="game-cat-title"
                onClick={() => setCollapsed({ ...collapsed, [cat.key]: open })}>
                <span>{cat.icon} {T(cat.name)}</span>
                <span className="cat-count">{open ? '▾' : '▸'}</span>
              </button>
              {open && list.map((g) => (
                <button
                  key={g.key}
                  type="button"
                  className={`game-item ${g.key === game ? 'active' : ''} ${g.available ? '' : 'disabled'}`}
                  onClick={() => (g.available ? setGame(g.key) : notify(T('{game}即将上线，敬请期待', { game: T(g.name) })))}
                >
                  <span className="game-icon">{GAME_ICON[g.key]}</span>
                  <span className="game-name">{T(g.name)}</span>
                  {!g.available && <span className="game-count">{T('即将上线')}</span>}
                </button>
              ))}
            </div>
          );
        })}
      </aside>

      {/* 中间：桌子列表 */}
      <main className="lobby-main">
        <div className="lobby-head">
          <div>
            <h2>{GAME_ICON[game]} {T(meta?.name)}</h2>
            <p>{descFor(T(meta?.desc), tr.mult)}</p>
          </div>
          <div className="lobby-actions">
            <button type="button" className="btn-ghost dark btn-lg" onClick={() => setShowRules(true)}>{T('📖 玩法说明')}</button>
            <button type="button" className="btn-primary btn-lg" onClick={quick} title={T('按趣豆余额自动进对应场次：10 万以上中级场，1000 万以上高级场，星钻（VIP14）以上且 1000 万以上 VIP 场')}>{T(game === 'slots' ? '🎰 找台空机器' : '⚡ 快速开始')}</button>
          </div>
        </div>
        <div className="tier-tabs">
          {TIERS.map((t) => (
            <button key={t.key} type="button" className={`tier-tab tier-${t.key} ${t.key === tier ? 'on' : ''} ${t.open ? '' : 'soon'}`}
              onClick={() => (t.open ? setTier(t.key) : notify(T('{tier}即将开放，敬请期待', { tier: T(t.name) })))}>
              <b>{T(t.name)}</b>
              <small>{!t.open ? T('即将开放') : t.min ? (t.minVip ? T('VIP{n} {group}及以上 · ', { n: t.minVip, group: T(VIP_GROUPS[vipInfo(t.minVip).group].name) }) : '') + T('{min}趣豆起', { min: bigNum(t.min) }) : T('有趣豆即可')}</small>
              {t.open && meta && meta.category !== 'macau' && <small className="tier-fee">{feeText(t.key)}</small>}
            </button>
          ))}
        </div>
        <div className={`table-grid tier-${tier}`}>
          {tables.map((t) => <TableCard key={t.id} t={t} onSit={sit} />)}
        </div>
        {showRules && <RulesModal game={game} tier={tier} onClose={closeRules} />}
      </main>

      {/* 右栏：财富榜、今日赢豆榜、总赢豆榜（各最多 10 人） */}
      {SHOW_RANKS && (
      <aside className="lobby-side">
        <div className="leaderboard">
          <div className="panel-title">{T('🏆 财富榜')}</div>
          {board.slice(0, 10).map((u, i) => (
            <div key={u.id} className={`rank-row ${u.id === user.id ? 'me' : ''}`}>
              <span className={`rank-no r${i + 1}`}>{i + 1}</span>
              <Avatar id={u.avatar} size={24} />
              <span className="rank-name">{u.nickname}</span>
              <span className="rank-coins">{formatCoins(u.coins)}</span>
            </div>
          ))}
        </div>
        <div className="leaderboard">
          <div className="panel-title">{T('🔥 今日赢豆榜')}</div>
          {daily.length === 0 && <div className="rank-empty">{T('今天还没有人赢豆，快去上榜吧')}</div>}
          {daily.slice(0, 10).map((u, i) => (
            <div key={u.id} className={`rank-row ${u.id === user.id ? 'me' : ''}`}>
              <span className={`rank-no r${i + 1}`}>{i + 1}</span>
              <Avatar id={u.avatar} size={24} />
              <span className="rank-name">{u.nickname}</span>
              <span className="rank-coins gain">+{formatCoins(u.net)}</span>
            </div>
          ))}
        </div>
        <div className="leaderboard">
          <div className="panel-title">{T('💎 总赢豆榜')}</div>
          {total.length === 0 && <div className="rank-empty">{T('还没有人上榜，赢豆就有机会')}</div>}
          {total.slice(0, 10).map((u, i) => (
            <div key={u.id} className={`rank-row ${u.id === user.id ? 'me' : ''}`}>
              <span className={`rank-no r${i + 1}`}>{i + 1}</span>
              <Avatar id={u.avatar} size={24} />
              <span className="rank-name">{u.nickname}</span>
              <span className="rank-coins gain">+{formatCoins(u.net)}</span>
            </div>
          ))}
        </div>
      </aside>
      )}

      {/* 窄屏底部标签栏（宽屏隐藏）：在“桌子列表”和“排行榜”之间切换 */}
      {SHOW_RANKS && (
      <nav className="m-tabbar">
        <button type="button" className={mtab === 'tables' ? 'on' : ''} onClick={() => setMtab('tables')}>🎮<span>{T('游戏')}</span></button>
        <button type="button" className={mtab === 'me' ? 'on' : ''} onClick={() => setMtab('me')}>🏆<span>{T('排行')}</span></button>
      </nav>
      )}
    </div>
  );
}
