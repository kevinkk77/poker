/**
 * @file 牌桌页：工具栏（离开按钮、桌名）+ 游戏界面 + 右侧聊天面板
 *
 * 根据路由参数 game 选择显示对应的游戏界面。牌桌状态来自全局 store（服务端推送）。
 * 工具栏显示余额、我在这桌赢了收的服务费率，人机对战时显示“不结算”标记。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useStore } from '../store.jsx';
import { ChatPanel } from '../components/common.jsx';
import { useGameSounds } from '../useGameSounds.js';
import { moneyTools } from '../money.jsx';
import { formatUsdt, formatAmount } from '../../../shared/currency.js';
import { tierOf } from '../../../shared/tiers.js';
import HoldemTable from '../games/HoldemTable.jsx';
import GuandanTable from '../games/GuandanTable.jsx';
import DoukouTable from '../games/DoukouTable.jsx';
import DoudizhuTable from '../games/DoudizhuTable.jsx';
import MahjongTable from '../games/MahjongTable.jsx';
import BlackjackTable from '../games/BlackjackTable.jsx';
import SlotsTable from '../games/SlotsTable.jsx';
import ShengjiTable from '../games/ShengjiTable.jsx';
import BoardTable from '../games/BoardTable.jsx';
import NiuniuTable from '../games/NiuniuTable.jsx';
import ZhajinhuaTable from '../games/ZhajinhuaTable.jsx';
import { GAME_NAMES } from '../gameNames.js';
import { useLeaveTable, leaveLabel } from '../useLeaveTable.js';
import { EffectLayer } from '../effects.jsx';
import RulesModal from '../components/RulesModal.jsx';
import { SoundToggles } from '../components/TopBar.jsx';
import { copyText } from '../components/RechargePanel.jsx';
import { confirmDialog } from '../dialog.jsx';
import { T } from '../i18n.js';

/** 游戏中文名 */
const NAMES = GAME_NAMES;

/** 游戏 → 牌桌界面组件 */
const VIEWS = {
  holdem: HoldemTable, guandan: GuandanTable, doukou: DoukouTable, doudizhu: DoudizhuTable, mahjong: MahjongTable, hzmahjong: MahjongTable, scmahjong: MahjongTable, shengji: ShengjiTable,
  niuniu: NiuniuTable, zhajinhua: ZhajinhuaTable,
  gomoku: BoardTable, xiangqi: BoardTable, junqi: BoardTable, go: BoardTable,
  blackjack: BlackjackTable, slots: SlotsTable,
};

/**
 * 手机竖屏时的横屏提示（只在竖屏窄屏下由 CSS 显示）。
 * 支持全屏 API 的浏览器（多数安卓浏览器）可以一键全屏并锁定横屏；
 * iPhone 的 Safari 不支持网页全屏，提示用户旋转手机，或“添加到主屏幕”后从桌面图标打开。
 */
function RotateHint() {
  const canFull = typeof document !== 'undefined' && document.fullscreenEnabled;
  const goLandscape = async () => {
    try {
      await document.documentElement.requestFullscreen();
      await window.screen.orientation?.lock?.('landscape');
    } catch { /* 浏览器不支持锁定方向时，用户手动旋转即可 */ }
  };
  return (
    <div className="rotate-hint">
      <div className="rotate-phone">📱</div>
      <p>{T('请把手机横过来玩')}</p>
      <small>{T('牌桌在横屏下显示更完整')}</small>
      {canFull && <button type="button" className="btn-primary" onClick={goLandscape}>{T('全屏横屏')}</button>}
    </div>
  );
}

