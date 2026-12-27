/**
 * @file 顶部栏：平台标志、连接状态、当前用户与趣豆 / USDT 余额、消息（带未读数）、小喇叭，
 * 点趣豆进个人中心「财富」（兑换、流水），点 USDT 进「充值」（牌桌上打开充值弹窗）；不再单独放充值按钮，
 * 最右边是退出（点了先弹确认框，防误点）
 *
 * 提现在个人中心「提现」页（顶栏不放提现按钮）。
 *
 * 音效 / 语音 / 特效开关（SoundToggles）只在牌桌工具栏里显示（TablePage）。
 */
import { confirmLogout } from '../dialog.jsx';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { soundSettings, sfx } from '../sound.js';
import { useStore } from '../store.jsx';
import { formatCoins } from '../api.js';
import { formatUsdt } from '../../../shared/currency.js';
import { Avatar } from './common.jsx';
import { HornPanel, HornButton } from './Notices.jsx';
import { MessageButton } from './MessageCenter.jsx';
import { VipChip, VipFrame } from './VipBadge.jsx';
import { T } from '../i18n.js';

/** 音效、语音、特效开关（设置保存在浏览器本地；放在牌桌工具栏） */
export function SoundToggles() {
  const [s, setS] = useState(soundSettings.get());
  useEffect(() => soundSettings.subscribe(setS), []);
  return (
    <div className="sound-toggles">
      <button type="button" className={s.sfx ? 'on' : ''} title={T(s.sfx ? '关闭音效' : '打开音效')}
        onClick={() => { soundSettings.set({ sfx: !s.sfx }); if (!s.sfx) setTimeout(() => sfx.play('chips'), 0); }}>
        {s.sfx ? '🔊' : '🔇'}<span className="lbl"> {T('音效')}</span>
      </button>
      <button type="button" className={s.voice ? 'on' : ''} title={T(s.voice ? '关闭语音播报' : '打开语音播报')}
        onClick={() => soundSettings.set({ voice: !s.voice })}>
        {s.voice ? '🗣️' : '🤐'}<span className="lbl"> {T('语音')}</span>
      </button>
      <button type="button" className={s.fx ? 'on' : ''} title={T(s.fx ? '关闭特效' : '打开特效')}
        onClick={() => soundSettings.set({ fx: !s.fx })}>
        {s.fx ? '✨' : '▫️'}<span className="lbl"> {T('特效')}</span>
      </button>
    </div>
  );
}

export default function TopBar() {
  const { user, logout, connected, table, setRechargeOpen } = useStore();
  const nav = useNavigate();
  const [horn, setHorn] = useState(false); // 小喇叭弹窗
  // USDT 余额：在牌桌上时打开充值弹窗（离不开牌桌）；否则进个人中心的充值页
  const recharge = () => (table ? setRechargeOpen(true) : nav('/me/recharge'));
  return (
    <header className="topbar">
      {/* 点击标志回到大厅 */}
      <Link to="/" className="brand">
        <span className="brand-logo">🎲</span>
        <span>{T('趣玩游戏大厅')}</span>
      </Link>
      <div className="topbar-info">
        {/* 窄屏只留圆点（文字在 title 里） */}
        <span className={`conn ${connected ? 'on' : 'off'}`} title={T(connected ? '已连接' : '连接中…')}>●<span className="conn-txt"> {T(connected ? '已连接' : '连接中…')}</span></span>
      </div>
      <div className="topbar-user">
        {/* 牌桌上不能进个人中心（会被自动带回牌桌），所以只在不在桌上时做成链接 */}
        {table ? (
          <span className="me-link"><VipFrame level={user.vip}><Avatar id={user.avatar} size={32} /></VipFrame><span className="nick">{user.nickname}</span><VipChip level={user.vip} /></span>
        ) : (
          // 还没绑定邮箱：头像右上角一个小红点 + 提示气泡，点了直接去“设置”页绑定
          <Link to={user.emailVerified ? '/me' : '/me/settings'} className={`me-link ${user.emailVerified ? '' : 'need-email'}`}
            title={T(user.emailVerified ? '个人中心' : '为了账户安全，请绑定邮箱：只有通过邮箱才能找回密码')}>
            <span className="me-ava">
              <VipFrame level={user.vip}><Avatar id={user.avatar} size={32} /></VipFrame>
              {!user.emailVerified && <i className="me-dot" aria-label={T('未绑定邮箱')}>!</i>}
            </span>
            <span className="nick">{user.nickname}</span><VipChip level={user.vip} />
            {!user.emailVerified && <span className="me-tip">{T('🔒 为了账户安全，请绑定邮箱')}<br />{T('只有通过邮箱才能找回密码')}</span>}
          </Link>
        )}
        {/* 趣豆：不在牌桌上时点击进个人中心“财富”（兑换、流水） */}
        {table ? <span className="coins" title={T('趣豆')}>🫘 {formatCoins(user.coins)}</span>
          : <button type="button" className="coins" title={T('趣豆，点击查看财富、兑换')} onClick={() => nav('/me/wealth')}>🫘 {formatCoins(user.coins)}</button>}
        {/* USDT 余额：点击充值（牌桌上打开充值弹窗） */}
        <button type="button" className="coins usdt" title={T('USDT 余额，点击充值')} onClick={recharge}>₮ {formatUsdt(user.usdt)}</button>
        <MessageButton />
        <HornButton onClick={() => setHorn(true)} />
        {/* 退出放最右边，点了先弹确认框；窄屏只留图标 */}
        <button type="button" className="btn-ghost btn-logout" title={T('退出登录')} onClick={() => confirmLogout(logout)}>
          <span className="lo-ico" aria-hidden="true">⏏</span><span className="lo-txt">{T('退出')}</span>
        </button>
      </div>
      {horn && <HornPanel onClose={() => setHorn(false)} />}
    </header>
  );
}
