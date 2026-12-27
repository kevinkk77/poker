/**
 * @file 小喇叭的敏感词检查（只在服务端，词表不发给浏览器）
 *
 * 词表 = 内置词（下面的 BUILTIN） + 后台添加的词（meta.hornWords）。命中任何一个就拒发，不扣趣豆。
 *
 * 防绕过：比较前先把内容“归一化”：
 *   - 全角转半角、大写转小写（NFKC）："ＶＸ" → "vx"
 *   - 去掉空格、标点、符号、emoji："微 信"、"微-信"、"微😀信" → "微信"
 *   - 常见替身字：v信 / 薇信 / 徽信 → 微信
 * 纯字母的短词（vx、wx、tg……）要求前后不是字母，避免 "vxworks" 这类英文单词误伤。
 * 另外单独识别联系方式：手机号、qq 后面跟 5 位以上数字、连续 9 位以上数字，网址（http、www、.com 等）。
 * 趣豆数额（"赢了 100000"）最多 8 位，不会被当成联系方式。
 */

/**
 * 内置词表：引流 / 广告、私下交易、辱骂。
 * 只放误伤很小的词；容易误伤的（比如单个“滚”字）不放，需要的话在后台自己加。
 */
export const BUILTIN = [
  // 引流、联系方式
  '微信', '加微', 'vx', 'wx', 'weixin', 'wechat', 'qq群', '加群', '进群', '扣扣', '企鹅号', 'telegram', '电报群', '飞机号', 'tg',
  'whatsapp', 'line号', '私聊我', '加我好友', '联系方式',
  // 私下交易、代充、外部赌博
  '代充', '代练', '低价出', '收豆', '卖豆', '返水', '刷流水', '博彩', '菠菜', '赌场', '六合彩', '时时彩',
  // 辱骂（"妈的""你妈"会误伤"妈妈的"，不放）
  '傻逼', '傻b', '煞笔', '沙比', '操你', '草你', '肏', '日你', '尼玛', '草泥马', '他妈的', '狗日', '婊子', '贱人',
  '去死', '废物', '脑残', '弱智', 'fuck', 'shit', 'bitch',
];

/** 替身字 → 本字（归一化后再替换） */
const ALIASES = [
  [/[v薇徽]信/g, '微信'], // "威信""维信"是正常词，不替换
];

/** 归一化：NFKC、小写、只保留汉字 / 字母 / 数字，再替换替身字 */
export function normalize(text) {
  let s = String(text ?? '').normalize('NFKC').toLowerCase();
  s = s.replace(/[^\p{Script=Han}a-z0-9]/gu, '');
  for (const [re, to] of ALIASES) s = s.replace(re, to);
  return s;
}

/** 词归一化后的形式（后台加的词也一样处理） */
const normWord = (w) => normalize(w);

/** 纯字母短词要单独判断边界 */
const isLatin = (w) => /^[a-z0-9]+$/.test(w);

/**
 * 检查内容
 * @param {string} text 原文
 * @param {string[]} extra 后台加的词
 * @returns {string|null} 命中的词（原样，给用户看）；没命中返回 null
 */
export function findBadWord(text, extra = []) {
  const raw = String(text ?? '').normalize('NFKC');
  // 网址：看原文（归一化会去掉点）
  if (/https?:|www\.|\.(com|cn|net|org|top|xyz|vip|cc|me|io|app)\b/i.test(raw)) return '网址';
  const s = normalize(raw);
  // 联系方式：手机号、qq 号、长串数字
  if (/1[3-9]\d{9}/.test(s) || /(qq|扣扣|微信|vx|wx)\d{5,}/.test(s) || /\d{9,}/.test(s)) return '联系方式';
  // 字母词另外看“分词”版本：符号、空格变成一个空格（"fuck you" 保留词边界），
  // 再把一个个拆开写的字母拼回去（"v x" → "vx"）
  const words = raw.toLowerCase().replace(/[^\p{Script=Han}a-z0-9]+/gu, ' ');
  const joined = words.replace(/(?<![a-z0-9])([a-z0-9]) (?=[a-z0-9](?![a-z0-9]))/g, '$1');
  for (const w of [...BUILTIN, ...extra]) {
    const n = normWord(w);
    if (!n) continue;
    if (isLatin(n)) {
      // 纯字母词：前后不是字母才算（"加vx"、"v x" 算，"vxworks" 不算）
      const re = new RegExp(`(^|[^a-z])${n}($|[^a-z])`);
      if (re.test(words) || re.test(joined)) return w;
    } else if (s.includes(n)) {
      return w;
    }
  }
  return null;
}

/** 后台提交的词表整理：去空、去重、每个最多 20 字，最多 500 个 */
export function cleanWords(list) {
  const out = [];
  const seen = new Set();
  for (const w of Array.isArray(list) ? list : String(list ?? '').split(/[\n,，]/)) {
    const t = String(w).trim().slice(0, 20);
    const n = normWord(t);
    if (!t || !n || seen.has(n)) continue;
    seen.add(n);
    out.push(t);
    if (out.length >= 500) break;
  }
  return out;
}
