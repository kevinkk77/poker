/**
 * @file 管理后台：登录页 + 左侧菜单的控制台
 *
 * 页面用 location.hash 切换（#/users、#/games …），不引入路由库；刷新后停在同一页。
 * 用户详情是 #/users/12，可以直接复制链接给别的管理员。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { api, getToken, setToken, setOnUnauthorized, setAskTotp } from './api.js';
import { DialogHost, dialog, alertDialog, confirmDialog, askTotp } from './ui.jsx';
import Overview from './pages/Overview.jsx';
import Users from './pages/Users.jsx';
import Games from './pages/Games.jsx';
import { Deposits, Withdrawals } from './pages/Finance.jsx';
import Announcement from './pages/Announcement.jsx';
import Horns from './pages/Horns.jsx';
import Logs from './pages/Logs.jsx';
import ErrorLogs from './pages/ErrorLogs.jsx';
import Admins from './pages/Admins.jsx';
import Risk from './pages/Risk.jsx';
import Revenue from './pages/Revenue.jsx';
import Tickets from './pages/Tickets.jsx';

const MENU = [
  { key: 'overview', icon: '📊', label: '概况', Page: Overview },
  { key: 'users', icon: '👤', label: '用户管理', Page: Users },
  { key: 'games', icon: '🎮', label: '游戏管理', Page: Games },
  { key: 'deposits', icon: '💰', label: '充值记录', Page: Deposits },
  { key: 'withdrawals', icon: '🏧', label: '提现记录', Page: Withdrawals },
  { key: 'revenue', icon: '📈', label: '收益报表', Page: Revenue },
  { key: 'risk', icon: '🚨', label: '互刷排查', Page: Risk },
  { key: 'announcement', icon: '📢', label: '系统公告', Page: Announcement },
  { key: 'horns', icon: '📣', label: '小喇叭', Page: Horns },
  { key: 'tickets', icon: '🛟', label: '客服工单', Page: Tickets },
  { key: 'logs', icon: '📝', label: '操作日志', Page: Logs },
  { key: 'errlogs', icon: '🐞', label: '错误日志', Page: ErrorLogs },
  { key: 'admins', icon: '🛡️', label: '管理员', Page: Admins },
];

/** #/users/12 → ['users', '12'] */
const parseHash = () => {
  const [key = 'overview', ...rest] = window.location.hash.replace(/^#\/?/, '').split('/');
  return { key: MENU.some((m) => m.key === key) ? key : 'overview', arg: rest.join('/') || null };
};

export default function App() {
  const [admin, setAdmin] = useState(null);
  const [checking, setChecking] = useState(!!getToken());

  const logout = useCallback(() => { setToken(null); setAdmin(null); }, []);
  useEffect(() => { setOnUnauthorized(logout); setAskTotp(askTotp); }, [logout]);

  // 有令牌时先确认还有效
  useEffect(() => {
    if (!getToken()) return;
    api('/me').then((r) => setAdmin(r.admin), () => setToken(null)).finally(() => setChecking(false));
  }, []);

  return (
    <>
      {checking ? <div className="splash">加载中…</div>
        : admin ? <Console admin={admin} onLogout={logout} />
          : <Login onLogin={setAdmin} />}
      <DialogHost />
    </>
  );
}

/**
 * 登录：用户名密码 → 6 位验证码；还没绑定认证器的先扫码绑定（step = setup）
 */
function Login({ onLogin }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState(null); // null = 输密码；{step:'totp'}；{step:'setup', setupToken, secret, qr}
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const done = (r) => { setToken(r.token); onLogin(r.admin); };
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      if (step?.step === 'setup') {
        done(await api('/login/setup', { method: 'POST', body: { setupToken: step.setupToken, code } }));
        return;
      }
      const r = await api('/login', { method: 'POST', body: { username, password, code: step ? code : undefined } });
      if (r.token) done(r);
      else { setStep(r); setCode(''); }
    } catch (e2) {
      setErr(e2.message);
      if (/过期/.test(e2.message)) { setStep(null); setCode(''); }
    } finally {
      setBusy(false);
    }
  };
  const back = () => { setStep(null); setCode(''); setErr(''); };
  const codeInput = (
    <input className="code-input" placeholder="6 位验证码" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
      inputMode="numeric" maxLength={6} autoComplete="one-time-code" autoFocus />
  );

  return (
    <div className="login-wrap">
      <form className={`login-card${step?.step === 'setup' ? ' wide' : ''}`} onSubmit={submit}>
        <h1>🛠️ 管理后台</h1>
        <p className="login-sub">趣玩游戏大厅</p>
        {!step && (
          <>
            <input placeholder="管理员用户名" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus autoComplete="username" />
            <input type="password" placeholder="密码" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </>
        )}
        {step?.step === 'totp' && (
          <>
            <p className="login-tip">请打开认证器 App（Google Authenticator 等），输入 <b>{username}</b> 的 6 位验证码。</p>
            {codeInput}
          </>
        )}
        {step?.step === 'setup' && (
          <>
            <p className="login-tip">
              <b>首次登录需要绑定认证器。</b>用 Google Authenticator、Microsoft Authenticator、1Password 等 App 扫描下面的二维码，
              然后输入 App 上显示的 6 位验证码。以后每次登录和敏感操作都要用它。
            </p>
            <div className="qr" dangerouslySetInnerHTML={{ __html: step.qr }} />
            <p className="login-tip small">扫不了码可以手动输入密钥：<code className="secret">{step.secret.replace(/(.{4})/g, '$1 ').trim()}</code></p>
            {codeInput}
            <p className="login-tip small">请在 10 分钟内完成绑定。</p>
          </>
        )}
        {err && <div className="login-err">{err}</div>}
        <button className="btn-primary" disabled={busy || (step ? code.length !== 6 : !username || !password)}>
          {busy ? '请稍候…' : step?.step === 'setup' ? '绑定并登录' : step ? '验证' : '登录'}
        </button>
        {step && <button type="button" className="btn-link back" onClick={back}>← 返回重新输入密码</button>}
      </form>
    </div>
  );
}

