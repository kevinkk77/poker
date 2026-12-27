/**
 * @file 麻将规则（大众麻将 / 推倒胡，前后端共享）
 *
 * 牌：136 张，不含花牌。
 *   万（m）、筒（p）、条（s）各 1~9，每种 4 张；字牌（z）东南西北中发白（1~7），每种 4 张。
 * 牌对象：{ id, suit: 'm'|'p'|'s'|'z', rank }
 * 牌种编号 index（0~33）：万 0~8，筒 9~17，条 18~26，字 27~33。很多计算都用 34 格的计数数组。
 *
 * 胡牌：
 *   - 基本胡：4 组面子（顺子或刻子，含吃碰杠的副露）+ 1 对将；
 *   - 七对：门前清时 7 个对子（4 张相同算两对）。
 *
 * 番型（累加，至少 1 番）：
 *   平胡 1、门前清 1、七对 2、碰碰胡 2、混一色 2、清一色 4、字一色 8、杠上开花 1、海底捞月 1。
 * 结算单位 unit：点炮由放炮者一人付 番数×unit；自摸由其他三家每家付 番数×unit。
 * 杠：暗杠其他三家每家付 2×unit，明杠/加杠其他三家每家付 1×unit（随本局一起结算）。
 */

/** 花色顺序与中文名 */
export const MJ_SUITS = ['m', 'p', 's', 'z'];
const NUM_CN = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const HONOR_CN = ['', '东', '南', '西', '北', '中', '发', '白'];
const SUIT_CN = { m: '万', p: '筒', s: '条' };

/** 生成 136 张麻将牌（未洗） */
export function makeTiles() {
  const tiles = [];
  let id = 0;
  for (const suit of MJ_SUITS) {
    const max = suit === 'z' ? 7 : 9;
    for (let rank = 1; rank <= max; rank++) {
      for (let k = 0; k < 4; k++) tiles.push({ id: id++, suit, rank });
    }
  }
  return tiles;
}

/** 牌 → 牌种编号 0~33 */
export const tileIndex = (t) => MJ_SUITS.indexOf(t.suit) * 9 + t.rank - 1;

/** 牌种编号 → 花色与点数 */
export const indexToKind = (i) => ({ suit: MJ_SUITS[Math.floor(i / 9)], rank: (i % 9) + 1 });

/** 牌的中文名：一万、五筒、三条、东、中…… */
export function tileName(t) {
  if (t.suit === 'z') return HONOR_CN[t.rank];
  return NUM_CN[t.rank] + SUIT_CN[t.suit];
}

/** 手牌排序：万筒条字，点数从小到大 */
export function sortTiles(tiles) {
  return tiles.slice().sort((a, b) => tileIndex(a) - tileIndex(b) || a.id - b.id);
}

/** 牌数组 → 34 格计数 */
export function toCounts(tiles) {
  const c = new Array(34).fill(0);
  for (const t of tiles) c[tileIndex(t)]++;
  return c;
}

/** 编号 i 能否作为顺子的第一张（数牌且点数 ≤7） */
const chowStart = (i) => i < 27 && i % 9 <= 6;

/**
 * 计数数组能否完全拆成面子（顺子/刻子），会临时修改 c 并恢复。
 */
function allSets(c) {
  let i = 0;
  while (i < 34 && c[i] === 0) i++;
  if (i === 34) return true;
  if (c[i] >= 3) {
    c[i] -= 3;
    const ok = allSets(c);
    c[i] += 3;
    if (ok) return true;
  }
  if (chowStart(i) && c[i + 1] && c[i + 2]) {
    c[i]--; c[i + 1]--; c[i + 2]--;
    const ok = allSets(c);
    c[i]++; c[i + 1]++; c[i + 2]++;
    if (ok) return true;
  }
  return false;
}

/** 是否为七对（14 张，每种都是偶数张） */
function isSevenPairs(c) {
  return c.reduce((a, b) => a + b, 0) === 14 && c.every((n) => n % 2 === 0);
}

