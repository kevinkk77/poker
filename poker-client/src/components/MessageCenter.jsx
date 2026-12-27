/**
 * @file 消息中心（顶栏「消息」按钮打开的弹窗，大厅和牌桌上都能用）
 *
 *   - 系统消息：充值到账、提现结果、密码修改、返佣到账等（服务端 Notifier 发的），打开即全部已读
 *   - 私信：左边是找人、好友申请、会话、好友列表；右边是和某人的聊天
 *     规则（服务端 social.js 判断）：好友之间随便发；不是好友时，对方回复前只能发一条
 *
 * 打开方式：useStore().setMsgOpen({ tab: 'sys' | 'chat', uid? })；uid 直接打开和这个人的私信。
 * 窄屏只显示一栏：选了会话显示聊天，点“‹”回到列表。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useStore } from '../store.jsx';
import { api } from '../api.js';
import { confirmDialog } from '../dialog.jsx';
import { Avatar } from './common.jsx';
import { VipChip } from './VipBadge.jsx';
import { T, dateLocale } from '../i18n.js';

/** 私信最多几个字（和服务端 CHAT_MAX_LEN 一致） */
const CHAT_MAX_LEN = 200;

/** 时间：今天只显示时分，今年显示月日，否则带年 */
function when(ms) {
  const d = new Date(ms);
  const now = new Date();
  const hm = d.toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit', hour12: false });
  if (d.toDateString() === now.toDateString()) return hm;
  const opt = d.getFullYear() === now.getFullYear() ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' };
  return `${d.toLocaleDateString(dateLocale(), opt)} ${hm}`;
}

/** 红点数字 */
const Badge = ({ n }) => (n > 0 ? <i className="msg-badge">{n > 99 ? '99+' : n}</i> : null);

/** 顶栏的「消息」按钮：未读总数（系统消息 + 私信 + 好友申请） */
export function MessageButton() {
  const { user, setMsgOpen } = useStore();
  const u = user.unread || {};
  const total = (u.sys || 0) + (u.chat || 0) + (u.friend || 0);
  // 有私信或好友申请时直接打开私信，否则打开系统消息
  const tab = (u.chat || u.friend) ? 'chat' : 'sys';
  return (
    <button type="button" className="btn-horn btn-msg" title={T('消息：系统通知、好友私信')} onClick={() => setMsgOpen({ tab })}>
      🔔<span className="lbl"> {T('消息')}</span><Badge n={total} />
    </button>
  );
}

export default function MessageCenter() {
  const { user, msgOpen, setMsgOpen } = useStore();
  if (!msgOpen || !user) return null;
  const u = user.unread || {};
  const tab = msgOpen.tab === 'chat' ? 'chat' : 'sys';
  const close = () => setMsgOpen(null);
  return createPortal(
    <div className="modal-mask" onClick={close}>
      <div className="modal msg-center" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={T('消息')}>
        <div className="msg-tabs">
          <button type="button" className={tab === 'sys' ? 'on' : ''} onClick={() => setMsgOpen({ tab: 'sys' })}>
            {T('📢 系统消息')}<Badge n={u.sys} />
          </button>
          <button type="button" className={tab === 'chat' ? 'on' : ''} onClick={() => setMsgOpen({ tab: 'chat' })}>
            {T('💬 好友私信')}<Badge n={(u.chat || 0) + (u.friend || 0)} />
          </button>
          <button type="button" className="modal-x" onClick={close} aria-label={T('关闭')}>✕</button>
        </div>
        {tab === 'sys' ? <SysMessages /> : <Chats initial={msgOpen.uid ?? null} />}
      </div>
    </div>,
    document.body,
  );
}

// ======================================================================
// 系统消息
// ======================================================================

