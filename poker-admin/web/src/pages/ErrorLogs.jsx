/**
 * @file 错误日志（参考 gwallet 后台）：游戏服务 / 后台自己的 warn、error 日志，按天查看，新的在前
 *
 * 数据来自服务器上的 logs/error-<日期>.log（shared/log-viewer.js）。日志里有玩家 id、IP、单号等运营信息，
 * 所以要验证码（5 分钟内验证过的免输），查看会记一条操作日志。点一行展开全部字段（含错误堆栈）。
 */
import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { Notice, Pager, Pill, Tabs, fmtTime } from '../ui.jsx';

const SIZE = 20;
const SRC = [['game', '游戏服务'], ['admin', '管理后台']];

export default function ErrorLogs() {
  const [src, setSrc] = useState('game');
  const [dates, setDates] = useState(null); // null = 加载中
  const [f, setF] = useState({ date: '', level: '', q: '', page: 1 });
  const [q, setQ] = useState('');
  const [data, setData] = useState({ list: [], total: 0, truncated: false });
  const [open, setOpen] = useState(-1); // 展开的行
  const [err, setErr] = useState('');
  const [tick, setTick] = useState(0); // 刷新

  // 换来源时重新取日期，默认看最近一天
  useEffect(() => {
    setErr(''); setDates(null);
    api(`/errlogs/dates?src=${src}`).then((r) => {
      setDates(r.dates);
      setF((x) => ({ ...x, date: r.dates[0] || '', page: 1 }));
    }, (e) => { setErr(e.message); setDates([]); });
  }, [src, tick]);

  useEffect(() => {
    setOpen(-1);
    if (!f.date) { setData({ list: [], total: 0, truncated: false }); return; }
    setErr('');
    const p = new URLSearchParams({ src, date: f.date, level: f.level, q: f.q, page: String(f.page) });
    api(`/errlogs?${p}`).then(setData, (e) => setErr(e.message));
  }, [src, f]);

  return (
    <>
      <Notice error={err} warn={data.truncated && '这天的日志太大，只读了最后 20 MB'} />
      <div className="admin-panel">
        <form className="toolbar" onSubmit={(e) => { e.preventDefault(); setF({ ...f, q: q.trim(), page: 1 }); }}>
          <Tabs value={src} options={SRC} onChange={(v) => { setSrc(v); setQ(''); setF({ date: '', level: '', q: '', page: 1 }); }} />
          <select value={f.date} onChange={(e) => setF({ ...f, date: e.target.value, page: 1 })} disabled={!dates?.length}>
            {!dates?.length && <option value="">{dates ? '没有错误日志' : '加载中…'}</option>}
            {dates?.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <select value={f.level} onChange={(e) => setF({ ...f, level: e.target.value, page: 1 })}>
            <option value="">全部级别</option>
            <option value="error">error</option>
            <option value="warn">warn</option>
          </select>
          <input className="search" placeholder="关键字：模块、用户 id、错误信息…" value={q} onChange={(e) => setQ(e.target.value)} maxLength={200} />
          <button className="btn-primary sm">搜索</button>
          <span className="grow" />
          <button type="button" className="btn-ghost dark sm" onClick={() => setTick((t) => t + 1)}>刷新</button>
        </form>
        <div className="admin-table-wrap">
          <table className="admin-table errlog-table">
            <thead><tr><th>时间</th><th>级别</th><th>模块</th><th>消息</th></tr></thead>
            <tbody>
              {data.list.map((l, i) => (
                <React.Fragment key={i}>
                  <tr className="clickable" onClick={() => setOpen(open === i ? -1 : i)} title="点击展开 / 收起详情">
                    <td>{l.t ? fmtTime(Date.parse(l.t)) : '-'}</td>
                    <td><Pill color={l.level === 'error' ? 'red' : 'orange'}>{l.level || '?'}</Pill></td>
                    <td className="mono">{l.mod || '-'}</td>
                    <td className="wrap">{l.msg}{summary(l.fields) && <span className="errlog-brief">{summary(l.fields)}</span>}</td>
                  </tr>
                  {open === i && (
                    <tr className="errlog-detail"><td colSpan={4}><pre>{detail(l.fields)}</pre></td></tr>
                  )}
                </React.Fragment>
              ))}
              {!data.list.length && <tr><td colSpan={4} className="admin-empty">{f.date ? '没有记录' : '没有错误日志'}</td></tr>}
            </tbody>
          </table>
        </div>
        <Pager page={f.page} size={SIZE} total={data.total} onPage={(page) => setF({ ...f, page })} />
      </div>
    </>
  );
}

/** 一行里的简要字段：错误信息优先，其余 k=v，最多 160 字 */
function summary(fields) {
  if (!fields) return '';
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v && typeof v === 'object' && v.message) parts.push(v.message);
    else if (v === null || typeof v !== 'object') parts.push(`${k}=${v}`);
  }
  const s = parts.join(' · ');
  return s.length > 160 ? `${s.slice(0, 160)}…` : s;
}

/** 展开后的全部字段：堆栈单独成段，方便阅读 */
function detail(fields) {
  if (!fields || !Object.keys(fields).length) return '（没有其他字段）';
  const stacks = [];
  const rest = JSON.parse(JSON.stringify(fields), (k, v) => {
    if (k === 'stack' && typeof v === 'string') { stacks.push(v); return undefined; }
    return v;
  });
  return [JSON.stringify(rest, null, 2), ...stacks].join('\n\n');
}