export default function TablePage() {
  const { game, id } = useParams();
  const { table, send, emit, connected, user, chat, notify } = useStore();
  // 窄屏下聊天是抽屉：打开 / 关闭，关闭期间统计未读的聊天消息（不含系统消息）
  const [chatOpen, setChatOpen] = useState(false);
  const [showRules, setShowRules] = useState(false); // 玩法说明弹窗
  const closeRules = useCallback(() => setShowRules(false), []);
  const seenChat = useRef(chat.length);
  if (chatOpen) seenChat.current = chat.length;
  const unread = chatOpen ? 0 : chat.slice(seenChat.current).filter((m) => !m.system).length;
  const nav = useNavigate();
  useGameSounds(table); // 根据牌桌变化播放音效与语音

  // 进入页面（或重连）时，主动请求一次最新牌桌状态
  useEffect(() => {
    if (connected) emit('table:sync');
  }, [connected, emit]);

  // 已不在这张桌子上（比如直接打开了别人的牌桌链接、或已被移出），回到大厅。
  // 刚进入页面时状态可能还没到，所以等 1.5 秒再判断。
  useEffect(() => {
    if (!connected) return undefined;
    const t = setTimeout(() => {
      if (!table || table.game !== game || String(table.id) !== id) nav('/');
    }, table ? 0 : 1500);
    return () => clearTimeout(t);
  }, [table, game, id, nav, connected]);

  /** 离开牌桌（先确认后果），回到大厅 */
  const leave = useLeaveTable();

  if (!table || table.game !== game) return <div className="splash">{T('正在进入牌桌…')}</div>;

  // 只有桌上只剩我一个真人、有空位、不在牌局中时，才能叫机器人一次坐满（服务端算好的 canBots）
  const canAddBots = !!table.canBots;
  // 托管：支持托管的游戏、我已入座、牌局已开始（等待阶段不显示）
  const myAuto = table.mySeat >= 0 && !!table.auto?.[table.mySeat];
  const canAuto = !!table.trustee && table.mySeat >= 0 && table.phase !== 'waiting';

  /**
   * 邀请好友：服务端把这桌设为好友房、给出邀请码（和我的推荐码），拼成链接让玩家复制发给好友。
   * 好友打开 /join/游戏/桌号/邀请码 直接坐到这桌（没登录的先登录 / 注册）。
   */
  const invite = async () => {
    const r = await send('table:invite');
    if (!r?.ok) return;
    const link = `${window.location.origin}/join/${r.game}/${r.id}/${r.code}${r.ref ? `?ref=${r.ref}` : ''}`;
    const text = T('来趣玩游戏大厅和我一起玩{game}！点开链接直接坐到我这桌：{link}', { game: NAMES[game], link });
    const ok = await confirmDialog({
      icon: '👥', title: '邀请好友一起玩', okText: '复制邀请', cancelText: '关闭',
      message: (
        <div className="invite-box">
          <p>{T('这桌已设为好友房：只有拿到链接的人能加入，大家都离开后自动解除。')}</p>
          <textarea readOnly value={text} rows={3} onFocus={(e) => e.target.select()} />
        </div>
      ),
    });
    if (ok) notify(T(await copyText(text) ? '邀请已复制，发给好友吧' : '复制失败，请长按上面的文字手动复制'), 'success');
  };

  // 幸运7一人一台、和平台对赌：没有同桌的人，不需要聊天和邀请好友
  const solo = game === 'slots';

  return (
    <div className={`table-page tier-${tierOf(table.tier).key} ${solo ? 'solo' : ''}`}>
      <div className="table-main">
        <div className="table-toolbar">
          <button type="button" className="btn-ghost dark" onClick={leave}>← {leaveLabel(game)}</button>
          <span className="table-title">
            {NAMES[game]} · {T(game === 'slots' ? '{n}号机' : '{n}号桌', { n: table.id })}
          </span>
          <span className="tb-tier" title={T('输赢 ×{n}', { n: tierOf(table.tier).mult })}>{T(tierOf(table.tier).name)}</span>
          {table.practice && <span className="tb-practice" title={T('人机对战不结算趣豆，也不收服务费')}>{T('🤖 人机对战 · 不结算')}</span>}
          {!table.practice && table.rakeFree > 0 && <span className="tb-fee" title={T('你的趣豆少于 {n}，这一局赢了不收服务费', { n: formatAmount(table.rakeFree) })}>{T('免服务费')}</span>}
          {!table.practice && table.rakePct > 0 && <span className="tb-fee" title={T('每局结束后，赢家按这一局的净盈利收服务费，输家不收（已按你的 VIP 折扣算）')}>{T('服务费 {n}%', { n: table.rakePct })}</span>}
          {table.invite && <span className="tb-friend" title={T('只有拿到邀请链接的人能加入')}>{T('🔒 好友房')}</span>}
          {/* 手机横屏时顶栏隐藏，在这里显示余额 */}
          <span className="tb-balance">🫘 {moneyTools(user).fmt(user?.coins || 0)}{user?.usdt > 0 && <> · ₮ {formatUsdt(user.usdt)}</>}</span>
 <SoundToggles />
          <button type="button" className="btn-ghost dark rules-toggle" onClick={() => setShowRules(true)} title={T('玩法说明')}>📖<span className="lbl"> {T('玩法')}</span></button>
          {/* 窄屏才显示：打开聊天抽屉 */}
          {!solo && (
            <button type="button" className="btn-ghost dark chat-toggle" onClick={() => setChatOpen(true)}>
              💬<span className="lbl"> {T('聊天')}</span>{unread > 0 && <span className="badge">{unread > 9 ? '9+' : unread}</span>}
            </button>
          )}
          {!solo && !table.practice && table.mySeat >= 0 && (
            <button type="button" className="btn-ghost dark invite-toggle" onClick={invite} title={T('生成邀请链接发给好友，好友点开直接坐到这桌')}>👥<span className="lbl"> {T('邀请好友')}</span></button>
          )}
          {canAddBots && (
            <button type="button" className="btn-bot" onClick={() => send('table:fillBots')}>{T('🤖 机器人坐满开局')}</button>
          )}
          {canAuto && !myAuto && (
            <button type="button" className="btn-ghost dark auto-toggle" onClick={() => send('table:auto', { on: true })} title={T('让机器人替你出牌，可以随时取消')}>
              🤖<span className="lbl"> {T('托管')}</span>
            </button>
          )}
        </div>
        {(() => { const View = VIEWS[game]; return View ? <View state={table} /> : null; })()}
        {/* 托管中：盖住手牌区，防止和机器人抢着操作；点“取消托管”恢复手动 */}
        {myAuto && (
          <div className="auto-mask">
            <div className="auto-box">
              <span className="auto-icon">🤖</span>
              <span>{T('托管中，机器人正在替你出牌')}</span>
              <button type="button" className="btn-primary" onClick={() => send('table:auto', { on: false })}>{T('取消托管')}</button>
            </div>
          </div>
        )}
        <EffectLayer />
      </div>
      {/* 宽屏：聊天固定在右侧；窄屏：右侧滑出的抽屉 */}
      {!solo && chatOpen && <div className="chat-mask" onClick={() => setChatOpen(false)} />}
      {!solo && (
        <div className={`chat-drawer ${chatOpen ? 'open' : ''}`}>
          <ChatPanel onClose={() => setChatOpen(false)} />
        </div>
      )}
      {showRules && <RulesModal game={game} tier={table.tier} onClose={closeRules} />}
      <RotateHint />
    </div>
  );
}
