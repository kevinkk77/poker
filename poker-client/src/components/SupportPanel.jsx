/**
 * @file 个人中心“客服”页（/me/support）：提交工单、和客服往来回复、结束工单、查看历史工单
 *
 * 同一时间只能有一个没结束的工单：有的话显示这个工单的对话；没有才显示提交表单。
 * 客服回复 / 结束时服务端推 socket 'ticket'（store 的 ticketEvent），这里据此刷新。
 * 规则和接口见 poker-server/src/tickets.js。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { useStore } from '../store.jsx';
import { confirmDialog } from '../dialog.jsx';
import {
  TICKET_CATEGORIES, TICKET_STATUS, ticketCategoryName, TICKET_TITLE_MAX, TICKET_TEXT_MIN, TICKET_TEXT_MAX, TICKET_AUTO_CLOSE_DAYS,
} from '../../../shared/tickets.js';
import { T, dateLocale } from '../i18n.js';

const fmtTime = (ms) => (ms ? new Date(ms).toLocaleString(dateLocale(), { hour12: false }) : '-');
const len = (s) => [...s].length;

/** 谁结束的 → 给玩家看的说法 */
const CLOSED_BY = { user: '你已结束', staff: '客服已处理完毕', auto: '超时自动结束' };

function StatusPill({ t }) {
  return <span className={`tk-pill tk-${t.status}`}>{T(TICKET_STATUS[t.status] || t.status)}</span>;
}

/** 往来消息 */
function Thread({ messages }) {
  const box = useRef(null);
  // 新消息在下面：只滚动对话框自己，不带动整个页面
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [messages]);
  return (
    <div className="tk-thread" ref={box}>
      {messages.map((m) => (
        m.from === 'system'
          ? <div key={m.id} className="tk-sys">{T(m.text)}<small>{fmtTime(m.at)}</small></div>
          : (
            <div key={m.id} className={`tk-msg ${m.from === 'user' ? 'mine' : 'staff'}`}>
              <div className="tk-who">{T(m.from === 'user' ? '我' : '🛟 客服')}<small>{fmtTime(m.at)}</small></div>
              <div className="tk-bubble">{m.text}</div>
            </div>
          )
      ))}
    </div>
  );
}

/** 提交工单 */
function NewTicket({ onDone }) {
  const { notify } = useStore();
  const [form, setForm] = useState({ category: '', title: '', text: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await api('/tickets', { method: 'POST', body: form });
      notify(T('工单已提交，客服会尽快回复'), 'success');
      onDone();
    } catch (e2) {
      setErr(e2.message);
      if ((e2.raw || e2.message).includes('没有结束')) onDone(); // 别的设备上已经提交了一个
    } finally {
      setBusy(false);
    }
  };
  const n = len(form.text.trim());
  return (
    <form className="tk-form" onSubmit={submit}>
      <label>{T('问题类型')}
        <select value={form.category} onChange={set('category')}>
          <option value="">{T('请选择')}</option>
          {TICKET_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{T(c.label)}</option>)}
        </select>
      </label>
      <label>{T('标题')}
        <input value={form.title} onChange={set('title')} maxLength={TICKET_TITLE_MAX} placeholder={T('一句话说明问题，如：提现 3 小时还没到账')} />
      </label>
      <label>{T('问题描述')}
        <textarea value={form.text} onChange={set('text')} rows={6} maxLength={TICKET_TEXT_MAX}
          placeholder={T('请写清楚发生了什么、什么时候、在哪个游戏或哪笔充值提现（金额、网络、交易哈希）等，方便客服尽快处理')} />
        <small className={n > TICKET_TEXT_MAX ? 'over' : ''}>{n} / {TICKET_TEXT_MAX}</small>
      </label>
      {err && <div className="me-err">{err}</div>}
      <button className="btn-primary" disabled={busy || !form.category || !form.title.trim() || n < TICKET_TEXT_MIN}>{T(busy ? '提交中…' : '提交工单')}</button>
    </form>
  );
}

