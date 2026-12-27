/**
 * @file 登录 / 注册页
 *
 * 左侧是平台介绍（标志、标语、游戏分类、几条亮点），右侧是表单卡片；卡片顶部切换“登录”和“注册”。
 * 注册：密码至少 8 位，下面实时显示强度提示（shared/password.js，服务端同一套规则）；
 * 成功后直接登录进大厅。
 * 推荐码可以填码也可以直接粘贴推荐链接；通过推荐链接打开时自动填好并切到“注册”。
 * 忘记密码：填用户名和账号绑定的邮箱（注册后在个人中心绑定）→ 发验证码 → 填验证码和新密码，重设后直接登录。
 */
import { useState } from 'react';
import { useStore } from '../store.jsx';
import { api } from '../api.js';
import PasswordMeter from '../components/PasswordMeter.jsx';
import SendCodeButton from '../components/SendCodeButton.jsx';
import { passwordProblem, PASSWORD_MIN } from '../../../shared/password.js';
import { T } from '../i18n.js';
import LangSelect from '../components/LangSelect.jsx';
import { GAME_NAMES } from '../gameNames.js';

/** 背景里飘着的花色 */
const FLOATS = ['♠', '♥', '♣', '♦', '🀄', '♠', '♦', '♥'];

/** 带图标的输入框；type="password" 时右侧有显示 / 隐藏按钮 */
function Field({ icon, label, type = 'text', ...rest }) {
  const [show, setShow] = useState(false);
  const pw = type === 'password';
  return (
    <label className="lf">
      <span className="lf-label">{label}</span>
      <span className="lf-box">
        <span className="lf-icon" aria-hidden>{icon}</span>
        <input type={pw && !show ? 'password' : pw ? 'text' : type} {...rest} />
        {pw && (
          <button type="button" className="lf-eye" tabIndex={-1} onClick={() => setShow(!show)} aria-label={T(show ? '隐藏密码' : '显示密码')}>
            {show ? '🙈' : '👁'}
          </button>
        )}
      </span>
    </label>
  );
}

