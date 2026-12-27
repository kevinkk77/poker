/**
 * @file 场次（牌桌等级），前后端共享
 *
 * 每张桌子属于一个场次。场次决定：
 *   - 入场门槛 min：真人趣豆余额不到 min 不能入座（机器人不受限制）；
 *   - 输赢倍数 mult：底分、盲注、带入、下注限红、逃跑罚款等所有和趣豆有关的数额都乘以它
 *     （各游戏要乘的配置项见 lobby.js 的 STAKE_KEYS）；
 *   - VIP 等级门槛 minVip：VIP 场只对星钻（VIP14）及以上开放，余额门槛和输赢倍数同高级场；
 *   - 启动桌数 tables：每种游戏启动时这个场次建几张桌（普通 10、中级 6、高级 4、VIP 2），也是自动收桌的下限；
 *   - 大厅桌子和牌桌的底色（前端按 key 加 tier-xxx 样式）。
 * 机器人只在普通场：中级、高级、VIP 场只能真人对战（不能叫机器人坐满，也没有人机对战）。
 * 快速开始不分场次时按余额（和 VIP 等级）自动选（tierFor）：能进 VIP 场的进 VIP 场，够高级场门槛进高级场，够中级场进中级场，否则普通场。
 * open: false 的场次只占位，大厅显示“即将开放”，不建桌子。
 * 对局服务费按场次收（基础费率后台可配，见 rake.js）。
 */

export const TIERS = [
  { key: 'normal', name: '普通场', short: '普通', mult: 1, min: 0, tables: 10, open: true },
  { key: 'mid', name: '中级场', short: '中级', mult: 10, min: 100_000, tables: 6, open: true },
  { key: 'high', name: '高级场', short: '高级', mult: 100, min: 10_000_000, tables: 4, open: true },
  { key: 'vip', name: 'VIP 场', short: 'VIP', mult: 100, min: 10_000_000, minVip: 14, tables: 2, open: true },
];

/** 门槛文字：10 万、1000 万（不到 1 万直接写数字） */
export const tierMinText = (t) => (t.min >= 10000 ? `${t.min / 10000}万` : String(t.min));

/** 已开放的场次 */
export const OPEN_TIERS = TIERS.filter((t) => t.open);

/** 按 key 取场次（不认识的当普通场） */
export const tierOf = (key) => TIERS.find((t) => t.key === key && t.open) || TIERS[0];

/** VIP 等级够不够进这个场次 */
export const vipOk = (t, vip) => (vip || 0) >= (t.minVip || 0);

/** 余额和 VIP 等级都够得上的场次（已开放的，按 TIERS 顺序） */
export const tiersFor = (coins, vip) => OPEN_TIERS.filter((t) => (coins ?? 0) >= t.min && vipOk(t, vip));

/** 余额和 VIP 等级够得上的最高场次（已开放的；门槛相同时排在后面的算高，即 VIP 场高于高级场） */
export const tierFor = (coins, vip) => tiersFor(coins, vip).at(-1) || TIERS[0];

/**
 * 进不了这个场次的原因，能进返回 null。
 * VIP 不够的文字不带“趣豆不足”（充值也进不去，前端不弹充值）；余额不够的带。
 */
export function tierDenied(t, coins, vip) {
  if (!vipOk(t, vip)) return `${t.name}只对 VIP${t.minVip} 及以上玩家开放`;
  if ((coins ?? 0) < t.min) return `${t.name}要求趣豆余额 ${tierMinText(t)} 以上，你的趣豆不足`;
  return null;
}

/**
 * 每个已开放场次的启动桌数（普通 10、中级 6、高级 4、VIP 2）
 * @returns {Record<string, number>}
 */
export function tierTables() {
  return Object.fromEntries(OPEN_TIERS.map((t) => [t.key, Math.max(1, t.tables || 1)]));
}

/**
 * 按倍数放大配置里的金额：数字直接乘，数组和对象逐项乘（如幸运7押注档位）。
 * @param {object} cfg 原配置（不修改）
 * @param {string[]} keys 要放大的配置项
 * @param {number} mult
 * @returns {object} 只含放大后的这些项
 */
export function scaleStakes(cfg, keys, mult) {
  const scale = (v) => (typeof v === 'number' ? v * mult
    : Array.isArray(v) ? v.map(scale)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scale(x)])) : v);
  const out = {};
  for (const k of keys) if (cfg[k] !== undefined) out[k] = scale(cfg[k]);
  return out;
}
