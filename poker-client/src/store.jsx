/**
 * @file 全局状态（React Context）
 *
 * 集中管理：
 *   - 登录用户 user、启动时的“恢复登录中”状态 booting
 *   - Socket.IO 连接及连接状态 connected
 *   - 大厅数据 lobby、当前牌桌状态 table、牌桌聊天记录 chat
 *   - 顶部提示条 toast
 *   - USDT 充值面板是否打开 rechargeOpen；充值到账时 lastRecharge 更新（面板据此刷新记录）；
 *     提现状态变化时 lastWithdraw 更新（提现页据此刷新记录）
 *   - 消息中心：是否打开 msgOpen（{ tab, uid }）；新私信 chatEvent、好友变化 friendEvent、新系统消息 sysEvent（打开的面板据此刷新）
 *
 * 组件中通过 useStore() 取用。所有服务端推送的事件都在 connect() 里统一监听。
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { api, getToken, setToken } from './api.js';
import { formatUsdt, formatAmount, refFromText, DEPOSIT_MIN_USDT } from '../../shared/currency.js';
import { vipInfo, vipTitle } from '../../shared/vip.js';
import { fx } from './effects.jsx';
import { setLobbyPick } from './lobbyPick.js';
import { alertDialog } from './dialog.jsx';
import { T } from './i18n.js';

const Ctx = createContext(null);

/** 读取全局状态的 Hook */
export const useStore = () => useContext(Ctx);

