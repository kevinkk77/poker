/**
 * @file 客服工单：玩家在“个人中心 · 客服”提交的问题。#/tickets 列表，#/tickets/<工单号> 详情（回复、结束）
 *
 * 列表、详情直接读库；回复、结束经游戏服务（/internal），玩家会收到站内消息。
 * 玩家那边只显示“客服”，看不到是哪个管理员回复的；这里显示管理员用户名，操作也记进操作日志。
 * 规则见 poker-server/src/tickets.js：每个玩家同一时间最多一个没结束的工单；客服回复后玩家 7 天没回应自动结束。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Notice, Pager, Pill, Tabs, alertDialog, confirmDialog, fmtTime, go } from '../ui.jsx';
import { TICKET_STATUS, ticketCategoryName, TICKET_ADMIN_TEXT_MAX, TICKET_AUTO_CLOSE_DAYS } from '../../../../shared/tickets.js';

const SIZE = 20;
const STATUS_TABS = [['open', '等待处理'], ['replied', '已回复'], ['closed', '已结束'], ['all', '全部']];
const STATUS_COLOR = { open: 'red', replied: 'green', closed: '' };

export function TicketStatus({ status }) {
  return <Pill color={STATUS_COLOR[status]}>{TICKET_STATUS[status] || status}</Pill>;
}

/** 谁结束的 */
const closedByText = (by) => (by === 'user' ? '玩家自己结束' : by === 'auto' ? `玩家 ${TICKET_AUTO_CLOSE_DAYS} 天没回复，自动结束` : by ? `${by} 结束` : '');

/** 距离现在多久（等待时间） */
function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return `${m} 分钟`;
  if (m < 1440) return `${Math.floor(m / 60)} 小时`;
  return `${Math.floor(m / 1440)} 天`;
}

function TicketList() {
  const [status, setStatus] = useState('open');
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const load = useCallback(() => {
    setErr('');
    api(`/tickets?status=${status}&page=${page}&size=${SIZE}`).then(setData, (e) => setErr(e.message));
  }, [status, page]);
  useEffect(() => { load(); }, [load]);

  return (
    <>
      <Notice error={err} />
      <div className="admin-panel">
        <div className="toolbar">
          <Tabs value={status} options={STATUS_TABS} onChange={(v) => { setStatus(v); setPage(1); }} />
          <small className="muted">{status === 'open' ? '等得最久的在前；玩家回复后会回到这里' : status === 'replied' ? `等玩家回复，${TICKET_AUTO_CLOSE_DAYS} 天没回复自动结束` : ''}</small>
          <span className="grow" />
          <button className="btn-ghost dark sm" onClick={load}>刷新</button>
        </div>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead><tr><th>工单</th><th>玩家</th><th>类型</th><th>状态</th><th>消息</th><th>提交时间</th><th>{status === 'closed' ? '结束时间' : '最后消息'}</th></tr></thead>
            <tbody>
              {data?.list.map((t) => (
                <tr key={t.id} className="clickable" onClick={() => go('tickets', t.id)}>
                  <td className="wrap"><b>{t.title}</b><small className="muted">#{t.id}</small></td>
                  <td>{t.nickname || t.username || `#${t.uid}`}<small className="muted">{t.username} · ID {t.uid}{t.vip ? ` · VIP${t.vip}` : ''}</small></td>
                  <td>{ticketCategoryName(t.category)}</td>
                  <td><TicketStatus status={t.status} /></td>
                  <td>{t.msgs}</td>
                  <td>{fmtTime(t.createdAt)}</td>
                  <td>{t.status === 'closed' ? <>{fmtTime(t.closedAt)}<small className="muted">{closedByText(t.closedBy)}</small></>
                    : <>{fmtTime(t.updatedAt)}<small className="muted">{t.lastFrom === 'user' ? `玩家已等 ${ago(t.updatedAt)}` : '客服回复'}</small></>}</td>
                </tr>
              ))}
              {data && !data.list.length && <tr><td colSpan={7} className="admin-empty">没有工单</td></tr>}
            </tbody>
          </table>
        </div>
        {data && data.total > SIZE && <Pager page={page} size={SIZE} total={data.total} onPage={setPage} />}
      </div>
    </>
  );
}

