/**
 * @file 牌桌座位上的头像：点别的真人玩家的头像弹出名片，可以加好友、发私信（打开消息中心的私信）
 *
 * 在座真人 VIP1 以上的头像右下角带等级徽章（等级来自牌桌状态的 vips）。
 * 自己和机器人的头像不能点。各游戏的牌桌组件用 <SeatAvatar seat={s} size={46} /> 代替 <Avatar>，
 * seat 是服务端 stateFor 里的座位（至少有 userId、name、avatar、online、bot）。
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../store.jsx';
import { api } from '../api.js';
import { Avatar } from './common.jsx';
import { VipBadge, VipChip, VipFrame } from './VipBadge.jsx';
import { T } from '../i18n.js';

export default function SeatAvatar({ seat, size = 40 }) {
  const { user, table } = useStore();
  const [open, setOpen] = useState(false);
  const vip = table?.vips?.[seat.userId] || 0; // 服务端 tableState 带的在座真人等级
  const avatar = (
    <span className="seat-ava">
      <VipFrame level={vip}><Avatar id={seat.avatar} size={size} offline={!seat.online} /></VipFrame>
      {vip > 0 && <span className="seat-vip"><VipBadge level={vip} size={Math.max(26, Math.round(size * 0.66))} /></span>}
    </span>
  );
  if (!seat.userId || seat.bot || seat.userId === user?.id) return avatar;
  return (
    <>
      <button type="button" className="seat-ava-btn" title={T('{name}：加好友、发私信', { name: seat.name })}
        onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        {avatar}
      </button>
      {open && <PlayerCard seat={seat} vip={vip} onClose={() => setOpen(false)} />}
    </>
  );
}

/** 玩家名片：昵称、是不是好友；加好友 / 发私信（不显示 ID，免得从 ID 猜出平台人数） */
function PlayerCard({ seat, vip, onClose }) {
  const { notify, setMsgOpen } = useStore();
  const [info, setInfo] = useState(null); // { friend, online }
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    // 是不是好友：看我的好友列表（不按 ID 查人，找人接口只认用户名）
    api('/friends').then((r) => setInfo({ friend: r.friends.some((f) => f.id === seat.userId) }), () => setInfo({ friend: false }));
  }, [seat.userId]);
  useEffect(() => {
    const esc = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  const add = async () => {
    setBusy(true);
    try {
      const r = await api('/friends/request', { method: 'POST', body: { uid: seat.userId } });
      if (r.friend) {
        notify(T('你和 {name} 已经是好友了', { name: seat.name }), 'success');
        setInfo((x) => ({ ...x, friend: true }));
      } else {
        notify(T('好友申请已发出，等对方同意'), 'success');
        setSent(true);
      }
    } catch (e) {
      notify(e.message, 'error');
      if (/已经申请过/.test(e.raw || e.message)) setSent(true);
    } finally {
      setBusy(false);
    }
  };
  const chat = () => {
    onClose();
    setMsgOpen({ tab: 'chat', uid: seat.userId });
  };

  return createPortal(
    <div className="modal-mask dialog-mask" onClick={(e) => { e.stopPropagation(); onClose(); }}>
      <div className="modal player-card" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={T('玩家 {name}', { name: seat.name })}>
        <button type="button" className="modal-x" onClick={onClose} aria-label={T('关闭')}>✕</button>
        <Avatar id={seat.avatar} size={64} offline={!seat.online} />
        <h3>{seat.name}</h3>
        {vip > 0 && <VipChip level={vip} showName />}
        {info?.friend && <small>{T('你的好友')}</small>}
        <div className="dialog-btns">
          {info && !info.friend && (
            <button type="button" className="btn-primary" disabled={busy || sent} onClick={add}>{T(sent ? '已申请' : '加好友')}</button>
          )}
          <button type="button" className={info?.friend ? 'btn-primary' : 'btn-ghost dark'} onClick={chat}>{T('发私信')}</button>
        </div>
        {info && !info.friend && <p className="player-card-tip">{T('不是好友时，对方回复之前只能发一条私信')}</p>}
      </div>
    </div>,
    document.body,
  );
}
