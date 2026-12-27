/**
 * @file 后台通用组件和工具：弹窗（确认 / 输入 / 表单）、分页、统计卡片、格式化
 */
import React, { useEffect, useState } from 'react';
import { formatAmount, formatUsdt } from '../../../shared/currency.js';

export { formatAmount, formatUsdt };

/** 游戏 key → 中文名 */
export const GAME_NAMES = {
  holdem: '德州扑克', guandan: '掼蛋', doukou: '双扣', doudizhu: '斗地主', shengji: '升级', niuniu: '牛牛', zhajinhua: '炸金花',
  mahjong: '大众麻将', hzmahjong: '杭州麻将', scmahjong: '四川麻将',
  gomoku: '五子棋', xiangqi: '象棋', junqi: '军棋', go: '围棋',
  blackjack: '21点', slots: '幸运7',
};
export const gameName = (k) => GAME_NAMES[k] || k;

/** 切换页面：go('users', 12) → #/users/12 */
export const go = (key, arg) => { window.location.hash = `/${key}${arg != null ? `/${arg}` : ''}`; };

/** 毫秒 → 2026/12/5 14:03:22 */
export const fmtTime = (ms) => (ms ? new Date(ms).toLocaleString('zh-CN', { hour12: false }) : '-');
/** 带正负号的趣豆 */
export const signed = (n) => (n > 0 ? `+${formatAmount(n)}` : n < 0 ? `-${formatAmount(-n)}` : '0');

// ---------- 弹窗 ----------

let pushDialog = null;

/**
 * 弹出对话框，返回 Promise：
 *   - 确认框：resolve(true/false)
 *   - 带 fields 的表单：resolve({ name: value }) 或 null（取消）
 * @param {{title:string, body?:React.ReactNode, fields?:{name:string,label:string,type?:string,placeholder?:string,value?:string,options?:{value:string,label:string}[]}[], ok?:string, danger?:boolean, alert?:boolean}} opts
 */
export function dialog(opts) {
  return new Promise((resolve) => pushDialog?.({ ...opts, resolve }));
}
export const confirmDialog = (title, body, extra = {}) => dialog({ title, body, ...extra });
export const alertDialog = (title, body) => dialog({ title, body, alert: true });

/** 认证器验证码输入框（弹框和登录页共用） */
export const CODE_FIELD = { name: 'code', label: '认证器 App 上的 6 位验证码', inputMode: 'numeric', maxLength: 6, autoComplete: 'one-time-code', className: 'code-input' };

/** 弹框要验证码：返回 6 位数字或 null（取消） */
export async function askTotp(message) {
  const v = await dialog({ title: '🔐 两步验证', body: message, fields: [CODE_FIELD], ok: '验证' });
  return v ? v.code.replace(/\s/g, '') || null : null;
}

/** 挂在 App 根部 */
export function DialogHost() {
  const [d, setD] = useState(null);
  useEffect(() => { pushDialog = setD; return () => { pushDialog = null; }; }, []);
  if (!d) return null;
  return <DialogBox key={Math.random()} d={d} close={(v) => { setD(null); d.resolve(v); }} />;
}

function DialogBox({ d, close }) {
  const [vals, setVals] = useState(() => Object.fromEntries((d.fields || []).map((f) => [f.name, f.value ?? ''])));
  const cancel = () => close(d.fields ? null : false);
  const ok = (e) => { e?.preventDefault(); close(d.fields ? vals : true); };
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') cancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && cancel()}>
      <form className="modal" onSubmit={ok}>
        <h3>{d.title}</h3>
        {d.body && <div className="modal-body">{d.body}</div>}
        {(d.fields || []).map((f, i) => (
          <label key={f.name} className="field">
            <span>{f.label}</span>
            {f.options ? (
              <select value={vals[f.name]} onChange={(e) => setVals({ ...vals, [f.name]: e.target.value })}>
                {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            ) : f.type === 'textarea' ? (
              <textarea rows={4} value={vals[f.name]} placeholder={f.placeholder} autoFocus={i === 0}
                onChange={(e) => setVals({ ...vals, [f.name]: e.target.value })} />
            ) : (
              <input type={f.type || 'text'} value={vals[f.name]} placeholder={f.placeholder} autoFocus={i === 0}
                inputMode={f.inputMode} maxLength={f.maxLength} autoComplete={f.autoComplete} className={f.className}
                onChange={(e) => setVals({ ...vals, [f.name]: e.target.value })} />
            )}
          </label>
        ))}
        <div className="modal-btns">
          {!d.alert && <button type="button" className="btn-ghost dark" onClick={cancel}>取消</button>}
          <button className={d.danger ? 'btn-danger' : 'btn-primary'} autoFocus={!d.fields}>{d.ok || '确定'}</button>
        </div>
      </form>
    </div>
  );
}

// ---------- 小组件 ----------

export function Stat({ label, value, sub, gold, warn }) {
  return (
    <div className={`admin-stat${gold ? ' qb' : ''}${warn ? ' warn' : ''}`}>
      <b>{value}</b>
      <span>{label}</span>
      {sub && <small>{sub}</small>}
    </div>
  );
}

export function Pager({ page, size, total, onPage }) {
  const pages = Math.max(1, Math.ceil(total / size));
  return (
    <div className="admin-pager">
      <button className="btn-ghost dark sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>上一页</button>
      <span>{page} / {pages}（共 {total} 条）</span>
      <button className="btn-ghost dark sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>下一页</button>
    </div>
  );
}

/** 一组互斥按钮（筛选用） */
export function Tabs({ value, options, onChange }) {
  return (
    <span className="seg">
      {options.map(([v, label]) => (
        <button key={v} type="button" className={v === value ? 'on' : ''} onClick={() => onChange(v)}>{label}</button>
      ))}
    </span>
  );
}

export function Pill({ color, children }) {
  return <span className={`pill${color ? ` ${color}` : ''}`}>{children}</span>;
}

/** 页面顶部的错误 / 警告条 */
export function Notice({ error, warn }) {
  if (error) return <div className="admin-error">{error}</div>;
  if (warn) return <div className="admin-warn">⚠ {warn}</div>;
  return null;
}
