/**
 * @file 应用根组件：路由与全局布局
 *
 * 路由：
 *   /login            登录 / 注册（已登录则跳回大厅）
 *   /                 游戏大厅（需登录）
 *   /game/:game/:id   牌桌页（需登录），如 /game/holdem/3
 *   /me/:tab?         个人中心（资料 / 战绩 / 充值 / 安全，需登录）
 */
import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { confirmDialog, DialogHost } from './dialog.jsx';
import { useStore } from './store.jsx';
import Login from './pages/Login.jsx';
import Lobby from './pages/Lobby.jsx';
import TablePage from './pages/TablePage.jsx';
import Profile from './pages/Profile.jsx';
import JoinTable, { JOIN_KEY } from './pages/JoinTable.jsx';
import TopBar from './components/TopBar.jsx';
import RechargePanel from './components/RechargePanel.jsx';
import { AnnouncementBar, HornBar } from './components/Notices.jsx';
import MessageCenter from './components/MessageCenter.jsx';
import { T } from './i18n.js';

/** 登录保护：未登录跳转到登录页；正在恢复登录时显示加载提示 */
function Protected({ children }) {
  const { user, booting } = useStore();
  if (booting) return <div className="splash">{T('正在进入游戏大厅…')}</div>;
  if (!user) return <Navigate to="/login" replace />;
  return children;
}

/**
 * 自动跳转到牌桌页：用户入座成功（或断线重连时服务端告知他仍在某张桌上）后，
 * 收到牌桌状态即进入对应的牌桌页面。
 */
function TableRedirect() {
  const { table } = useStore();
  const nav = useNavigate();
  const loc = useLocation();
  useEffect(() => {
    if (table && !loc.pathname.startsWith('/game/')) nav(`/game/${table.game}/${table.id}`);
  }, [table, loc.pathname, nav]);
  return null;
}

/**
 * 趣豆不足提示：“当前趣豆不足，是否去充值？”。点“去充值”：不在牌桌上时进个人中心的充值页；
 * 在牌桌上时（离不开牌桌，进不了个人中心）打开充值弹窗。
 */
function LowCoinsPrompt() {
  const { lowCoins, setLowCoins, table, setRechargeOpen } = useStore();
  const nav = useNavigate();
  useEffect(() => {
    if (!lowCoins) return;
    setLowCoins(null);
    confirmDialog({ icon: '🫘', title: '当前趣豆不足，是否去充值？', message: lowCoins, okText: '是，去充值', cancelText: '否' })
      .then((ok) => {
        if (!ok) return;
        if (table) setRechargeOpen(true);
        else nav('/me/recharge');
      });
  }, [lowCoins, setLowCoins, table, setRechargeOpen, nav]);
  return null;
}

/** 通过好友邀请链接来的、当时还没登录：登录 / 注册后回到邀请链接，接着入座 */
function PendingJoin() {
  const { user } = useStore();
  const nav = useNavigate();
  useEffect(() => {
    if (!user) return;
    let to = null;
    try { to = localStorage.getItem(JOIN_KEY); localStorage.removeItem(JOIN_KEY); } catch { /* 忽略 */ }
    if (to && to.startsWith('/join/')) nav(to, { replace: true });
  }, [user, nav]);
  return null;
}

export default function App() {
  const { toast, user, rechargeOpen } = useStore();
  const loc = useLocation();
  // 牌桌页加 in-table 类：手机横屏时隐藏顶栏，把高度都留给牌桌
  return (
    <div className={`app ${loc.pathname.startsWith('/game/') ? 'in-table' : ''}`}>
      {user && <TopBar />}
      {user && !loc.pathname.startsWith('/game/') && <AnnouncementBar />}
      {user && <HornBar />}
      {user && <TableRedirect />}
      {user && <PendingJoin />}
      <Routes>
        <Route path="/login" element={user ? <Navigate to="/" replace /> : <Login />} />
        <Route path="/" element={<Protected><Lobby /></Protected>} />
        <Route path="/game/:game/:id" element={<Protected><TablePage /></Protected>} />
        <Route path="/me/:tab?" element={<Protected><Profile /></Protected>} />
        <Route path="/join/:game/:id/:code" element={<JoinTable />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      {user && rechargeOpen && <RechargePanel />}
      {user && <MessageCenter />}
      {user && <LowCoinsPrompt />}
      <DialogHost />
      {/* key 随时间变化，使相同文字的提示也能重新播放出现动画 */}
      {toast && <div className={`toast toast-${toast.type}`} key={toast.at}>{T(toast.text)}</div>}
    </div>
  );
}