function Console({ admin, onLogout }) {
  const [route, setRoute] = useState(parseHash);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    const on = () => { setRoute(parseHash()); setMenuOpen(false); };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const { Page, label } = MENU.find((m) => m.key === route.key);

  // 等待处理的客服工单数（菜单角标）：每分钟、切换页面时刷新
  const [ticketOpen, setTicketOpen] = useState(0);
  useEffect(() => {
    const load = () => api('/tickets/counts').then((c) => setTicketOpen(c.open || 0), () => {});
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [route]);

  const changePassword = async () => {
    const v = await dialog({
      title: '修改我的密码',
      fields: [
        { name: 'old', label: '原密码', type: 'password' },
        { name: 'password', label: '新密码（10-128 位）', type: 'password' },
        { name: 'again', label: '再输一次新密码', type: 'password' },
      ],
    });
    if (!v) return;
    if (v.password !== v.again) return alertDialog('两次输入的新密码不一样', null);
    try {
      const r = await api('/me/password', { method: 'POST', body: { old: v.old, password: v.password } });
      if (r.token) setToken(r.token); // 其他设备上的登录已失效，这个页面换新令牌继续用
      alertDialog('密码已修改', '其他设备上的登录已经失效，下次登录请用新密码。');
    } catch (e) {
      alertDialog('修改失败', e.message);
    }
  };

  /** 退出所有设备：所有登录令牌失效（怀疑令牌泄露、在别人电脑上登录过时用） */
  const logoutAll = async () => {
    if (!await confirmDialog('退出所有设备？', '所有设备上的后台登录（包括这里）都会失效，需要重新输入密码和验证码登录。')) return;
    try {
      await api('/me/logout-all', { method: 'POST' });
    } catch (e) {
      alertDialog('操作失败', e.message);
      return;
    }
    onLogout();
  };

  return (
    <div className="console">
      <header className="topbar">
        <button className="menu-btn" onClick={() => setMenuOpen(!menuOpen)}>☰</button>
        <b>🛠️ 趣玩游戏大厅 · 管理后台</b>
        <span className="topbar-right">
          <button className="btn-link" onClick={changePassword} title="修改密码">{admin.username}</button>
          <button className="btn-ghost" onClick={onLogout}>退出</button>
          <button className="btn-ghost" onClick={logoutAll} title="所有设备上的登录都失效">退出所有设备</button>
        </span>
      </header>
      <div className="console-body">
        <nav className={`sidebar${menuOpen ? ' open' : ''}`}>
          {MENU.map((m) => (
            <a key={m.key} href={`#/${m.key}`} className={m.key === route.key ? 'on' : ''}>
              <i>{m.icon}</i>{m.label}
              {m.key === 'tickets' && ticketOpen > 0 && <em className="menu-badge" title="等待处理的工单">{ticketOpen}</em>}
            </a>
          ))}
        </nav>
        <main className="admin">
          <h2 className="page-title">{label}</h2>
          <Page key={route.key} arg={route.arg} admin={admin} onLogout={onLogout} />
        </main>
      </div>
    </div>
  );
}
