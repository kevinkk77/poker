/**
 * @file 统一的确认弹窗（页面正中间），代替浏览器自带的 window.confirm / alert（那些在浏览器顶部弹出，样式也不统一）。
 *
 *   const ok = await confirmDialog({ title: '是否退出游戏平台？', message: '…', okText: '退出', danger: true });
 *   if (ok) …
 *
 * App 里挂一个 <DialogHost />。同一时间只显示一个弹窗：新弹窗会把旧的按“取消”关掉。
 * 点遮罩、按 Esc 等于取消，按 Enter 等于确定。message 里的换行会照常显示。
 */
import { useEffect, useState } from 'react';
import { T } from './i18n.js';

/** 字符串才翻译（标题、内容也可能是 JSX） */
const tt = (x) => (typeof x === 'string' ? T(x) : x);

let show = null; // DialogHost 挂载后提供
let pending = null; // 当前弹窗的 resolve

/**
 * 弹出确认框。
 * @param {object} o
 * @param {string} o.title 标题（一句话问题）
 * @param {import('react').ReactNode} [o.message] 补充说明
 * @param {string} [o.icon] 标题上方的图标（emoji）
 * @param {string} [o.okText] 确定按钮文字，默认“确定”
 * @param {string|null} [o.cancelText] 取消按钮文字，默认“取消”；传 null 只显示一个按钮（提示框）
 * @param {boolean} [o.danger] 确定按钮用红色（认输、离开扣钱、退出等）
 * @param {string} [o.check] 按钮上方加一个勾选框（比如“下次不再显示”），文字为这个值
 * @param {(checked:boolean, ok:boolean) => void} [o.onClose] 关闭时回调，带上勾选框的状态
 * @returns {Promise<boolean>} 点了确定为 true
 */
export function confirmDialog(o) {
  if (!show) return Promise.resolve(window.confirm([o.title, o.message].filter((x) => typeof x === 'string').join('\n\n')));
  pending?.(false);
  return new Promise((resolve) => {
    pending = resolve;
    show(o);
  });
}

/** 只有一个“知道了”按钮的提示框 */
export const alertDialog = (o) => confirmDialog({ okText: '知道了', cancelText: null, ...o });

export function DialogHost() {
  const [d, setD] = useState(null);
  const [checked, setChecked] = useState(false);
  useEffect(() => { setChecked(false); }, [d]);
  useEffect(() => {
    show = setD;
    return () => { show = null; };
  }, []);
  const close = (ok) => {
    const r = pending;
    pending = null;
    d?.onClose?.(checked, ok);
    setD(null);
    r?.(ok);
  };
  useEffect(() => {
    if (!d) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') close(false);
      else if (e.key === 'Enter') { e.preventDefault(); close(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [d, checked]);
  if (!d) return null;
  // 文字统一在这里翻译：调用方可以直接传简体原文或服务端返回的报错
  const cancel = d.cancelText === undefined ? T('取消') : tt(d.cancelText);
  return (
    <div className="modal-mask dialog-mask" onClick={() => close(false)}>
      <div className="modal dialog" role="alertdialog" aria-label={tt(d.title)} onClick={(e) => e.stopPropagation()}>
        {d.icon && <div className="dialog-icon">{d.icon}</div>}
        <h3>{tt(d.title)}</h3>
        {d.message && <div className="dialog-msg">{tt(d.message)}</div>}
        {d.check && (
          <label className="dialog-check">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} /> {tt(d.check)}
          </label>
        )}
        <div className="dialog-btns">
          {cancel !== null && <button type="button" className="btn-ghost dark" onClick={() => close(false)}>{cancel}</button>}
          <button type="button" className={d.danger ? 'btn-danger' : 'btn-primary'} autoFocus onClick={() => close(true)}>{d.okText ? tt(d.okText) : T('确定')}</button>
        </div>
      </div>
    </div>
  );
}

/** 退出登录前确认：“是否退出游戏平台？” */
export async function confirmLogout(logout) {
  if (await confirmDialog({ icon: '👋', title: '是否退出游戏平台？', message: '退出后需要重新登录。', okText: '退出', danger: true })) logout();
}