function SysMessages() {
  const { sysEvent } = useStore();
  const [list, setList] = useState(null);
  const [readAt, setReadAt] = useState(0);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState('');

  const load = useCallback(async (before) => {
    try {
      const r = await api(`/msg/sys${before ? `?before=${before}` : ''}`);
      setList((old) => (before ? [...(old || []), ...r.list] : r.list));
      setMore(r.more);
      if (!before) setReadAt(r.readAt);
      setErr('');
    } catch (e) {
      setErr(e.message);
    }
  }, []);

  // 打开时加载，加载完再全部标为已读（readAt 是上次打开的时间，比它新的标“新”）；
  // 开着的时候来了新消息，重新加载（也标已读）
  useEffect(() => {
    load().then(() => api('/msg/sys/read', { method: 'POST' })).catch(() => {});
  }, [load, sysEvent]);

  if (err) return <div className="msg-empty">{err}</div>;
  if (!list) return <div className="msg-empty">{T('加载中…')}</div>;
  if (!list.length) return <div className="msg-empty">{T('还没有系统消息')}<br /><small>{T('充值到账、提现结果、密码修改等重要通知会出现在这里')}</small></div>;
  return (
    <div className="msg-sys-list">
      {list.map((m) => (
        <div key={m.id} className={`msg-sys ${m.at > readAt ? 'new' : ''}`}>
          <div className="msg-sys-head">
            <b>{T(m.title)}</b>
            {m.at > readAt && <span className="msg-new">{T('新')}</span>}
            <small>{when(m.at)}</small>
          </div>
          {m.body && <div className="msg-sys-body">{T(m.body)}</div>}
        </div>
      ))}
      {more && <button type="button" className="btn-ghost dark msg-more" onClick={() => load(list.at(-1).id)}>{T('查看更早的消息')}</button>}
    </div>
  );
}

// ======================================================================
// 私信
// ======================================================================

function Chats({ initial }) {
  const { friendEvent, chatEvent, user } = useStore();
  const [peer, setPeer] = useState(initial); // 正在聊天的对方 ID
  const [chats, setChats] = useState([]);
  const [fr, setFr] = useState({ friends: [], incoming: [], outgoing: [] });

  const reload = useCallback(() => {
    api('/chats').then((r) => setChats(r.list)).catch(() => {});
    api('/friends').then(setFr).catch(() => {});
  }, []);
  // 打开时、好友变化、收发私信、未读数变化时刷新左边的列表
  useEffect(() => { reload(); }, [reload, friendEvent, chatEvent, user.unread?.friend, user.unread?.chat]);
  useEffect(() => { if (initial != null) setPeer(initial); }, [initial]);

  return (
    <div className={`msg-chat ${peer != null ? 'has-peer' : ''}`}>
      <aside className="msg-side">
        <FindUser onOpen={setPeer} onChanged={reload} />
        {fr.incoming.length > 0 && (
          <section>
            <h4>{T('好友申请')} <Badge n={fr.incoming.length} /></h4>
            {fr.incoming.map((r) => <FriendRequest key={r.id} r={r} onDone={reload} onOpen={setPeer} />)}
          </section>
        )}
        <section>
          <h4>{T('最近消息')}</h4>
          {chats.length ? chats.map((c) => (
            <button key={c.id} type="button" className={`msg-peer ${peer === c.id ? 'on' : ''}`} onClick={() => setPeer(c.id)}>
              <Avatar id={c.avatar} size={34} offline={!c.online} />
              <span className="msg-peer-main">
                <span className="msg-peer-name">{c.nickname}<VipChip level={c.vip} />{!c.friend && <small className="msg-tag">{T('陌生人')}</small>}</span>
                <small className="msg-peer-last">{c.last ? `${c.last.from === user.id ? T('我：') : ''}${c.last.text}` : ''}</small>
              </span>
              <span className="msg-peer-meta">
                {c.last && <small>{when(c.last.at)}</small>}
                <Badge n={c.unread} />
              </span>
            </button>
          )) : <div className="msg-hint">{T('还没有私信')}</div>}
        </section>
        <section>
          <h4>{T('我的好友（{n}）', { n: fr.friends.length })}</h4>
          {fr.friends.length ? fr.friends.map((f) => (
            <button key={f.id} type="button" className={`msg-peer ${peer === f.id ? 'on' : ''}`} onClick={() => setPeer(f.id)}>
              <Avatar id={f.avatar} size={30} offline={!f.online} />
              <span className="msg-peer-main"><span className="msg-peer-name">{f.nickname}<VipChip level={f.vip} /></span></span>
              <small className={`msg-online ${f.online ? 'on' : ''}`}>{T(f.online ? '在线' : '离线')}</small>
            </button>
          )) : <div className="msg-hint">{T('还没有好友：在上面输入对方的用户名添加，或者在牌桌上点对方头像')}</div>}
          {fr.outgoing.length > 0 && <div className="msg-hint">{T('等待对方同意：{names}', { names: fr.outgoing.map((o) => o.nickname).join(T('、')) })}</div>}
        </section>
      </aside>
      <section className="msg-main">
        {peer != null ? <Conversation key={peer} uid={peer} onBack={() => setPeer(null)} onChanged={reload} />
          : <div className="msg-empty">{T('选择左边的好友或会话开始聊天')}<br /><small>{T('互相加为好友后才能随意发消息；不是好友时，对方回复之前只能发一条')}</small></div>}
      </section>
    </div>
  );
}

