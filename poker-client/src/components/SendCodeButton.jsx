/**
 * @file “发送验证码”按钮（找回密码、绑定邮箱共用）：点了调 onSend，发送成功后 60 秒倒计时才能再发
 */
import { useEffect, useState } from 'react';
import { T } from '../i18n.js';

/** @param {{onSend:()=>Promise<boolean>, disabled?:boolean}} p onSend 返回是否发送成功 */
export default function SendCodeButton({ onSend, disabled }) {
  const [left, setLeft] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!left) return undefined;
    const t = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);
  const click = async () => {
    setBusy(true);
    try {
      if (await onSend()) setLeft(60);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="btn-code" disabled={disabled || busy || left > 0} onClick={click}>
      {busy ? T('发送中…') : left ? T('{n} 秒后重发', { n: left }) : T('发送验证码')}
    </button>
  );
}