/**
 * 能否胡牌。
 * @param {number[]} c 手里暗牌的计数（不含副露），张数应为 14 - 3 × 副露数
 * @param {number} meldCount 副露（吃碰杠）组数
 */
export function canHuCounts(c, meldCount = 0) {
  const total = c.reduce((a, b) => a + b, 0);
  if (total !== 14 - 3 * meldCount) return false;
  if (meldCount === 0 && isSevenPairs(c)) return true;
  // 枚举将牌，剩下的必须全是面子
  for (let i = 0; i < 34; i++) {
    if (c[i] >= 2) {
      c[i] -= 2;
      const ok = allSets(c);
      c[i] += 2;
      if (ok) return true;
    }
  }
  return false;
}

/** 牌数组版本的胡牌判断 */
export function canHu(tiles, meldCount = 0) {
  return canHuCounts(toCounts(tiles), meldCount);
}

/**
 * 向听数：还差几张有效牌才能听牌。-1 表示已经胡了，0 表示听牌。
 * 取基本胡和七对两种算法中较小的值。机器人用它判断该打哪张、要不要吃碰。
 *
 * 基本胡公式：8 - 2×面子数 - 搭子数 - 是否有将，且 面子数 + 搭子数 ≤ 4。
 * （搭子：差一张成面子的两张牌，如 34、35、55）
 *
 * @param {number[]} c 暗牌计数
 * @param {number} meldCount 副露组数
 */
export function shanten(c, meldCount = 0) {
  let best = 8;
  const c2 = c.slice();
  const search = (i, m, t, p) => {
    while (i < 34 && c2[i] === 0) i++;
    const mm = m + meldCount;
    if (i >= 34) {
      const v = 8 - 2 * mm - Math.min(t, 4 - mm) - p;
      if (v < best) best = v;
      return;
    }
    if (c2[i] >= 3) { c2[i] -= 3; search(i, m + 1, t, p); c2[i] += 3; }
    if (chowStart(i) && c2[i + 1] && c2[i + 2]) {
      c2[i]--; c2[i + 1]--; c2[i + 2]--; search(i, m + 1, t, p); c2[i]++; c2[i + 1]++; c2[i + 2]++;
    }
    if (c2[i] >= 2) {
      c2[i] -= 2;
      if (!p) search(i, m, t, 1); // 作将
      if (mm + t < 4) search(i, m, t + 1, p); // 作对子搭子
      c2[i] += 2;
    }
    if (mm + t < 4 && i < 27) {
      if (i % 9 <= 7 && c2[i + 1]) { c2[i]--; c2[i + 1]--; search(i, m, t + 1, p); c2[i]++; c2[i + 1]++; } // 两面/边张
      if (i % 9 <= 6 && c2[i + 2]) { c2[i]--; c2[i + 2]--; search(i, m, t + 1, p); c2[i]++; c2[i + 2]++; } // 嵌张
    }
    c2[i]--; search(i, m, t, p); c2[i]++; // 这张作孤张
  };
  search(0, 0, 0, 0);
  if (meldCount === 0) {
    // 七对向听：6 - 对子数 + 缺少的牌种数
    let pairs = 0, kinds = 0;
    for (const n of c) { if (n >= 2) pairs++; if (n >= 1) kinds++; }
    best = Math.min(best, 6 - pairs + Math.max(0, 7 - kinds));
  }
  return best;
}

/**
 * 听哪些牌（加上这张就能胡）。
 * @param {number[]} c 暗牌计数（13 - 3×副露 张）
 * @returns {number[]} 牌种编号
 */
export function waitingTiles(c, meldCount = 0) {
  const res = [];
  for (let i = 0; i < 34; i++) {
    if (c[i] >= 4) continue;
    c[i]++;
    if (canHuCounts(c, meldCount)) res.push(i);
    c[i]--;
  }
  return res;
}

