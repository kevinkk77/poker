/**
 * @file 牛牛规则（看牌抢庄，前后端共享）
 *
 * 一副牌去掉大小王，每人 5 张。点数：A=1，2~9 按牌面，10、J、Q、K 都算 10。
 *
 * 牌型（从大到小）：
 *   五小牛：5 张都小于 5 点，且合计不超过 10 点            ×8
 *   炸弹牛：有 4 张点数（牌面）相同                         ×6
 *   五花牛：5 张都是 J、Q、K                                ×5
 *   牛牛：  有 3 张合计是 10 的倍数，另外 2 张合计也是 10 的倍数 ×4
 *   牛九：                                                   ×3
 *   牛七、牛八：                                             ×2
 *   牛一 ~ 牛六：                                            ×1
 *   无牛：  任意 3 张合计都不是 10 的倍数                     ×1
 *   （“牛几”：3 张凑成 10 的倍数后，剩下 2 张合计的个位数）
 *
 * 牌型相同时比最大的一张牌：先比牌面 K > Q > J > 10 > … > A，再比花色 ♠ > ♥ > ♣ > ♦；
 * 炸弹牛比四张的牌面。一副牌里没有完全相同的两张，所以不会平局。
 *
 * 一局：每人先看 4 张 → 抢庄（不抢 / 1~4 倍，最高的当庄，一样高随机）→ 闲家下注（1~5 倍）→
 * 发第 5 张、亮牌 → 每个闲家和庄家比：
 *   输赢 = 底分 × 庄家抢庄倍数 × 闲家下注倍数 × 赢家牌型倍数
 */

/** 牌型等级（越大越好） */
export const NN = { NONE: 0, NIU: 1, NIUNIU: 10, WUHUA: 11, BOMB: 12, WUXIAO: 13 };

/** 抢庄倍数选项（0 = 不抢）、下注倍数选项 */
export const NN_GRAB = [0, 1, 2, 3, 4];
export const NN_BET = [1, 2, 3, 4, 5];

/** 牌面点数 rank（2..14，14=A）→ 计算用点数 */
export const nnValue = (c) => (c.rank === 14 ? 1 : c.rank >= 10 ? 10 : c.rank);
/** 比大小用的牌面：K 最大，A 最小 */
const faceOrder = (c) => (c.rank === 14 ? 1 : c.rank);
/** 花色大小：♠ > ♥ > ♣ > ♦ */
const SUIT_ORDER = { S: 4, H: 3, C: 2, D: 1 };
/** 单张牌的大小（用于比最大牌） */
export const nnCardOrder = (c) => faceOrder(c) * 10 + SUIT_ORDER[c.suit];

/**
 * 判断一手 5 张牌的牌型。
 * @param {Array<{rank:number,suit:string}>} cards
 * @returns {{type:number, niu:number, mult:number, name:string, top:number, pick:number[]|null}}
 *   type：牌型等级（NN）；niu：牛几（0~10，10 = 牛牛；无牛为 0）；mult：牌型倍数；
 *   top：比大小用的最大牌；pick：凑成 10 的那 3 张在 cards 里的下标（无牛 / 特殊牌型时为 null）
 */
export function nnEvaluate(cards) {
  const vals = cards.map(nnValue);
  const sum = vals.reduce((a, b) => a + b, 0);
  const top = Math.max(...cards.map(nnCardOrder));
  // 五小牛
  if (vals.every((v) => v < 5) && sum <= 10) return { type: NN.WUXIAO, niu: 10, mult: 8, name: '五小牛', top, pick: null };
  // 炸弹牛：比四张的牌面
  const count = {};
  for (const c of cards) count[c.rank] = (count[c.rank] || 0) + 1;
  const quad = Object.keys(count).find((r) => count[r] === 4);
  if (quad) return { type: NN.BOMB, niu: 10, mult: 6, name: '炸弹牛', top: faceOrder({ rank: Number(quad) }) * 10, pick: null };
  // 五花牛
  if (cards.every((c) => c.rank >= 11 && c.rank <= 13)) return { type: NN.WUHUA, niu: 10, mult: 5, name: '五花牛', top, pick: null };
  // 找 3 张合计是 10 的倍数
  for (let i = 0; i < 5; i++) {
    for (let j = i + 1; j < 5; j++) {
      for (let k = j + 1; k < 5; k++) {
        if ((vals[i] + vals[j] + vals[k]) % 10) continue;
        const rest = (sum - vals[i] - vals[j] - vals[k]) % 10;
        const niu = rest === 0 ? 10 : rest;
        if (niu === 10) return { type: NN.NIUNIU, niu, mult: 4, name: '牛牛', top, pick: [i, j, k] };
        return { type: NN.NIU, niu, mult: niu === 9 ? 3 : niu >= 7 ? 2 : 1, name: `牛${'一二三四五六七八九'[niu - 1]}`, top, pick: [i, j, k] };
      }
    }
  }
  return { type: NN.NONE, niu: 0, mult: 1, name: '无牛', top, pick: null };
}

/**
 * 比较两手牌型：a 大返回正数，b 大返回负数。
 * @param {ReturnType<typeof nnEvaluate>} a
 * @param {ReturnType<typeof nnEvaluate>} b
 */
export function nnCompare(a, b) {
  if (a.type !== b.type) return a.type - b.type;
  if (a.type === NN.NIU && a.niu !== b.niu) return a.niu - b.niu;
  return a.top - b.top;
}

/**
 * 一个闲家和庄家比的应付数额（正 = 闲家赢，负 = 闲家输）。
 * @param {number} base 底分
 * @param {number} grab 庄家抢庄倍数（不抢当庄按 1 倍）
 * @param {number} bet 闲家下注倍数
 * @param {ReturnType<typeof nnEvaluate>} player
 * @param {ReturnType<typeof nnEvaluate>} banker
 */
export function nnAmount(base, grab, bet, player, banker) {
  const playerWin = nnCompare(player, banker) > 0;
  const mult = (playerWin ? player : banker).mult;
  const n = base * Math.max(1, grab) * bet * mult;
  return playerWin ? n : -n;
}

/**
 * 只看 4 张牌时的大概牌力（机器人抢庄用）：0~1，越大越好。
 * 枚举剩下可能的第 5 张（按 10 点牌占多数的分布），算平均的“牛几”。
 */
export function nnPotential(four) {
  let total = 0;
  let n = 0;
  for (let rank = 2; rank <= 14; rank++) {
    const ev = nnEvaluate([...four, { rank, suit: 'D' }]);
    const score = ev.type >= NN.NIUNIU ? 10 : ev.type === NN.NIU ? ev.niu : 0;
    total += score;
    n++;
  }
  return total / n / 10;
}