/** 找人：输入用户名（不支持按 ID 找，ID 不对玩家显示），结果卡片上可以加好友、发消息 */
function FindUser({ onOpen, onChanged }) {
  const { notify } = useStore();
  const [q, setQ] = useState('');
  const [found, setFound] = useState(null);
  const [err, setErr] = useState('');
  const search = async (e) => {
    e.preventDefault();
    setErr('');
    setFound(null);
    try {
      setFound((await api(`/social/find?q=${encodeURIComponent(q.trim())}`)).user);
    } catch (e2) {
      setErr(e2.message);
    }
  };
  const add = async () => {
    try {
      const r = await api('/friends/request', { method: 'POST', body: { uid: found.id } });
      notify(r.friend ? T('你和 {name} 已经是好友了', { name: found.nickname }) : T('好友申请已发出，等对方同意'), 'success');
      setFound(null);
      setQ('');
      onChanged();
    } catch (e2) {
      notify(e2.message, 'error');
    }
  };
  return (
    <div className="msg-find">
      <form onSubmit={search}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={T('输入玩家的用户名（登录账号）')} maxLength={32} />
        <button className="btn-primary" disabled={!q.trim()}>{T('查找')}</button>
      </form>
      {err && <div className="form-error">{err}</div>}
      {found && (
        <div className="msg-found">
          <Avatar id={found.avatar} size={34} offline={!found.online} />
          <span className="msg-peer-main"><span className="msg-peer-name">{found.nickname}<VipChip level={found.vip} /></span><small>{T(found.online ? '在线' : '离线')}</small></span>
          {!found.friend && <button type="button" className="btn-primary sm" onClick={add}>{T('加好友')}</button>}
          <button type="button" className="btn-ghost dark sm" onClick={() => { onOpen(found.id); setFound(null); setQ(''); }}>{T('发消息')}</button>
        </div>
      )}
    </div>
  );
}

function FriendRequest({ r, onDone, onOpen }) {
  const { notify } = useStore();
  const act = async (what) => {
    try {
      await api(`/friends/${what}`, { method: 'POST', body: { uid: r.id } });
      if (what === 'accept') notify(T('你和 {name} 已经是好友了', { name: r.nickname }), 'success');
    } catch (e) {
      notify(e.message, 'error');
    }
    onDone();
  };
  return (
    <div className="msg-req">
      <button type="button" className="msg-req-who" onClick={() => onOpen(r.id)} title={T('看看 TA 发的消息')}>
        <Avatar id={r.avatar} size={30} offline={!r.online} />
        <span className="msg-peer-main"><span className="msg-peer-name">{r.nickname}</span><small>{r.text || T('想加你为好友')}</small></span>
      </button>
      <button type="button" className="btn-primary sm" onClick={() => act('accept')}>{T('同意')}</button>
      <button type="button" className="btn-ghost dark sm" onClick={() => act('reject')}>{T('拒绝')}</button>
    </div>
  );
}

