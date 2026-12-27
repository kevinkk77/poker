/**
 * @file 真人对局服务费（抽水，前后端共享）
 *
 * 每局结束后，赢了趣豆的真人按这一局的净盈利收服务费：
 *   费率 = 场次基础费率（后台可配，默认 普通 4% / 中级 2% / 高级 1% / VIP 场免收）× VIP 折扣（铂金起，VIP_PERKS.rakeOff）
 *   服务费 = floor(净盈利 × 费率)，零头舍去
 * 输家、打平的不收；人机对战不结算，不收；和平台对赌的游戏（21点、幸运7）不收；
 * 本局开始前趣豆少于免服务费门槛（默认 5 万，后台可改）的赢家不收。
 * 服务端在 BaseTable.wallet.stat 里统一扣（德州从这手赢的筹码里扣，见 holdem.js）。
 */
import { vipPerks } from './vip.js';

/** 各场次默认基础费率（百分比） */
export const RAKE_DEFAULT = { normal: 4, mid: 2, high: 1, vip: 0 };
/** 后台能设的最高费率（百分比） */
export const RAKE_MAX = 20;
/**
 * 免服务费门槛（默认值，后台可改，存 meta rakeFreeBelow）：本局开始前趣豆（钱包 + 桌上筹码）少于这个数的赢家不收服务费；
 * 0 表示不免
 */
export const RAKE_FREE_BELOW = 50000;
/** 免服务费门槛的上限（后台能设的最大值） */
export const RAKE_FREE_MAX = 1e12;

/** 校验后台提交的免服务费门槛：0 ~ RAKE_FREE_MAX 的整数 */
export function normalizeRakeFree(v) {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < 0 || n > RAKE_FREE_MAX) return { error: '免服务费门槛要是 0 或正整数' };
  return { value: n };
}

/**
 * 校验、整理后台提交的费率：每个场次 0 ~ RAKE_MAX，最多 2 位小数
 * @returns {{rates:object}|{error:string}}
 */
export function normalizeRakeRates(input) {
  const rates = {};
  for (const k of Object.keys(RAKE_DEFAULT)) {
    const v = Number(input?.[k]);
    if (!Number.isFinite(v) || v < 0 || v > RAKE_MAX || Math.round(v * 100) !== v * 100) {
      return { error: `费率要在 0 ~ ${RAKE_MAX}% 之间，最多两位小数` };
    }
    rates[k] = v;
  }
  return { rates };
}

/** 某人的实际费率（百分比，保留两位小数）：场次基础费率 × VIP 折扣 */
export const rakePct = (base, vipLevel = 0) => Math.round(base * (100 - (vipPerks(vipLevel).rakeOff || 0))) / 100;

/** 按费率算服务费（趣豆，向下取整）；用整数运算避免 7.2% 这种小数的误差 */
export const rakeOf = (profit, pct) => (profit > 0 && pct > 0 ? Math.floor((profit * Math.round(pct * 100)) / 10000) : 0);