/** 没结束的工单：对话、补充回复、结束 */
function ActiveTicket({ ticket, onChange }) {
  const { notify, ticketEvent } = useStore();
  const [messages, setMessages] = useState(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    api(`/tickets/${ticket.id}`).then((r) => setMessages(r.messages), (e) => setErr(e.message));
  }, [ticket.id]);
  useEffect(() => { load(); }, [load, ticket.updatedAt, ticketEvent]);

  const send = async (e) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await api(`/tickets/${ticket.id}/reply`, { method: 'POST', body: { text } });
      setText('');
      onChange();
    } catch (e2) {
      setErr(e2.message);
      onChange(); // 可能已经被客服结束了
    } finally {
      setBusy(false);
    }
  };
  const close = async () => {
    if (!await confirmDialog({ title: '结束工单', message: '问题已经解决了？结束后不能再在这个工单里回复，有新问题可以重新提交。', okText: '结束工单' })) return;
    try {
      await api(`/tickets/${ticket.id}/close`, { method: 'POST' });
      notify(T('工单已结束'), 'success');
    } catch (e2) {
      notify(e2.message, 'error');
    }
    onChange();
  };

  return (
    <div className="tk-active">
      <div className="tk-head">
        <b>{ticket.title}</b>
        <StatusPill t={ticket} />
        <small>{T('{cat} · 工单号 {id} · {time} 提交', { cat: T(ticketCategoryName(ticket.category)), id: ticket.id, time: fmtTime(ticket.createdAt) })}</small>
      </div>
      <p className="me-sub">
        {ticket.status === 'replied'
          ? T('客服已回复，请查看后回复。{n} 天内没有回复，工单会自动结束。', { n: TICKET_AUTO_CLOSE_DAYS })
          : T('已收到你的问题，客服会尽快回复。需要补充的信息可以直接在下面发送。')}
      </p>
      {messages ? <Thread messages={messages} /> : <div className="me-empty">{err || T('加载中…')}</div>}
      <form className="tk-reply" onSubmit={send}>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={TICKET_TEXT_MAX} placeholder={T('补充说明或回复客服…')} />
        {err && <div className="me-err">{err}</div>}
        <div className="tk-actions">
          <button type="button" className="btn-ghost dark" onClick={close}>{T('✅ 问题已解决，结束工单')}</button>
          <button className="btn-primary" disabled={busy || !text.trim()}>{T(busy ? '发送中…' : '发送')}</button>
        </div>
      </form>
    </div>
  );
}

/** 历史工单：点开看往来消息 */
function PastTicket({ t }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState(null);
  const toggle = () => {
    setOpen((o) => !o);
    if (!messages) api(`/tickets/${t.id}`).then((r) => setMessages(r.messages), () => setMessages([]));
  };
  return (
    <div className={`tk-past ${open ? 'open' : ''}`}>
      <button type="button" className="tk-past-head" onClick={toggle}>
        <span className="tk-past-title">{t.title}</span>
        <small>{T(ticketCategoryName(t.category))} · {fmtTime(t.createdAt)}</small>
        <span className="tk-pill tk-closed">{T(CLOSED_BY[t.closedBy] || TICKET_STATUS.closed)}</span>
        <i>{open ? '▾' : '▸'}</i>
      </button>
      {open && (messages ? <Thread messages={messages} /> : <div className="me-empty">{T('加载中…')}</div>)}
    </div>
  );
}

export default function SupportPanel() {
  const { ticketEvent } = useStore();
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    api('/tickets').then(setData, (e) => setErr(e.message));
  }, []);
  useEffect(() => { load(); }, [load, ticketEvent]);

  if (!data) return <section className="me-card"><div className="me-empty">{err || T('加载中…')}</div></section>;
  const past = data.list.filter((t) => t.status === 'closed');
  return (
    <div className="me-stack">
      <section className="me-card">
        <h3>{T('🛟 联系客服')} <small>{T('同一时间只能有一个处理中的工单，结束后才能提交新的')}</small></h3>
        {data.active ? <ActiveTicket ticket={data.active} onChange={load} /> : (
          <>
            <p className="me-sub">{T('遇到充值提现、游戏、账号等问题，提交工单后客服会在这里回复，同时会有站内消息提醒。')}</p>
            <p className="me-sub tk-warn">{T('⚠️ 客服不会向你索要密码或邮箱验证码，请不要在工单里发送这些信息。')}</p>
            <NewTicket onDone={load} />
          </>
        )}
      </section>
      {past.length > 0 && (
        <section className="me-card">
          <h3>{T('📋 历史工单')} <small>{T('最近 20 个')}</small></h3>
          {past.map((t) => <PastTicket key={t.id} t={t} />)}
        </section>
      )}
    </div>
  );
}