/** 和某人的聊天 */
function Conversation({ uid, onBack, onChanged }) {
  const { user, chatEvent, friendEvent, notify, viewingChat } = useStore();
  const [d, setD] = useState(null); // { user, can, requested }
  const [list, setList] = useState([]); // 旧的在前
  const [more, setMore] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const box = useRef(null);
  const stick = useRef(true); // 在底部时，新消息来了自动滚到底

  const load = useCallback(async () => {
    try {
      const r = await api(`/chats/${uid}`);
      setD(r);
      setList(r.list.slice().reverse());
      setMore(r.more);
      setErr('');
    } catch (e) {
      setErr(e.message);
    }
  }, [uid]);
  useEffect(() => { load(); }, [load]);
  // 好友关系变了：重新取（能不能发、是不是好友）
  useEffect(() => { if (friendEvent?.user?.id === uid) load(); }, [friendEvent, uid, load]);

  // 正在看这个会话：收到 TA 的消息不弹提示，直接追加并标已读
  useEffect(() => {
    viewingChat.current = uid;
    return () => { viewingChat.current = null; };
  }, [uid, viewingChat]);
  useEffect(() => {
    const m = chatEvent?.message;
    if (!m || !((m.from === uid && m.to === user.id) || (m.from === user.id && m.to === uid))) return;
    setList((l) => (l.some((x) => x.id === m.id) ? l : [...l, m]));
    if (m.from === uid) {
      api(`/chats/${uid}/read`, { method: 'POST' }).catch(() => {});
      // 对方回复了：陌生人也能继续发了
      setD((x) => (x && !x.can.ok ? { ...x, can: { ok: true } } : x));
    }
  }, [chatEvent, uid, user.id]);

  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [list]);
  const onScroll = () => {
    const el = box.current;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  };

  const older = async () => {
    const el = box.current;
    const h = el.scrollHeight;
    const r = await api(`/chats/${uid}?before=${list[0].id}`);
    stick.current = false;
    setList((l) => [...r.list.slice().reverse(), ...l]);
    setMore(r.more);
    requestAnimationFrame(() => { el.scrollTop = el.scrollHeight - h; });
  };

  const send = async (e) => {
    e?.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const r = await api(`/chats/${uid}`, { method: 'POST', body: { text } });
      stick.current = true;
      setList((l) => (l.some((x) => x.id === r.message.id) ? l : [...l, r.message]));
      setText('');
      // 陌生人：发完这条要等对方回复
      if (!d.user.friend) setD((x) => ({ ...x, can: { error: '你们还不是好友，对方回复之前只能发一条消息。可以先加对方为好友', need: 'friend' } }));
      onChanged();
    } catch (e2) {
      notify(e2.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const addFriend = async () => {
    try {
      const r = await api('/friends/request', { method: 'POST', body: { uid } });
      notify(r.friend ? T('你和 {name} 已经是好友了', { name: d.user.nickname }) : T('好友申请已发出，等对方同意'), 'success');
      load();
      onChanged();
    } catch (e) {
      notify(e.message, 'error');
    }
  };
  const removeFriend = async () => {
    if (!await confirmDialog({ title: '删除好友', message: T('确定删除好友 {name}？聊天记录会保留，之后按陌生人的规则发消息。', { name: d.user.nickname }), danger: true, okText: '删除' })) return;
    try {
      await api('/friends/remove', { method: 'POST', body: { uid } });
      load();
      onChanged();
    } catch (e) {
      notify(e.message, 'error');
    }
  };

  if (err) return <div className="msg-empty">{err}<br /><button type="button" className="btn-ghost dark sm" onClick={onBack}>{T('返回')}</button></div>;
  if (!d) return <div className="msg-empty">{T('加载中…')}</div>;
  const o = d.user;
  const n = [...text.trim()].length;
  return (
    <div className="msg-conv">
      <div className="msg-conv-head">
        <button type="button" className="msg-back" onClick={onBack} aria-label={T('返回')}>‹</button>
        <Avatar id={o.avatar} size={32} offline={!o.online} />
        <span className="msg-peer-main">
          <span className="msg-peer-name">{o.nickname}<VipChip level={o.vip} />{!o.friend && <small className="msg-tag">{T('陌生人')}</small>}</span>
          <small>{T(o.online ? '在线' : '离线')}</small>
        </span>
        {o.friend ? <button type="button" className="btn-ghost dark sm" onClick={removeFriend}>{T('删除好友')}</button>
          : d.requested ? <small className="msg-hint">{T('已申请加好友')}</small>
            : <button type="button" className="btn-primary sm" onClick={addFriend}>{T('加好友')}</button>}
      </div>
      <div className="msg-lines" ref={box} onScroll={onScroll}>
        {more && <button type="button" className="btn-ghost dark sm msg-more" onClick={older}>{T('查看更早的消息')}</button>}
        {!list.length && <div className="msg-hint center">{T('还没有聊过天，打个招呼吧')}</div>}
        {list.map((m, i) => {
          const mine = m.from === user.id;
          // 隔 5 分钟以上显示一次时间
          const showTime = i === 0 || m.at - list[i - 1].at > 5 * 60e3;
          return (
            <div key={m.id}>
              {showTime && <div className="msg-time">{when(m.at)}</div>}
              <div className={`msg-line ${mine ? 'mine' : ''}`}>
                {!mine && <Avatar id={o.avatar} size={28} />}
                <div className="msg-bubble">{m.text}</div>
              </div>
            </div>
          );
        })}
      </div>
      {d.can.ok ? (
        <form className="msg-input" onSubmit={send}>
          <textarea rows={2} value={text} maxLength={CHAT_MAX_LEN * 2} placeholder={T('输入消息，Enter 发送，Shift+Enter 换行')}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }} />
          <div className="msg-input-bar">
            <small className={n > CHAT_MAX_LEN ? 'over' : ''}>{n} / {CHAT_MAX_LEN}</small>
            <button className="btn-primary" disabled={busy || !n || n > CHAT_MAX_LEN}>{T('发送')}</button>
          </div>
        </form>
      ) : (
        <div className="msg-blocked">
          {T(d.can.error)}
          {d.can.need === 'friend' && !d.requested && <button type="button" className="btn-primary sm" onClick={addFriend}>{T('加好友')}</button>}
        </div>
      )}
    </div>
  );
}
