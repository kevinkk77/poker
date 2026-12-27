/**
 * @file 好友房邀请链接：/join/:game/:id/:code（可带 ?ref=推荐码）
 *
 * 已登录：直接带着邀请码入座，成功后 App 的 TableRedirect 会跳到牌桌页；失败（满了、好友房已解散等）回大厅。
 * 没登录：把这个地址存起来去登录 / 注册（推荐码 main.jsx 已经存好了），登录后 App 再带回这里。
 */
import { useEffect, useRef } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { useStore } from '../store.jsx';
import { T } from '../i18n.js';

export const JOIN_KEY = 'quwan_join';

export default function JoinTable() {
  const { game, id, code } = useParams();
  const { user, booting, connected, send } = useStore();
  const nav = useNavigate();
  const tried = useRef(false);

  useEffect(() => {
    if (!user || !connected || tried.current) return;
    tried.current = true;
    send('table:sit', { game, tableId: Number(id), seat: null, code }).then((r) => {
      if (!r?.ok) nav('/', { replace: true });
    });
  }, [user, connected, game, id, code, send, nav]);

  if (booting) return <div className="splash">{T('正在进入游戏大厅…')}</div>;
  if (!user) {
    try { localStorage.setItem(JOIN_KEY, `/join/${game}/${id}/${code}`); } catch { /* 忽略 */ }
    return <Navigate to="/login" replace />;
  }
  return <div className="splash">{T('正在加入好友的牌桌…')}</div>;
}
