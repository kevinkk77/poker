/**
 * 搜索引擎优化（SEO）：首页 HTML 的 <head>（标题、简介、canonical、多语言 hreflang、分享卡片、结构化数据）、
 * 给不执行 JS 的爬虫看的静态正文，以及 robots.txt、sitemap.xml。
 *
 * 前端是单页应用，所有页面都返回同一个 index.html。服务端在返回前把 index.html 里两段标记之间的内容换掉：
 *   <!--seo-->…<!--/seo-->            head 里的标题、description、hreflang、og:*、JSON-LD
 *   <!--seo-body-->…<!--/seo-body-->  #root 里的静态正文（React 挂载后整个替换掉）
 * 标记之间的默认内容是繁体（开发环境 Vite 直接用），服务端按 ?lang= 换成对应语言。
 *
 * 多语言网址：同一个页面用 ?lang=zh-Hant / zh-Hans / en 区分（前端 i18n.js 读这个参数并记住），
 * 不带参数是繁体（x-default）。能被收录的只有首页（/ 和 /login，未登录都是登录页），
 * 其他页面（个人中心、牌桌、邀请链接）要登录才有内容，响应头加 X-Robots-Tag: noindex。
 */

export const SEO_LANGS = ['zh-Hant', 'zh-Hans', 'en'];
export const SEO_DEFAULT = 'zh-Hant';

/** 游戏名（顺序同 lobby.js 的 GAMES） */
const GAME_NAMES = {
  holdem: ['德州撲克', '德州扑克', "Texas Hold'em"],
  guandan: ['摜蛋', '掼蛋', 'Guandan'],
  doukou: ['雙扣', '双扣', 'Shuangkou'],
  doudizhu: ['鬥地主', '斗地主', 'Dou Dizhu'],
  shengji: ['升級', '升级', 'Shengji'],
  niuniu: ['牛牛', '牛牛', 'Niu Niu'],
  zhajinhua: ['炸金花', '炸金花', 'Zha Jin Hua'],
  mahjong: ['大眾麻將', '大众麻将', 'Mahjong'],
  hzmahjong: ['杭州麻將', '杭州麻将', 'Hangzhou Mahjong'],
  scmahjong: ['四川麻將', '四川麻将', 'Sichuan Mahjong'],
  gomoku: ['五子棋', '五子棋', 'Gomoku'],
  xiangqi: ['象棋', '象棋', 'Chinese Chess'],
  junqi: ['軍棋', '军棋', 'Army Chess'],
  go: ['圍棋', '围棋', 'Go'],
  blackjack: ['21點', '21点', 'Blackjack'],
  slots: ['幸運7', '幸运7', 'Lucky 7'],
};

/** 各语言的文字 */
const TEXT = {
  'zh-Hant': {
    html: 'zh-Hant', og: 'zh_TW', sep: '、',
    name: '趣玩遊戲大廳',
    title: '趣玩遊戲大廳 - 線上德州撲克、摜蛋、鬥地主、麻將、象棋',
    desc: '打開瀏覽器就能玩的線上棋牌遊戲大廳：德州撲克、摜蛋、鬥地主、雙扣、升級、麻將、五子棋、象棋、圍棋、21點等 16 款遊戲。註冊就送 1000 趣豆，一個人也能和機器人開局，電腦、手機、平板免下載。',
    slogan: '打開瀏覽器就能玩，隨時隨地開一局',
    points: ['註冊就送 1000 趣豆，每天打卡還能再領', '一個人也能玩，叫機器人坐滿馬上開局', '電腦、手機、平板都能玩，無需下載'],
    gamesTitle: '遊戲',
    start: '登入 / 註冊',
  },
  'zh-Hans': {
    html: 'zh-CN', og: 'zh_CN', sep: '、',
    name: '趣玩游戏大厅',
    title: '趣玩游戏大厅 - 在线德州扑克、掼蛋、斗地主、麻将、象棋',
    desc: '打开浏览器就能玩的在线棋牌游戏大厅：德州扑克、掼蛋、斗地主、双扣、升级、麻将、五子棋、象棋、围棋、21点等 16 款游戏。注册就送 1000 趣豆，一个人也能和机器人开局，电脑、手机、平板免下载。',
    slogan: '打开浏览器就能玩，随时随地开一局',
    points: ['注册就送 1000 趣豆，每天打卡还能再领', '一个人也能玩，叫机器人坐满马上开局', '电脑、手机、平板都能玩，无需下载'],
    gamesTitle: '游戏',
    start: '登录 / 注册',
  },
  en: {
    html: 'en', og: 'en_US', sep: ', ',
    name: 'Qu Game',
    title: "Qu Game - Play Texas Hold'em, Dou Dizhu, Mahjong & Chinese Chess Online",
    desc: "Free browser game lobby with 16 card, mahjong and board games: Texas Hold'em, Guandan, Dou Dizhu, Shengji, Mahjong, Gomoku, Chinese Chess, Go, Blackjack and more. Get 1000 Beans on sign-up, play solo against bots, no download on computer, phone or tablet.",
    slogan: 'Play right in your browser, anytime, anywhere',
    points: ['Get 1000 Beans on sign-up, plus more from daily check-ins', 'Play solo too: fill the table with bots and start right away', 'Play on computer, phone or tablet, no download needed'],
    gamesTitle: 'Games',
    start: 'Sign in / Sign up',
  },
};

