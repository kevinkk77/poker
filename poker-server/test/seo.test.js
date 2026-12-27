/**
 * SEO：首页按语言输出标题、简介、hreflang、静态正文；robots.txt、sitemap.xml
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderIndex, robotsTxt, sitemapXml, indexable, seoLang } from '../src/seo.js';

const HTML = fs.readFileSync(new URL('../../poker-client/index.html', import.meta.url), 'utf8');
const ORIGIN = 'https://example.com';
const GAMES = ['holdem', 'doudizhu', 'mahjong'];

test('index.html 带 SEO 标记，默认是繁体', () => {
  assert.match(HTML, /<!--seo-->[\s\S]*<!--\/seo-->/);
  assert.match(HTML, /<!--seo-body-->[\s\S]*<!--\/seo-body-->/);
  assert.match(HTML, /<html lang="zh-Hant"/);
});

test('按 ?lang= 输出对应语言：html lang、标题、简介、canonical、hreflang、静态正文；标记只换一次', () => {
  const en = renderIndex(HTML, { lang: 'en', origin: ORIGIN, games: GAMES });
  assert.match(en, /<html lang="en"/);
  assert.match(en, /<title>Qu Game - /);
  assert.match(en, /<link rel="canonical" href="https:\/\/example.com\/\?lang=en" \/>/);
  assert.match(en, /hreflang="zh-Hant" href="https:\/\/example.com\/"/);
  assert.match(en, /hreflang="zh-CN" href="https:\/\/example.com\/\?lang=zh-Hans"/);
  assert.match(en, /hreflang="x-default"/);
  assert.match(en, /og:image" content="https:\/\/example.com\/og-image.jpg"/);
  assert.match(en, /Texas Hold&#39;em|Texas Hold'em/);
  assert.match(en, /href="\/login\?lang=en"/);
  assert.equal(en.match(/<title>/g).length, 1, '只有一个 title');
  assert.equal(en.match(/<!--seo-->/g).length, 1);
  assert.ok(en.includes('<script type="module"'), '其余部分不动');

  const hans = renderIndex(HTML, { lang: 'zh-Hans', origin: ORIGIN, games: GAMES });
  assert.match(hans, /<html lang="zh-CN"/);
  assert.match(hans, /<title>趣玩游戏大厅 - /);
  assert.match(hans, /德州扑克、斗地主、大众麻将/);

  // 不认识的语言 → 繁体
  const def = renderIndex(HTML, { lang: 'xx', origin: ORIGIN, games: GAMES });
  assert.match(def, /<html lang="zh-Hant"/);
  assert.match(def, /<link rel="canonical" href="https:\/\/example.com\/" \/>/);
  // 下架的游戏不出现
  assert.ok(!def.includes('軍棋、'), '静态正文只列上架的游戏');
});

test('JSON-LD 里的 < 被转义，不会提前结束 script', () => {
  const out = renderIndex(HTML, { lang: 'en', origin: 'https://a.test/</script><b>', games: GAMES });
  const ld = out.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1];
  assert.ok(!ld.includes('<'));
  assert.doesNotThrow(() => JSON.parse(ld));
});

test('只有首页能被收录；robots.txt 和 sitemap.xml', () => {
  assert.ok(indexable('/') && indexable('/login'));
  assert.ok(!indexable('/me') && !indexable('/game/holdem/1') && !indexable('/join/holdem/1/abc'));
  assert.equal(seoLang('en'), 'en');
  assert.equal(seoLang('fr'), null);
  const r = robotsTxt(ORIGIN);
  assert.match(r, /Disallow: \/api\//);
  assert.match(r, /Disallow: \/me/);
  assert.match(r, /Sitemap: https:\/\/example.com\/sitemap.xml/);
  const s = sitemapXml(ORIGIN);
  assert.equal(s.match(/<url>/g).length, 3);
  assert.match(s, /<loc>https:\/\/example.com\/\?lang=en<\/loc>/);
  assert.match(s, /xmlns:xhtml/);
});
