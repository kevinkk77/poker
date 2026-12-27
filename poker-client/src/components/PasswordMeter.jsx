/**
 * @file 密码强度条（注册、修改密码时显示在密码框下面）
 *
 *   ▮▮▯  中 · 可以加入符号，或者再长一些，会更安全
 *
 * 规则和强度算法在 shared/password.js（服务端用同一套规则校验）。
 */
import { passwordStrength } from '../../../shared/password.js';

export default function PasswordMeter({ password, username }) {
  if (!password) return null;
  const { level, label, tip } = passwordStrength(password, username);
  return (
    <div className={`pw-meter lv${level}`} aria-live="polite">
      <div className="pw-bars"><i /><i /><i /></div>
      <span className="pw-label">{label}</span>
      <span className="pw-tip">{tip}</span>
    </div>
  );
}
