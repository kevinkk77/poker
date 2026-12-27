/**
 * @file 多语言（繁体中文 / 简体中文 / English）
 *
 * 做法：代码里的界面文字照旧写简体中文，显示时用 T('简体原文') 包一下（i18n.js 里叫 t，导出别名 T）；原文就是翻译表的键。
 *   - 简体：原样显示
 *   - 繁体：locales/zh-Hant.json（scripts/i18n.mjs 用 macOS 自带的 ICU 简转繁 + 台湾用语表自动生成，别手改）
 *   - 英文：locales/en.json（人工翻译；scripts/i18n.mjs 会列出缺的键）
 *
 * 插值：T('共 {n} 局', { n: 3 })。服务端发来的文字（报错、系统消息、牌桌提示）也走 T()：
 * 先按原文查，查不到再按服务端模板匹配（脚本把 `余额不足，还差 ${x}` 提取成键“余额不足，还差 {0}”），
 * 匹配出来的变量部分如果是中文（比如游戏名）也会再翻译一次。
 *
 * 切换语言时整页刷新（setLang），所以组件里直接调用 T() 就行，不用订阅变化。
 * 玩家输入的内容（昵称、聊天、小喇叭）不要套 T()。
 */
import { DEALER_MARK } from './dealer.js';

/** 可选语言：[代码, 用该语言写的名字] */
export const LANGS = [
  ['zh-Hant', '繁體中文'],
  ['zh-Hans', '简体中文'],
  ['en', 'English'],
];
const KEY = 'quwan_lang';
/** 默认繁体中文 */
export const DEFAULT_LANG = 'zh-Hant';

function readLang() {
  // 网址带 ?lang=（搜索引擎收录的多语言首页，见 poker-server/src/seo.js）：用它并记住，再从地址栏去掉，
  // 免得之后在设置里切换语言刷新时又被这个参数改回来
  try {
    const u = new URL(window.location.href);
    const q = u.searchParams.get('lang');
    if (q != null) {
      u.searchParams.delete('lang');
      window.history.replaceState(window.history.state, '', u.pathname + u.search + u.hash);
      if (LANGS.some(([k]) => k === q)) {
        try { localStorage.setItem(KEY, q); } catch { /* 忽略 */ }
        return q;
      }
    }
  } catch { /* 忽略 */ }
  try {
    const v = localStorage.getItem(KEY);
    if (LANGS.some(([k]) => k === v)) return v;
  } catch { /* 隐私模式等读不到 localStorage */ }
  return DEFAULT_LANG;
}

/** 当前语言 */
export let lang = readLang();
let dict = {};
/** 繁体：查不到的文字逐字转换（只用于服务端临时拼出来、没进翻译表的文字） */
let chars = null;

/** 启动时调用一次（main.jsx 在渲染前 await）：按当前语言加载翻译表 */
export async function initI18n() {
  if (lang === 'en') dict = (await import('./locales/en.json')).default;
  else if (lang === 'zh-Hant') {
    const [d, c] = await Promise.all([import('./locales/zh-Hant.json'), import('./locales/zh-Hant-chars.json')]);
    dict = d.default;
    chars = c.default;
  }
  const html = lang === 'en' ? 'en' : lang === 'zh-Hant' ? 'zh-Hant' : 'zh-CN';
  // 没登录时打开首页 / 登录页：服务端已经按同一种语言输出了带关键词的标题（搜索引擎渲染后看到的也是它），保留；
  // 其他情况用简短的平台名
  let guest = false;
  try { guest = !localStorage.getItem('quwan_token'); } catch { /* 忽略 */ }
  const seoPage = guest && ['/', '/login'].includes(window.location.pathname) && document.documentElement.lang === html;
  document.documentElement.lang = html;
  if (!seoPage) document.title = t('趣玩游戏大厅');
}

/** 切换语言：保存后整页刷新 */
export function setLang(l) {
  if (l === lang || !LANGS.some(([k]) => k === l)) return;
  try { localStorage.setItem(KEY, l); } catch { /* 忽略 */ }
  window.location.reload();
}

/** 座位上的庄家小标记：中文“庄”，英文 D（“庄”单独出现时翻译成 Banker） */
export const dealerTag = () => (lang === 'en' ? 'D' : t(DEALER_MARK));

/** 日期时间的 locale（toLocaleString 用） */
export const dateLocale = () => (lang === 'en' ? 'en-US' : lang === 'zh-Hant' ? 'zh-TW' : 'zh-CN');
/** 语音播报用的语言 */
export const speechLang = () => (lang === 'en' ? 'en-US' : lang === 'zh-Hant' ? 'zh-TW' : 'zh-CN');

const HAN = /[一-鿿]/;

/** 服务端模板（含 {0} {1}…）编译成正则，第一次用到时才编译 */
let patterns = null;
function compile() {
  patterns = [];
  for (const k of Object.keys(dict)) {
    if (!/\{\d+\}/.test(k)) continue;
    const re = new RegExp(`^${k.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\d+)\}/g, '([\\s\\S]+?)')}$`);
    const idx = [...k.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));
    patterns.push({ re, idx, out: dict[k] });
  }
  // 固定文字多的模板先试，避免“{0}”这种太宽的先匹配上
  patterns.sort((a, b) => b.re.source.replace(/\(\[\\s\\S\]\+\?\)/g, '').length - a.re.source.replace(/\(\[\\s\\S\]\+\?\)/g, '').length);
}

/** 查不到时的缓存（服务端消息会反复出现） */
const cache = new Map();

/** 一段文字的翻译（不含插值）：原文 → 模板 → 繁体逐字转换 → 原样 */
function lookup(src, deep = true) {
  const hit = dict[src];
  if (hit !== undefined) return hit;
  if (!HAN.test(src)) return src;
  if (cache.has(src)) return cache.get(src);
  let out = null;
  if (!patterns) compile();
  for (const p of patterns) {
    const m = p.re.exec(src);
    if (!m) continue;
    const vals = [];
    p.idx.forEach((n, i) => { vals[n] = deep ? lookup(m[i + 1], false) : m[i + 1]; });
    out = p.out.replace(/\{(\d+)\}/g, (s, n) => (vals[n] !== undefined ? vals[n] : s));
    break;
  }
  if (out == null) out = chars && deep ? [...src].map((c) => chars[c] || c).join('') : src;
  if (cache.size > 2000) cache.clear();
  cache.set(src, out);
  return out;
}

/**
 * 翻译
 * @param {string} src 简体原文（也就是翻译表的键）
 * @param {Record<string, any>} [vars] 插值：原文里的 {name}
 * @returns {string}
 */
export function t(src, vars) {
  if (src == null || src === '') return src;
  let s = lang === 'zh-Hans' ? String(src) : lookup(String(src));
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return s;
}

/** 组件里用 T（很多文件已经有叫 t 的局部变量，比如 map((t) => …)） */
export { t as T };

/** 大数字的简短写法：中文 1.5 万 / 2 亿，英文 15K / 200M / 3B */
export function bigNum(n, digits = 2) {
  const f = (x) => +x.toFixed(digits);
  if (lang === 'en') {
    if (n >= 1e9) return `${f(n / 1e9)}B`;
    if (n >= 1e6) return `${f(n / 1e6)}M`;
    if (n >= 1e4) return `${f(n / 1e3)}K`;
  } else {
    if (n >= 1e8) return t('{n} 亿', { n: f(n / 1e8) });
    if (n >= 1e4) return t('{n} 万', { n: f(n / 1e4) });
  }
  return Math.floor(n).toLocaleString();
}