function TicketDetail({ id }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setErr('');
    api(`/tickets/${id}`).then(setData, (e) => setErr(e.message));
  }, [id]);
  useEffect(() => { load(); }, [load]);

  const replyTo = async (close) => {
    if (close && !await confirmDialog('回复并结束', '发送回复后直接结束工单，玩家不能再在这个工单里回复（可以提交新工单）。', { ok: '回复并结束' })) return;
    setBusy(true);
    try {
      await api(`/tickets/${id}/reply`, { method: 'POST', body: { text, close } });
      setText('');
      load();
    } catch (e) {
      alertDialog('回复失败', e.message);
      load();
    } finally {
      setBusy(false);
    }
  };
  const closeIt = async () => {
    if (!await confirmDialog('结束工单', '不回复，直接结束这个工单？玩家会收到“工单已结束”的站内消息。', { ok: '结束', danger: true })) return;
    try {
      await api(`/tickets/${id}/close`, { method: 'POST' });
    } catch (e) {
      alertDialog('操作失败', e.message);
    }
    load();
  };

  if (!data) return <><a href="#/tickets">← 返回工单列表</a><Notice error={err} />{!err && <div className="admin-empty">加载中…</div>}</>;
  const t = data.ticket;
  const open = t.status !== 'closed';
  return (
    <>
      <div className="toolbar"><a href="#/tickets">← 返回工单列表</a><span className="grow" /><button className="btn-ghost dark sm" onClick={load}>刷新</button></div>
      <Notice error={err} />
      <div className="admin-panel tk-detail">
        <div className="tk-title"><b>{t.title}</b><TicketStatus status={t.status} /></div>
        <div className="tk-meta muted">
          #{t.id} · {ticketCategoryName(t.category)} · {fmtTime(t.createdAt)} 提交 ·
          玩家 <a href={`#/users/${t.uid}`}>{t.nickname || t.username}（{t.username} · ID {t.uid}{t.vip ? ` · VIP${t.vip}` : ''}）</a>
          {!open && <> · {fmtTime(t.closedAt)} {closedByText(t.closedBy)}</>}
        </div>
        <div className="tk-thread">
          {data.messages.map((m) => (
            m.sender === 'system'
              ? <div key={m.id} className="tk-sys">{m.text}<small>{fmtTime(m.at)}</small></div>
              : (
                <div key={m.id} className={`tk-msg ${m.sender}`}>
                  <div className="tk-who">{m.sender === 'user' ? '玩家' : `客服 ${m.admin || ''}`}<small>{fmtTime(m.at)}</small></div>
                  <div className="tk-bubble">{m.text}</div>
                </div>
              )
          ))}
        </div>
        {open ? (
          <>
            <textarea className="notice-input" rows={4} maxLength={TICKET_ADMIN_TEXT_MAX} value={text} onChange={(e) => setText(e.target.value)}
              placeholder="回复玩家（玩家看到的是“客服”，看不到你的用户名）。不要向玩家索要密码、验证码。" />
            <div className="toolbar">
              <button className="btn-primary sm" disabled={busy || !text.trim()} onClick={() => replyTo(false)}>回复</button>
              <button className="btn-ghost dark sm" disabled={busy || !text.trim()} onClick={() => replyTo(true)}>回复并结束</button>
              <span className="grow" />
              <button className="btn-ghost dark sm" disabled={busy} onClick={closeIt}>不回复，直接结束</button>
            </div>
          </>
        ) : <p className="muted">工单已结束，不能再回复。</p>}
      </div>
      {data.others.length > 0 && (
        <div className="admin-panel">
          <div className="toolbar"><b>这个玩家的其他工单</b><small className="muted">最近 10 个</small></div>
          <table className="admin-table">
            <tbody>
              {data.others.map((o) => (
                <tr key={o.id} className="clickable" onClick={() => go('tickets', o.id)}>
                  <td className="wrap">{o.title}<small className="muted">#{o.id}</small></td>
                  <td><TicketStatus status={o.status} /></td>
                  <td>{fmtTime(o.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export default function Tickets({ arg }) {
  return arg ? <TicketDetail key={arg} id={arg} /> : <TicketList />;
}
