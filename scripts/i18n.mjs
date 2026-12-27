#!/usr/bin/env node
/**
 * 多语言翻译表维护（见 poker-client/src/i18n.js）
 *
 *   node scripts/i18n.mjs          提取所有界面文字 → 重新生成繁体表（要在 macOS 上跑，用系统自带的 ICU 简转繁），
 *                                  列出英文表缺的键并写到 poker-client/src/locales/en.todo.json（填好后合并进 en.json）
 *   node scripts/i18n.mjs --check  只检查（任何系统都能跑，测试里用）：繁体表、英文表是不是覆盖了所有键；
 *                                  前端还有没包 t() 的中文（JSX 里的文字、带 ${} 的中文模板）也会列出来
 *
 * 键从哪里来：
 *   - 前端 poker-client/src：所有中文字符串字面量（t('…') 的参数、标签数据等）
 *   - 服务端 poker-server/src 和 shared/：会显示给玩家的中文字符串（报错、系统消息、牌桌提示、游戏名……）；
 *     模板字符串 `还差 ${x} 趣豆` 提取成“还差 {0} 趣豆”，前端收到服务端文字时按它匹配
 *   注释、log.xxx(…) / console.xxx(…) 里的不算。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOC = path.join(ROOT, 'poker-client/src/locales');
const HAN = /[一-鿿]/;

/** 前端不提取的文件 */
const CLIENT_SKIP = [/\/locales\//, /\/i18n\.js$/];
/** 服务端 / shared 不提取的文件：只给后台、日志、数据库用的；seo.js 自带三种语言的文字 */
const SERVER_SKIP = [
  /internal-api\.js$/, /migrate\.js$/, /tz-convert\.js$/, /partitions\.js$/, /mysql-db\.js$/, /mem-store\.js$/,
  /env\.js$/, /logger\.js$/, /badwords\.js$/, /seo\.js$/, /log-viewer\.js$/, /\.test\.js$/, /db-init/, /\/bots\//,
];

function walk(dir, exts, skip) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules') out.push(...walk(p, exts, skip)); } else if (exts.some((x) => e.name.endsWith(x)) && !skip.some((r) => r.test(p))) out.push(p);
  }
  return out;
}

/**
 * 扫一个文件：返回字符串字面量（模板里的 ${…} 换成 {0}{1}…）和代码里直接出现的中文（JSX 文字）
 * 简单的状态机：代码 / 行注释 / 块注释 / 单双引号 / 模板（可嵌套 ${}）。正则字面量里的引号可能干扰，项目里没遇到。
 */
export function scan(src) {
  const lits = []; // { text, tpl, line, before }
  const bare = []; // { line, text }
  let i = 0;
  let line = 1;
  const n = src.length;
  function readString(q) {
    const start = i; let s = '';
    i++;
    while (i < n && src[i] !== q) {
      if (src[i] === '\\') { s += src.slice(i, i + 2); i += 2; continue; }
      if (src[i] === '\n') line++;
      s += src[i++];
    }
    i++;
    return { s, start };
  }
  function readTemplate() {
    const start = i; i++;
    let s = ''; let k = 0;
    while (i < n && src[i] !== '`') {
      if (src[i] === '\\') { s += src.slice(i, i + 2); i += 2; continue; }
      if (src[i] === '$' && src[i + 1] === '{') {
        i += 2;
        code(1); // 递归扫 ${ } 里的代码，直到配对的 }
        s += `{${k++}}`;
        continue;
      }
      if (src[i] === '\n') line++;
      s += src[i++];
    }
    i++;
    return { s, start, k };
  }
  function code(depthStop) {
    let depth = 0;
    while (i < n) {
      const c = src[i];
      if (c === '\n') { line++; i++; continue; }
      if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2; line += (src.slice(i, end).match(/\n/g) || []).length; i = end; continue; }
      if (c === "'" || c === '"') {
        const l = line; const { s, start } = readString(c);
        if (HAN.test(s)) lits.push({ text: unescape(s), tpl: false, line: l, before: src.slice(Math.max(0, start - 60), start) });
        continue;
      }
      if (c === '`') {
        const l = line; const { s, start, k } = readTemplate();
        if (HAN.test(s)) lits.push({ text: unescape(s), tpl: k > 0, line: l, before: src.slice(Math.max(0, start - 60), start) });
        continue;
      }
      if (depthStop) {
        if (c === '{') depth++;
        else if (c === '}') { if (depth === 0) { i++; return; } depth--; }
      }
      if (HAN.test(c)) {
        const l = line; let s = '';
        while (i < n && !/[<>{}\n]/.test(src[i])) s += src[i++];
        // 中文对象键（`弃牌: [...]`）和正则字面量（`/太快/.test(x)`）不是界面文字
        const txt = s.trim();
        if (!/^[\u4e00-\u9fff]+:\s/.test(txt) && !/\/\.test\(/.test(txt)) bare.push({ line: l, text: txt });
        continue;
      }
      i++;
    }
  }
  code(0);
  return { lits, bare };
}

