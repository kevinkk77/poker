/**
 * @file 语言切换（登录页右上角、个人中心「设置」）：繁體中文 / 简体中文 / English，切换后整页刷新
 */
import { LANGS, lang, setLang, T } from '../i18n.js';

export default function LangSelect({ className = '' }) {
  return (
    <label className={`lang-select ${className}`}>
      <span aria-hidden>🌐</span>
      <select value={lang} onChange={(e) => setLang(e.target.value)} aria-label={T('语言')}>
        {LANGS.map(([k, name]) => <option key={k} value={k}>{name}</option>)}
      </select>
    </label>
  );
}