/**
 * 吃牌的所有组合：手里能和 tile 组成顺子的两张牌。
 * @param {object[]} hand 手牌
 * @param {object} tile 别人打出的牌
 * @returns {Array<object[]>} 每项是手里要拿出的两张牌
 */
export function chowOptions(hand, tile) {
  if (tile.suit === 'z') return [];
  const res = [];
  const find = (rank, exclude) => hand.find((t) => t.suit === tile.suit && t.rank === rank && t !== exclude);
  for (const [a, b] of [[-2, -1], [-1, 1], [1, 2]]) {
    const ra = tile.rank + a, rb = tile.rank + b;
    if (ra < 1 || rb > 9) continue;
    const ta = find(ra);
    const tb = ta && find(rb, ta);
    if (ta && tb) res.push([ta, tb]);
  }
  return res;
}

/** 番型名称 */
export const FAN_NAME = {
  pinghu: '平胡', menqing: '门前清', qidui: '七对', pengpeng: '碰碰胡', hunyise: '混一色',
  qingyise: '清一色', ziyise: '字一色', gangkai: '杠上开花', haidi: '海底捞月', zimo: '自摸',
};

/**
 * 计算胡牌的番型。
 *
 * @param {object[]} concealed 胡牌时手里的暗牌（含胡的那张），14 - 3×副露 张
 * @param {Array<{type:string, tiles:object[]}>} melds 副露（type: chow/pung/kong/ankong）
 * @param {{selfDraw?:boolean, afterKong?:boolean, lastTile?:boolean}} info
 * @returns {{fans: Array<{key:string,name:string,fan:number}>, total:number}}
 */
export function scoreHand(concealed, melds, info = {}) {
  const fans = [];
  const add = (key, fan) => fans.push({ key, name: FAN_NAME[key], fan });
  const c = toCounts(concealed);
  const all = [...concealed, ...melds.flatMap((m) => m.tiles)];
  const suits = new Set(all.filter((t) => t.suit !== 'z').map((t) => t.suit));
  const hasHonor = all.some((t) => t.suit === 'z');
  const openMelds = melds.filter((m) => m.type !== 'ankong');

  if (!suits.size) add('ziyise', 8);
  else if (suits.size === 1 && !hasHonor) add('qingyise', 4);
  else if (suits.size === 1 && hasHonor) add('hunyise', 2);

  // 七对：既能看成七对、又能拆成面子时（如 112233 456456 77），取番数更高的七对
  const sevenPairs = melds.length === 0 && isSevenPairs(c);
  if (sevenPairs) add('qidui', 2);
  // 碰碰胡：副露都是刻子/杠，暗牌恰好是若干刻子 + 一对
  const allPungMelds = melds.every((m) => m.type !== 'chow');
  const pairs = c.filter((n) => n === 2).length;
  const bad = c.some((n) => n === 1 || n === 4);
  if (!sevenPairs && allPungMelds && pairs === 1 && !bad) add('pengpeng', 2);

  if (openMelds.length === 0 && !sevenPairs) add('menqing', 1);
  if (info.afterKong && info.selfDraw) add('gangkai', 1);
  if (info.lastTile && info.selfDraw) add('haidi', 1);
  if (!fans.length) add('pinghu', 1);
  if (info.selfDraw) fans.push({ key: 'zimo', name: FAN_NAME.zimo, fan: 0 }); // 自摸体现在“三家都付”，不另加番
  const total = Math.max(1, fans.reduce((s, f) => s + f.fan, 0));
  return { fans, total };
}

// ======================================================================
// 财神（百搭）相关：杭州麻将用白板做财神
// ======================================================================

/** 白板的牌种编号（字牌第 7 张） */
export const WHITE_INDEX = 33;

/**
 * 计数数组 + w 张百搭能否全部拆成面子（刻子/顺子），百搭可以顶任何牌。
 * 会临时修改 c 并恢复。
 */