export default function Login() {
  const { login } = useStore();
  const savedRef = localStorage.getItem('quwan_ref') || ''; // 推荐链接带来的推荐码（main.jsx 存的）
  const [mode, setMode] = useState(savedRef ? 'register' : 'login'); // 'login' | 'register' | 'forgot'
  const [form, setForm] = useState({ username: '', password: '', nickname: '', email: '', code: '', confirm: '', ref: savedRef });
  const [error, setError] = useState(''); // 表单下方显示的错误信息
  const [info, setInfo] = useState(''); // 成功提示（验证码已发送）
  const [busy, setBusy] = useState(false); // 提交中，禁用按钮防止重复提交
  const reg = mode === 'register';
  const forgot = mode === 'forgot';
  const newPw = reg || forgot; // 要设新密码（强度提示、确认密码）

  /** 生成某个字段的 onChange 处理函数 */
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });
  const switchMode = (m) => { setMode(m); setError(''); setInfo(''); setForm((f) => ({ ...f, password: '', confirm: '', code: '' })); };

  /** 忘记密码：发验证码到账号的邮箱 */
  const sendResetCode = async () => {
    setError('');
    setInfo('');
    if (!form.username.trim() || !form.email.trim()) { setError('请先填写用户名和邮箱'); return false; }
    try {
      await api('/auth/forgot', { method: 'POST', body: { username: form.username.trim(), email: form.email.trim() } });
      setInfo('如果用户名和邮箱匹配，验证码已发到邮箱，10 分钟内有效（没收到请看看垃圾邮件）');
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    }
  };

  /** 提交：设新密码时先在前端检查密码规则和两次输入一致，其余校验由服务端完成 */
  const submit = async (e) => {
    e.preventDefault();
    setError('');
    if (newPw) {
      const bad = passwordProblem(form.password, form.username.trim());
      if (bad) return setError(forgot ? T('新{reason}', { reason: T(bad) }) : T(bad));
      if (form.password !== form.confirm) return setError('两次输入的密码不一致');
    }
    setBusy(true);
    try {
      const username = form.username.trim();
      if (forgot) {
        await login('reset', { username, email: form.email.trim(), code: form.code.trim(), password: form.password });
        return;
      }
      // 推荐码：粘贴的是推荐链接时取出里面的 ref 参数
      const ref = (/[?&]ref=([A-Za-z0-9]+)/.exec(form.ref)?.[1] || form.ref).trim();
      await login(mode, {
        username, password: form.password,
        ...(reg ? { nickname: form.nickname.trim(), ...(ref ? { ref } : {}) } : {}),
      });
      if (reg) localStorage.removeItem('quwan_ref');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const mismatch = newPw && form.confirm && form.confirm !== form.password;

  return (
    <div className="login-page">
      <LangSelect className="login-lang" />
      <div className="login-floats" aria-hidden>
        {FLOATS.map((s, i) => <span key={i} className={`f${i}`}>{s}</span>)}
      </div>

      {/* 左侧：平台介绍 */}
      <div className="login-hero">
        <div className="hero-cards">
          <span className="hero-card red">A<small>♥</small></span>
          <span className="hero-card">K<small>♠</small></span>
          <span className="hero-card red">Q<small>♦</small></span>
        </div>
        <h1>{T('趣玩游戏大厅')}</h1>
        <p className="hero-slogan">{T('打开浏览器就能玩，随时随地开一局')}</p>
        <div className="hero-cats">
          <span>{T('🃏 扑克')}</span><span>{T('🀄 麻将')}</span><span>{T('♟️ 棋类')}</span><span>{T('🎲 休闲')}</span>
        </div>
        <ul className="hero-points">
          <li><b>🎁</b>{T('注册就送 1000 趣豆，每天打卡还能再领')}</li>
          <li><b>🤖</b>{T('一个人也能玩，叫机器人坐满马上开局')}</li>
          <li><b>📱</b>{T('电脑、手机、平板都能玩，无需下载')}</li>
        </ul>
        {/* 全部游戏名：给玩家看有哪些游戏，也是搜索引擎的关键词 */}
        <p className="hero-games">{Object.values(GAME_NAMES).join(T('、'))}</p>
      </div>

      {/* 右侧：登录 / 注册表单 */}
      <form className="login-box" onSubmit={submit}>
        {!forgot && (
          <div className="login-tabs">
            <button type="button" className={!reg ? 'active' : ''} onClick={() => switchMode('login')}>{T('登录')}</button>
            <button type="button" className={reg ? 'active' : ''} onClick={() => switchMode('register')}>{T('注册')}</button>
          </div>
        )}
        <div className="login-title">
          {forgot && <button type="button" className="login-back" onClick={() => switchMode('login')}>{T('← 返回登录')}</button>}
          <h2>{T(forgot ? '找回密码' : reg ? '创建账号' : '欢迎回来')}</h2>
          <p>{T(forgot ? '验证码会发到账号绑定的邮箱；没绑定邮箱请联系客服' : reg ? '注册后直接进入大厅' : '登录后继续你的牌局')}</p>
        </div>

        <Field icon="👤" label={T('用户名')} value={form.username} onChange={set('username')}
          placeholder={T(reg ? '3-20 位字母、数字或下划线' : '请输入用户名')} autoComplete="username" required />
        {reg && (
          <Field icon="😊" label={T('昵称（选填）')} value={form.nickname} onChange={set('nickname')}
            placeholder={T('在游戏中显示的名字，不填就用用户名')} maxLength={12} />
        )}
        {forgot && (
          <Field icon="✉️" label={T('绑定的邮箱')} type="email" value={form.email} onChange={set('email')}
            placeholder={T('在个人中心绑定的邮箱')} autoComplete="email" required maxLength={100} />
        )}
        {forgot && (
          <div className="lf">
            <span className="lf-label">{T('验证码')}</span>
            <div className="lf-code">
              <span className="lf-box">
                <span className="lf-icon" aria-hidden>🔢</span>
                <input value={form.code} onChange={set('code')} placeholder={T('6 位数字')} inputMode="numeric" maxLength={6} autoComplete="one-time-code" required />
              </span>
              <SendCodeButton onSend={sendResetCode} />
            </div>
          </div>
        )}
        <div>
          <Field icon="🔒" label={T(forgot ? '新密码' : '密码')} type="password" value={form.password} onChange={set('password')}
            placeholder={newPw ? T('至少 {n} 位，建议字母、数字、符号混合', { n: PASSWORD_MIN }) : T('请输入密码')}
            autoComplete={newPw ? 'new-password' : 'current-password'} required />
          {newPw && <PasswordMeter password={form.password} username={form.username.trim()} />}
          {mode === 'login' && <button type="button" className="login-forgot" onClick={() => switchMode('forgot')}>{T('忘记密码？')}</button>}
        </div>
        {newPw && (
          <div>
            <Field icon="🔁" label={T('确认密码')} type="password" value={form.confirm} onChange={set('confirm')}
              placeholder={T('再输入一次密码')} autoComplete="new-password" required />
            {mismatch && <div className="pw-mismatch">{T('两次输入的密码不一致')}</div>}
          </div>
        )}
        {reg && (
          <Field icon="🎫" label={T('推荐码（选填）')} value={form.ref} onChange={set('ref')}
            placeholder={T('推荐人的推荐码或推荐链接')} maxLength={200} />
        )}

        {info && !error && <div className="form-info">{T(info)}</div>}
        {error && <div className="form-error">{T(error)}</div>}
        <button className="btn-primary btn-block login-go" disabled={busy} type="submit">
          {T(busy ? '请稍候…' : forgot ? '重设密码并登录' : reg ? '注册并进入大厅' : '登 录')}
        </button>
        <p className="login-switch">
          {reg || forgot ? <>{T('已有账号？')}<button type="button" onClick={() => switchMode('login')}>{T('去登录')}</button></>
            : <>{T('还没有账号？')}<button type="button" onClick={() => switchMode('register')}>{T('立即注册')}</button></>}
        </p>
      </form>
    </div>
  );
}
