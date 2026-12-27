/**
 * @file 全服广播的显示和发送
 *
 *   - AnnouncementBar：系统公告（后台发布，最多 10 条），大厅、个人中心顶部轮流显示，
 *     普通公告蓝字、重要公告橙字；玩家不能关掉，后台删除后才消失
 *   - HornBar：小喇叭，所有页面（包括牌桌）顶部中间一条条显示，每条停留几秒
 *   - HornButton / HornPanel：顶栏的小喇叭按钮和发送弹窗（200 趣豆一次，每天 5 次）
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../store.jsx';
import { api } from '../api.js';
import { HORN_MAX_LEN } from '../../../shared/currency.js';
import { vipInfo, hornQuota } from '../../../shared/vip.js';
import { VipBadge } from './VipBadge.jsx';
import { Avatar } from './common.jsx';
import { T, dateLocale } from '../i18n.js';

/** 公告每条显示几秒 */
const ROTATE_MS = 5000;
/** 小喇叭每条显示几秒 */
const HORN_MS = 8000;

export function AnnouncementBar() {
  const { announcements: list } = useStore();
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  // 公告列表的“签名”（id + 修改时间）：有变化时从第一条重新开始
  const sig = list.map((a) => `${a.id}:${a.updatedAt || a.at}`).join(',');

  useEffect(() => { setI(0); }, [sig]);
  useEffect(() => {
    if (list.length < 2 || paused) return undefined;
    const t = setInterval(() => setI((x) => (x + 1) % list.length), ROTATE_MS);
    return () => clearInterval(t);
  }, [list.length, paused, sig]);

  if (!list.length) return null;
  const a = list[i % list.length];
  const go = (d) => setI((x) => (x + d + list.length) % list.length);
  return (
    <div className="notice-bar" role="status" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <span className="notice-icon" aria-hidden>📢</span>
      <span key={a.id} className={`notice-text ${a.level === 'warn' ? 'warn' : 'info'}`}>{T(a.text)}</span>
      {list.length > 1 && (
        <span className="notice-nav">
          <button type="button" onClick={() => go(-1)} aria-label={T('上一条')}>‹</button>
          <span>{(i % list.length) + 1}/{list.length}</span>
          <button type="button" onClick={() => go(1)} aria-label={T('下一条')}>›</button>
        </span>
      )}
    </div>
  );
}

/** 顶栏的小喇叭按钮 */
export function HornButton({ onClick }) {
  return (
    <button type="button" className="btn-horn" title={T('小喇叭：花趣豆向全服广播一条消息')} onClick={onClick}>
      📣<span className="lbl"> {T('喇叭')}</span>
    </button>
  );
}

export function HornBar() {
  const { horns, setHorns } = useStore();
  const h = horns[0];
  // 当前这条显示够时间后出队，显示下一条
  useEffect(() => {
    if (!h) return undefined;
    const t = setTimeout(() => setHorns((q) => q.filter((x) => x.id !== h.id)), HORN_MS);
    return () => clearTimeout(t);
  }, [h, setHorns]);
  if (!h) return null;
  if (h.vip) { // 星钻以上进大厅的全服广播：徽章 + 整句话，按段位配色
    const g = vipInfo(h.vip).group;
    return (
      <div className={`horn-bar horn-vip vip-${g}`} role="status" key={h.id}>
        <VipBadge level={h.vip} size={26} />
        <span className="horn-text">{h.text}</span>
        {horns.length > 1 && <small className="horn-more">+{horns.length - 1}</small>}
      </div>
    );
  }
  return (
    <div className="horn-bar" role="status" key={h.id}>
      <span className="horn-icon" aria-hidden>📣</span>
      <Avatar id={h.avatar} size={20} />
      <b className="horn-name">{h.name}：</b>
      <span className="horn-text">{h.text}</span>
      {horns.length > 1 && <small className="horn-more">+{horns.length - 1}</small>}
    </div>
  );
}

export function HornPanel({ onClose }) {
  const { user, setUser, notify } = useStore();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const { left, limit, cost } = hornQuota(user); // 次数和价格按 VIP 等级
  const n = [...text.trim()].length;
  const poor = (user.coins ?? 0) < cost;
  // 被后台禁言（until 为 null 是永久；到期的不算）
  const m = user.hornMute;
  const muted = !!m && (m.until == null || m.until > Date.now());

  const send = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const r = await api('/me/horn', { method: 'POST', body: { text } });
      setUser(r.user);
      notify(T('小喇叭已发出，今天还能发 {n} 次', { n: r.left }), 'success');
      onClose();
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy(false);
    }
  };

  // 挂到 body 上：从顶栏里打开，不继承顶栏的白色文字和层级
  return createPortal(
    <div className="modal-mask" onClick={onClose}>
      <form className="modal horn-panel" onClick={(e) => e.stopPropagation()} onSubmit={send}>
        <h3>{T('📣 小喇叭')}</h3>
        <p className="horn-rule">
          {T('全服所有在线玩家都能看到。每次花费 {cost}，每天最多 {limit} 次（VIP 等级越高次数越多、越便宜），今天还剩 {left} 次。', { cost: cost ? T('{n} 趣豆', { n: cost }) : T('免费'), limit, left })}
          {T('请文明发言：含有广告、联系方式、辱骂等内容的发不出去（不扣趣豆）；')}
          {T('违规内容会被撤回且不退趣豆，多次违规会被禁言。')}
        </p>
        <textarea rows={3} value={text} maxLength={HORN_MAX_LEN * 2} autoFocus placeholder={T('想对大家说什么？最多 {n} 字', { n: HORN_MAX_LEN })}
          onChange={(e) => setText(e.target.value)} />
        <div className="horn-count"><span className={n > HORN_MAX_LEN ? 'over' : ''}>{n}</span> / {HORN_MAX_LEN}</div>
        {err && <div className="form-error">{err}</div>}
        {muted && (
          <div className="form-error">
            {m.until == null ? T('你已被禁止使用小喇叭（永久）') : T('你已被禁止使用小喇叭，到 {time}', { time: new Date(m.until).toLocaleString(dateLocale(), { hour12: false }) })}
            {m.reason ? T('，原因：{reason}', { reason: m.reason }) : ''}
          </div>
        )}
        {!muted && poor && <div className="form-error">{T('趣豆不足 {n}，暂时不能发', { n: cost })}</div>}
        <div className="dialog-btns">
          <button type="button" className="btn-ghost dark" onClick={onClose}>{T('取消')}</button>
          <button className="btn-primary" disabled={busy || !n || n > HORN_MAX_LEN || !left || poor || muted}>
            {busy ? T('发送中…') : cost ? T('发送（{n} 趣豆）', { n: cost }) : T('发送（VIP 免费）')}
          </button>
        </div>
      </form>
    </div>,
    document.body,
  );
}