function setsWild(c, w) {
  let i = 0;
  while (i < 34 && c[i] === 0) i++;
  if (i === 34) return w % 3 === 0;
  const n = Math.min(c[i], 3);
  if (3 - n <= w) {
    c[i] -= n;
    const ok = setsWild(c, w - (3 - n));
    c[i] += n;
    if (ok) return true;
  }
  // 顺子：i 可以是顺子的第 1、2、3 张（i 是最小的真牌，比它小的位置只能用百搭补）
  if (i < 27) {
    for (let start = i - 2; start <= i; start++) {
      if (start < 0 || Math.floor(start / 9) !== Math.floor(i / 9) || !chowStart(start)) continue;
      const used = []; // 这个顺子用掉的真牌位置
      let need = 0;
      for (let k = start; k < start + 3; k++) {
        if (k === i || (k > i && c[k] > 0)) used.push(k);
        else need++;
      }
      if (need > w) continue;
      for (const k of used) c[k]--;
      const ok = setsWild(c, w - need);
      for (const k of used) c[k]++;
      if (ok) return true;
    }
  }
  return false;
}

/**
 * 非百搭的牌 + w 张百搭能否恰好全部组成面子（不含将）。
 * 杭州麻将判断能否“飘财”用：四组已经凑齐时，多出来的财神才能打出去飘。
 */
export function canAllSetsWild(c, w) {
  return setsWild(c.slice(), w);
}

/**
 * 百搭版胡牌判断：4 面子 + 1 将（百搭可顶任何牌）。
 * @param {number[]} c 非百搭暗牌计数
 * @param {number} w 百搭张数
 * @param {number} meldCount 副露组数
 */
export function canHuStandardWild(c, w, meldCount = 0) {
  const total = c.reduce((a, b) => a + b, 0) + w;
  if (total !== 14 - 3 * meldCount) return false;
  // 将：两张同样的牌 / 一张牌 + 百搭 / 两张百搭
  for (let i = 0; i < 34; i++) {
    if (c[i] >= 2) { c[i] -= 2; const ok = setsWild(c, w); c[i] += 2; if (ok) return true; }
    if (c[i] >= 1 && w >= 1) { c[i] -= 1; const ok = setsWild(c, w - 1); c[i] += 1; if (ok) return true; }
  }
  return w >= 2 && setsWild(c, w - 2);
}

/** 百搭版七对：每张单牌用一张百搭配成对 */
export function isSevenPairsWild(c, w) {
  const total = c.reduce((a, b) => a + b, 0) + w;
  if (total !== 14) return false;
  const singles = c.filter((n) => n % 2 === 1).length;
  return singles <= w && (w - singles) % 2 === 0;
}

/**
 * 是否“爆头”：去掉一张财神后，其余的牌（含刚摸的）正好凑齐所有面子，
 * 即这张财神是单吊的将，摸到任何牌都能胡。
 * @param {number[]} c 非财神暗牌计数（含刚摸到的牌）
 * @param {number} w 财神张数（含刚摸到的）
 * @param {number} meldCount 副露组数
 * @param {object} drawn 刚摸到的牌
 * @param {boolean} drawnIsWild 刚摸到的是否是财神
 */
export function isBaotou(c, w, meldCount, drawnIsWild, drawnIndex) {
  if (w < 1) return false;
  // 摸牌前手里就要有那张单吊的财神：如果摸到的是财神，手里原本至少还得有一张
  if (drawnIsWild && w < 2) return false;
  // 将 = 一张财神 + 刚摸的牌（摸到财神则将为两张财神）；其余必须全是面子
  if (drawnIsWild) return w >= 2 && setsWild(c, w - 2);
  if (!c[drawnIndex]) return false;
  c[drawnIndex]--;
  const ok = setsWild(c, w - 1);
  c[drawnIndex]++;
  return ok;
}

/**
 * 百搭版向听数的近似值（机器人用）：每张百搭大致能让向听数减 1。
 */
export function shantenWild(c, w, meldCount = 0) {
  return Math.max(-1, shanten(c, meldCount) - w);
}