function unescape(s) {
  return s.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (m, e) => {
    if (e[0] === 'u') return String.fromCodePoint(parseInt(e.replace(/[u{}]/g, ''), 16));
    if (e[0] === 'x') return String.fromCharCode(parseInt(e.slice(1), 16));
    return { n: '\n', t: '\t', r: '\r', '\n': '' }[e] ?? e;
  });
}

const isLog = (before) => /\b(log|console|logger\(\s*'[^']*'\s*\))\.\w+\(\s*$/.test(before) || /\blogger\(\s*$/.test(before);

/** 所有键 + 前端的问题 */
export function collect() {
  const keys = new Set();
  const problems = [];
  for (const f of walk(path.join(ROOT, 'poker-client/src'), ['.js', '.jsx'], CLIENT_SKIP)) {
    const rel = path.relative(ROOT, f);
    const { lits, bare } = scan(fs.readFileSync(f, 'utf8'));
    for (const l of lits) {
      if (isLog(l.before)) continue;
      if (l.tpl) { problems.push(`${rel}:${l.line} 中文模板字符串要改成 T('…{x}…', {x})：${l.text.slice(0, 40)}`); continue; }
      keys.add(l.text);
    }
    for (const b of bare) problems.push(`${rel}:${b.line} JSX 里的中文没有包 T()：${b.text.slice(0, 40)}`);
  }
  // 运行时拼出来、源码里没有整串的文字：麻将牌名（shared/mahjong-rules.js 的 tileName）
  for (const n of '一二三四五六七八九') for (const su of '万筒条') keys.add(n + su);
  keys.add('（{x}）'); // 只有全角符号、没有汉字，扫描时不算中文
  keys.add('、');
  const serverFiles = [
    ...walk(path.join(ROOT, 'poker-server/src'), ['.js'], SERVER_SKIP),
    ...walk(path.join(ROOT, 'shared'), ['.js'], SERVER_SKIP),
  ];
  for (const f of serverFiles) {
    for (const l of scan(fs.readFileSync(f, 'utf8')).lits) {
      if (isLog(l.before)) continue;
      // 太宽的模板（几乎全是变量）匹配不出东西，跳过
      if (l.tpl && l.text.replace(/\{\d+\}/g, '').replace(/[\s，。、：:,.!！？?（）()·\-—/]/g, '').length < 2) continue;
      keys.add(l.text);
    }
  }
  return { keys: [...keys].sort(), problems };
}

/** 台湾用语（ICU 只做字形转换，这些词再换一下） */
const TW_WORDS = [
  ['賬號', '帳號'], ['賬戶', '帳戶'], ['賬', '帳'], ['設置', '設定'], ['登錄', '登入'], ['默認', '預設'], ['信息', '訊息'], ['視頻', '影片'],
  ['軟件', '軟體'], ['網絡', '網路'], ['鏈接', '連結'], ['菜單', '選單'], ['屏幕', '螢幕'], ['刷新', '重新整理'], ['保存', '儲存'],
  ['服務器', '伺服器'], ['數據', '資料'], ['激活', '啟用'], ['質量', '品質'], ['支持', '支援'], ['托管', '託管'], ['程序', '程式'],
  ['二維碼', 'QR 碼'], ['郵箱', '信箱'], ['頭像', '頭像'], ['短信', '簡訊'], ['在線', '線上'], ['離線', '離線'], ['用戶', '用戶'],
  ['里', '裡'], ['公裡', '公里'], ['裡程', '里程'], ['佈局', '版面'], ['回復', '回覆'], ['綫', '線'], ['麪', '麵'], ['着', '著'],
  ['“', '「'], ['”', '」'], ['‘', '『'], ['’', '』'],
];
const tw = (s) => TW_WORDS.reduce((x, [a, b]) => x.split(a).join(b), s);

function s2t(list) {
  const r = spawnSync('swift', [path.join(ROOT, 'scripts/i18n-s2t.swift')], { input: JSON.stringify(list), encoding: 'utf8', maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`简转繁失败（要在 macOS 上跑，需要 swift）：${r.stderr}`);
  return JSON.parse(r.stdout).map(tw);
}

const readJson = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {});
const writeJson = (f, o) => fs.writeFileSync(f, `${JSON.stringify(o, null, 1)}\n`);

/** 检查：返回问题列表（空 = 都齐了） */
export function check({ problems: withProblems = true } = {}) {
  const { keys, problems } = collect();
  const hant = readJson(path.join(LOC, 'zh-Hant.json'));
  const en = readJson(path.join(LOC, 'en.json'));
  const out = [];
  const noHant = keys.filter((k) => !(k in hant));
  const noEn = keys.filter((k) => !(k in en));
  if (noHant.length) out.push(`繁体表缺 ${noHant.length} 个键（在 macOS 上跑 node scripts/i18n.mjs 重新生成），例如：${noHant.slice(0, 3).join(' | ')}`);
  if (noEn.length) out.push(`英文表缺 ${noEn.length} 个键（跑 node scripts/i18n.mjs 生成 en.todo.json），例如：${noEn.slice(0, 3).join(' | ')}`);
  for (const [k, v] of Object.entries(en)) {
    // 只要求服务端模板的位置变量 {0}{1}… 两边一致；具名变量英文可以不用或多用（调用处一起传）
    const need = new Set(k.match(/\{\d+\}/g) || []);
    const have = new Set(v.match(/\{\d+\}/g) || []);
    if ([...need].some((x) => !have.has(x)) || [...have].some((x) => !need.has(x))) out.push(`英文表插值对不上：${k} → ${v}`);
  }
  if (withProblems) out.push(...problems);
  return { keys, out, noEn, hant, en };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const { out } = check();
    for (const l of out) console.log(l);
    process.exit(out.length ? 1 : 0);
  }
  const { keys, problems } = collect();
  // 繁体：整句转换 + 单字表（服务端临时拼出来的文字逐字转换）
  const conv = s2t(keys);
  const hant = Object.fromEntries(keys.map((k, i) => [k, conv[i]]));
  const charList = [...new Set(keys.join(''))].filter((c) => HAN.test(c)).sort();
  const charConv = s2t(charList);
  const chars = {};
  charList.forEach((c, i) => { if (charConv[i] !== c && [...charConv[i]].length === 1) chars[c] = charConv[i]; });
  writeJson(path.join(LOC, 'zh-Hant.json'), hant);
  writeJson(path.join(LOC, 'zh-Hant-chars.json'), chars);
  // 英文：缺的写进 en.todo.json，多余的列出来
  const enFile = path.join(LOC, 'en.json');
  const en = readJson(enFile);
  const todo = Object.fromEntries(keys.filter((k) => !(k in en)).map((k) => [k, '']));
  const todoFile = path.join(LOC, 'en.todo.json');
  if (Object.keys(todo).length) writeJson(todoFile, todo); else if (fs.existsSync(todoFile)) fs.unlinkSync(todoFile);
  const stale = Object.keys(en).filter((k) => !keys.includes(k));
  console.log(`键 ${keys.length} 个；繁体已生成（单字 ${Object.keys(chars).length} 个）；英文缺 ${Object.keys(todo).length} 个${Object.keys(todo).length ? '（见 locales/en.todo.json）' : ''}；英文表多余 ${stale.length} 个`);
  for (const p of problems) console.log(p);
}