export function StoreProvider({ children }) {
  const [user, setUser] = useState(null); // 当前登录用户（含趣豆、战绩）
  const [booting, setBooting] = useState(!!getToken()); // 有保存的令牌时，先显示“正在进入”，等 /api/me 返回
  const [connected, setConnected] = useState(false); // Socket 是否已连接
  const [lobby, setLobby] = useState(null); // 大厅数据：在线人数、游戏列表、桌子列表
  const [table, setTable] = useState(null); // 我所在牌桌的状态（服务端按我的视角生成）
  const [chat, setChat] = useState([]); // 牌桌聊天与系统消息
  const [toast, setToast] = useState(null); // 顶部提示 { text, type, at }
  const [rechargeOpen, setRechargeOpen] = useState(false); // 充值面板是否打开
  const [lastRecharge, setLastRecharge] = useState(null); // 最近一笔到账的充值
  const [lastWithdraw, setLastWithdraw] = useState(null); // 最近一次状态变化的提现
  const [lowCoins, setLowCoins] = useState(null); // 趣豆不足时的提示文字（App 里弹出“是否去充值”）
  const [announcements, setAnnouncements] = useState([]); // 系统公告 [{ id, text, level, at }]（后台发布，大厅顶部轮流显示）
  const [horns, setHorns] = useState([]); // 还没显示完的小喇叭（排队，App 顶部一条条滚动显示）
  const [msgOpen, setMsgOpen] = useState(null); // 消息中心弹窗：null 关闭；{ tab: 'sys'|'chat', uid? } 打开（uid：直接打开和某人的私信）
  const [chatEvent, setChatEvent] = useState(null); // 最近收到 / 发出的一条私信 { message, user }
  const [friendEvent, setFriendEvent] = useState(null); // 最近一次好友变化 { type, user }
  const [sysEvent, setSysEvent] = useState(null); // 最近一条系统消息
  const [ticketEvent, setTicketEvent] = useState(null); // 最近一次工单变化（客服回复 / 结束）{ id, status, at }
  const viewingChat = useRef(null); // 消息中心正在看和谁的私信（收到他的消息不弹提示）
  const meRef = useRef(null); // 当前用户 ID（事件回调里用）
  const socketRef = useRef(null); // 当前 Socket 实例
  const watchRef = useRef(null); // 大厅正在看的游戏（重连后重新订阅它的桌子列表）
  const clockOffset = useRef(0); // 服务器时间 - 本机时间，用于校正倒计时
  const toastTimer = useRef(null);

  /**
   * 显示一条顶部提示，2.6 秒后自动消失。
   * @param {string} text 文字
   * @param {'info'|'error'|'success'} [type='info'] 类型（决定颜色）
   */
  const notify = useCallback((text, type = 'info') => {
    setToast({ text, type, at: Date.now() });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2600);
  }, []);

  /** 退出登录：清除令牌、断开连接、清空所有状态 */
  const logout = useCallback(() => {
    setToken(null);
    socketRef.current?.disconnect();
    socketRef.current = null;
    setUser(null);
    setTable(null);
    setLobby(null);
    setMsgOpen(null);
    setConnected(false);
  }, []);

  /**
   * 建立 Socket.IO 连接并注册所有服务端事件的监听。
   * 每次（重新）连上后都会订阅大厅、并请求一次牌桌状态，实现断线重连后自动回到牌桌。
   */
  const connect = useCallback((token) => {
    socketRef.current?.disconnect();
    const s = io({ auth: { token }, transports: ['websocket', 'polling'] });
    socketRef.current = s;
    s.on('connect', () => {
      setConnected(true);
      // 每次连上取一次公告（断线期间可能有变化）
      api('/announcements').then((r) => { if (!stale()) setAnnouncements(r.list || []); }).catch(() => {});
      s.emit('lobby:join');
      if (watchRef.current) s.emit('lobby:watch', { game: watchRef.current }); // 重连后重新订阅正在看的游戏的桌子
      s.emit('table:sync');
    });
    // 已经被新连接替换掉的旧连接（比如改密码后换了令牌）：它的事件一律忽略
    const stale = () => socketRef.current !== s;
    s.on('disconnect', (reason) => {
      if (stale()) return;
      setConnected(false);
      // 被服务端主动断开（例如账号被封禁、在别处改了密码）时 Socket.IO 不会自动重连：重连一次，
      // 若令牌已失效 / 账号被封，会触发 connect_error → 退出登录
      if (reason === 'io server disconnect') setTimeout(() => { if (!stale()) s.connect(); }, 500);
    });
    // 令牌无效（过期、被篡改、改过密码或账号被封禁）：退出登录，回到登录页
    s.on('connect_error', (err) => {
      if (!stale() && err.message === 'UNAUTHORIZED') logout();
    });
    // 同一账号在别的设备登录了：服务端踢掉这里的连接，这里的令牌也已失效，退出登录并告诉用户
    s.on('kicked', () => {
      if (stale()) return;
      logout();
      alertDialog({ icon: '📱', title: '账号已在其他设备登录', message: '同一账号同一时间只能在一个地方登录，这里已经退出。如果不是你本人操作，请尽快修改密码。' });
    });
    s.on('me', (u) => setUser(u)); // 用户信息更新（趣豆变化、未读数等）
    // 消息中心：新私信（不是正在看的会话就弹提示）、好友申请 / 通过、新系统消息
    s.on('msg:chat', (d) => {
      setChatEvent({ ...d, key: d.message.id });
      const m = d.message;
      if (m.from !== meRef.current && viewingChat.current !== m.from) notify(`💬 ${d.user?.nickname}：${m.text.slice(0, 30)}`, 'info');
    });
    s.on('friend', (d) => {
      setFriendEvent({ ...d, at: Date.now() });
      if (d.type === 'request') notify(T('👋 {name} 想加你为好友，打开「消息」处理', { name: d.user?.nickname }), 'info');
      else if (d.type === 'accepted') notify(T('🤝 {name} 同意了你的好友申请', { name: d.user?.nickname }), 'success');
    });
    s.on('msg:sys', setSysEvent);
    // 客服工单有变化：客服回复了 / 结束了（个人中心“客服”页据此刷新）
    s.on('ticket', (d) => {
      setTicketEvent({ ...d, at: Date.now() });
      notify(T(d.status === 'closed' ? '你的客服工单已结束，到“个人中心 · 客服”查看' : '客服回复了你的工单，到“个人中心 · 客服”查看'), 'info');
    });
    // 大厅概况（在线人数、游戏列表、费率；不含桌子）：保留已收到的桌子列表
    s.on('lobby:state', (d) => setLobby((l) => ({ ...d, tables: l?.tables || {} })));
    // 某个游戏的桌子列表（只推正在看的游戏，见 watchGame）
    s.on('lobby:tables', ({ game, tables }) => setLobby((l) => (l ? { ...l, tables: { ...l.tables, [game]: tables } } : l)));
    // 后台发布 / 修改 / 删除公告；新发布的同时弹一条提示（牌桌上不显示横幅，靠这条提示看到）
    s.on('announcements', ({ list, added }) => {
      setAnnouncements(list || []);
      if (added?.text) notify(`📢 ${added.text}`, added.level === 'warn' ? 'error' : 'info');
    });
    // 小喇叭：排队显示（最多攒 20 条，太多时丢掉最早的）；后台撤回的从队列里拿掉
    s.on('horn', (h) => setHorns((q) => [...q, h].slice(-20)));
    s.on('horn:remove', ({ id }) => setHorns((q) => q.filter((h) => h.id !== id)));
    // VIP：星钻以上的玩家坐到我这桌 → 牌桌上放一条横幅；我升级了 → 提示（站内系统消息服务端另发）
    s.on('vip:enter', (d) => fx.play('vip', { vip: d.vip, label: d.text, group: vipInfo(d.vip).group }));
    // 真人对局赢了，扣服务费后提示一下（德州从筹码里扣）
    s.on('table:rake', ({ profit, rake }) => notify(T('本局盈利 {profit} 趣豆，服务费 {rake}，实得 {net}', { profit: formatAmount(profit), rake: formatAmount(rake), net: formatAmount(profit - rake) }), 'info'));
    s.on('vip:up', ({ to, gift }) => notify(T('🎉 恭喜升级到 VIP{to} {title}！', { to, title: vipTitle(to, T) }) + (gift ? T('升级礼包 {gift} 趣豆已到账', { gift }) : ''), 'success'));
    s.on('table:state', (st) => {
      // 记录与服务器的时间差，倒计时用 serverNow() 计算，避免本机时间不准
      clockOffset.current = (st.serverNow || Date.now()) - Date.now();
      setTable(st);
      // 记下这桌的游戏和场次：离开后大厅停在同一个游戏、同一个场次
      if (st?.game) setLobbyPick({ game: st.game, tier: st.tier || 'normal' });
    });
    s.on('table:left', () => { // 已离开牌桌（主动离开、被移出或比赛结束）
      setLobbyPick({ check: true }); // 回到大厅后检查余额够不够这个场次
      setTable(null);
      setChat([]);
    });
    // 服务器维护关服：本局作废，桌上的趣豆已退回钱包
    s.on('table:closed', ({ refund }) => {
      setTable(null);
      setChat([]);
      notify(refund ? T('服务器维护，本局作废，已退回 {n} 趣豆，稍后再来', { n: formatAmount(refund) }) : T('服务器维护，本局作废，稍后再来'), 'info');
    });
    // USDT 充值到账（余额另由 'me' 事件更新）
    s.on('recharge', (d) => {
      setLastRecharge(d);
      if (d.status === 'below_min') notify(T('充值 {n} USDT 低于最低充值金额 {min} USDT，未入账', { n: d.amount, min: DEPOSIT_MIN_USDT }), 'error');
      else notify(T('充值到账：{n} USDT，已加到 USDT 余额，可以兑换成趣豆', { n: d.amount }), 'success');
    });
    // 提现状态变化（余额另由 'me' 事件更新）
    s.on('withdraw', (w) => {
      setLastWithdraw(w);
      if (w.status === 'done') notify(T('提现已到账：{n} USDT', { n: formatUsdt(w.net) }), 'success');
      else if (w.status === 'failed' || w.status === 'rejected' || w.status === 'refused') {
        notify(w.reason ? T('提现未成功（{reason}），{n} USDT 已退回余额', { reason: T(w.reason), n: formatUsdt(w.units) }) : T('提现未成功，{n} USDT 已退回余额', { n: formatUsdt(w.units) }), 'error');
      }
    });
    // 推荐返佣到账（余额另由 'me' 事件更新）
    s.on('referral', (e) => {
      notify(T('{from}充值 {n} USDT，返佣 {amount} USDT', { from: T(refFromText(e)), n: formatUsdt(e.deposit), amount: formatUsdt(e.amount) }), 'success');
    });
    // 聊天消息：只保留最近 80 条
    s.on('table:chat', (m) => setChat((c) => [...c.slice(-80), { ...m, key: `${m.at}-${Math.random()}` }]));
  }, [logout, notify]);

  // 启动时：如果本地有令牌，先验证它，有效则直接进入大厅
  useEffect(() => {
    const token = getToken();
    if (!token) return;
    api('/me')
      .then(({ user: u }) => { setUser(u); connect(token); })
      .catch(() => setToken(null))
      .finally(() => setBooting(false));
    return () => socketRef.current?.disconnect();
  }, [connect]);

  /**
   * 登录或注册，成功后保存令牌并建立连接。
   * @param {'login'|'register'} mode
   * @param {{username:string,password:string,nickname?:string}} form
   * @throws {Error} 失败时抛出（由登录页显示错误）
   */
  const login = useCallback(async (mode, form) => {
    const { token, user: u } = await api(`/auth/${mode}`, { method: 'POST', body: form });
    setToken(token);
    setUser(u);
    connect(token);
    document.title = T('趣玩游戏大厅'); // 登录前是带关键词的长标题（见 i18n.js initI18n）
  }, [connect]);

  /**
   * 换一个新令牌继续登录（修改密码后服务端会签发新令牌，旧令牌全部失效）：保存并用新令牌重连。
   * @param {string} token
   * @param {object} [u] 最新的用户信息
   */
  const reauth = useCallback((token, u) => {
    setToken(token);
    if (u) setUser(u);
    connect(token);
  }, [connect]);

  /**
   * 发送 Socket 事件并等待服务端确认（ack），8 秒超时。
   * @returns {Promise<object>} 服务端返回的 { ok } 或 { error }
   */
  const emit = useCallback((ev, payload) => new Promise((resolve) => {
    const s = socketRef.current;
    if (!s || !s.connected) { resolve({ error: '与服务器的连接已断开' }); return; }
    s.timeout(8000).emit(ev, payload, (err, res) => resolve(err ? { error: '请求超时' } : res));
  }), []);

  /** 同 emit，但失败时自动弹出错误提示（大多数按钮操作用它）；趣豆不足时改为弹出“是否去充值” */
  const send = useCallback(async (ev, payload) => {
    const res = await emit(ev, payload);
    if (res?.error) {
      if (/趣豆不足/.test(res.error)) setLowCoins(res.error);
      else notify(res.error, 'error');
    }
    return res;
  }, [emit, notify]);

  /** 正在看哪个游戏的桌子列表：大厅只推这个游戏的桌子变化（lobby:tables）；null 表示不看 */
  const watchGame = useCallback((game) => {
    watchRef.current = game || null;
    const s = socketRef.current;
    if (s?.connected) s.emit('lobby:watch', { game: game || null });
  }, []);

  /** 估算的服务器当前时间（毫秒），用于显示倒计时 */
  const serverNow = useCallback(() => Date.now() + clockOffset.current, []);

  useEffect(() => { meRef.current = user?.id ?? null; }, [user?.id]);

  // useMemo 避免每次渲染都生成新对象，减少不必要的子组件重渲染
  const value = useMemo(() => ({
    user, setUser, booting, connected, lobby, table, chat, toast,
    login, logout, reauth, emit, send, notify, serverNow, watchGame, rechargeOpen, setRechargeOpen, lastRecharge, lastWithdraw, lowCoins, setLowCoins,
    announcements, horns, setHorns,
    msgOpen, setMsgOpen, chatEvent, friendEvent, sysEvent, viewingChat, ticketEvent,
  }), [user, booting, connected, lobby, table, chat, toast, login, logout, reauth, emit, send, notify, serverNow, watchGame, rechargeOpen, lastRecharge, lastWithdraw, lowCoins, announcements, horns,
    msgOpen, chatEvent, friendEvent, sysEvent, ticketEvent]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