const IDX = { 'zh-Hant': 0, 'zh-Hans': 1, en: 2 };

/** ?lang= 的值 → 支持的语言，不认识的返回 null */
export function seoLang(v) {
  return SEO_LANGS.includes(v) ? v : null;
}

/** 只有首页（未登录时是登录页）可以被收录 */
export function indexable(pathname) {
  return pathname === '/' || pathname === '/login';
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 某语言的首页网址：繁体（默认）不带参数 */
export function langUrl(origin, l) {
  return l === SEO_DEFAULT ? `${origin}/` : `${origin}/?lang=${l}`;
}

/**
 * head 里 <!--seo--> 标记之间的内容
 * @param {string} l 语言
 * @param {string} origin 网站根地址，如 https://example.com（不带结尾的 /）
 * @param {string[]} games 上架的游戏 key
 */
export function seoHead(l, origin, games) {
  const x = TEXT[l];
  const url = langUrl(origin, l);
  const ld = {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: x.name,
    alternateName: l === 'en' ? '趣玩遊戲大廳' : 'Qu Game',
    url,
    description: x.desc,
    applicationCategory: 'GameApplication',
    operatingSystem: 'Web',
    inLanguage: x.html,
    image: `${origin}/og-image.jpg`,
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    keywords: games.map((k) => GAME_NAMES[k]?.[IDX[l]]).filter(Boolean).join(', '),
  };
  return [
    `<title>${esc(x.title)}</title>`,
    `<meta name="description" content="${esc(x.desc)}" />`,
    `<link rel="canonical" href="${esc(url)}" />`,
    ...SEO_LANGS.map((k) => `<link rel="alternate" hreflang="${TEXT[k].html}" href="${esc(langUrl(origin, k))}" />`),
    `<link rel="alternate" hreflang="x-default" href="${esc(`${origin}/`)}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${esc(x.name)}" />`,
    `<meta property="og:title" content="${esc(x.title)}" />`,
    `<meta property="og:description" content="${esc(x.desc)}" />`,
    `<meta property="og:url" content="${esc(url)}" />`,
    `<meta property="og:image" content="${esc(`${origin}/og-image.jpg`)}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:locale" content="${x.og}" />`,
    ...SEO_LANGS.filter((k) => k !== l).map((k) => `<meta property="og:locale:alternate" content="${TEXT[k].og}" />`),
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${esc(x.title)}" />`,
    `<meta name="twitter:description" content="${esc(x.desc)}" />`,
    `<meta name="twitter:image" content="${esc(`${origin}/og-image.jpg`)}" />`,
    `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`,
  ].join('\n    ');
}

/** #root 里 <!--seo-body--> 标记之间的静态正文（不执行 JS 的爬虫看到的内容，React 挂载后替换掉） */
export function seoBody(l, games) {
  const x = TEXT[l];
  const names = games.map((k) => GAME_NAMES[k]?.[IDX[l]]).filter(Boolean);
  const loginHref = l === SEO_DEFAULT ? '/login' : `/login?lang=${l}`;
  return `<main class="seo-static">
        <h1>${esc(x.name)}</h1>
        <p>${esc(x.slogan)}</p>
        <ul>${x.points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
        <h2>${esc(x.gamesTitle)}</h2>
        <p>${esc(names.join(x.sep))}</p>
        <p><a href="${loginHref}">${esc(x.start)}</a></p>
      </main>`;
}

/**
 * 把 index.html 换成某语言的版本
 * @param {string} html 构建出来的 index.html
 * @param {{lang:string, origin:string, games:string[]}} o
 */
export function renderIndex(html, { lang, origin, games }) {
  const l = seoLang(lang) || SEO_DEFAULT;
  return html
    .replace(/<html lang="[^"]*"/, `<html lang="${TEXT[l].html}"`)
    .replace(/<!--seo-->[\s\S]*?<!--\/seo-->/, `<!--seo-->\n    ${seoHead(l, origin, games)}\n    <!--/seo-->`)
    .replace(/<!--seo-body-->[\s\S]*?<!--\/seo-body-->/, `<!--seo-body-->${seoBody(l, games)}<!--/seo-body-->`);
}

/** robots.txt：只开放首页，接口、个人中心、牌桌、邀请链接都不收录 */
export function robotsTxt(origin) {
  return [
    'User-agent: *',
    'Allow: /$',
    'Allow: /login',
    'Allow: /og-image.jpg',
    'Allow: /assets/',
    'Disallow: /api/',
    'Disallow: /socket.io/',
    'Disallow: /me',
    'Disallow: /game/',
    'Disallow: /join',
    '',
    `Sitemap: ${origin}/sitemap.xml`,
    '',
  ].join('\n');
}

/** sitemap.xml：首页的三种语言，互相标注 hreflang */
export function sitemapXml(origin) {
  const alts = SEO_LANGS.map((k) => `    <xhtml:link rel="alternate" hreflang="${TEXT[k].html}" href="${esc(langUrl(origin, k))}"/>`)
    .concat(`    <xhtml:link rel="alternate" hreflang="x-default" href="${esc(`${origin}/`)}"/>`)
    .join('\n');
  const urls = SEO_LANGS.map((k) => `  <url>\n    <loc>${esc(langUrl(origin, k))}</loc>\n${alts}\n    <changefreq>weekly</changefreq>\n    <priority>1.0</priority>\n  </url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join('\n')}\n</urlset>\n`;
}
