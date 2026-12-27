/**
 * @file VIP 等级（前后端共享）
 *
 * VIP0（普通玩家）~ VIP18，由两项累计数据决定，两项门槛同时达到才升级，只升不降：
 *   - 累计游戏流水 vipFlow（趣豆）：真人对局每局输赢的绝对值累加；21点、幸运7按下注额累加。
 *     人机对战不算；按服务费前的输赢算。从 VIP 上线那天开始累计。
 *   - 累计充值 vipPaid（0.001 USDT 单位，同 usdt 余额）：充值到账的 USDT 累加；兑换、返佣不算。
 * VIP1~10 流水和充值并重、平滑过渡；VIP11~15 阶梯加难；VIP16~18 难度明显加大。
 * 段位：1~3 青铜、4~6 白银、7~9 黄金、10~11 铂金、12~13 钻石、14~15 星钻、16 星耀、17 王者、18 传奇。
 * 星钻（VIP14）以上进大厅全服广播，入座时同桌提示（VIP_ANNOUNCE_MIN）。
 * 权益（VIP_PERKS，按段位）：升级礼包（每级 gift，送的趣豆不能换回 USDT）、打卡加成、小喇叭次数和价格、
 * 改昵称 / 头像间隔、对局服务费折扣、头像框、提现单笔上限、提现手续费（钻石起降低）。
 */
import { USDT_UNIT, checkinDay, HORN_COST } from './currency.js';

/** 段位：颜色给前端画标识用（主色、深色、浅底） */
export const VIP_GROUPS = {
  normal: { name: '普通', color: '#9a958c', dark: '#6b675f', light: '#f1efe8' },
  bronze: { name: '青铜', color: '#b0713c', dark: '#6e4220', light: '#f6e3d2' },
  silver: { name: '白银', color: '#a9b4bf', dark: '#5d6873', light: '#eef2f5' },
  gold: { name: '黄金', color: '#e0a91f', dark: '#8a5f05', light: '#fbefc8' },
  platinum: { name: '铂金', color: '#4fb3a6', dark: '#1d6a60', light: '#dcf3ef' },
  diamond: { name: '钻石', color: '#3d8fe0', dark: '#123f73', light: '#dcebfb' },
  stardiamond: { name: '星钻', color: '#8b5cf6', dark: '#43248f', light: '#ece4fd' },
  starglory: { name: '星耀', color: '#e0457b', dark: '#7a1838', light: '#fbe1ea' },
  king: { name: '王者', color: '#d93a2b', dark: '#6e140c', light: '#fde3df' },
  legend: { name: '传奇', color: '#1f1a14', dark: '#e0a91f', light: '#f6e7b8' },
};

const W = 10000; // 万
const Y = 100_000_000; // 亿

/**
 * 各级门槛：flow 累计流水（趣豆），paid 累计充值（USDT），gift 升到这一级送的趣豆（只送一次），
 * group 段位，sub 段位内第几级（Ⅰ/Ⅱ/Ⅲ，单级段位为 0）
 */
export const VIP_LEVELS = [
  { level: 0, flow: 0, paid: 0, gift: 0, group: 'normal', sub: 0 },
  // VIP1~10：流水和充值并重（流水 ≈ 充值折成趣豆），每级约 1.5~2 倍，平滑过渡
  { level: 1, flow: 1 * W, paid: 10, gift: 500, group: 'bronze', sub: 1 },
  { level: 2, flow: 2 * W, paid: 20, gift: 800, group: 'bronze', sub: 2 },
  { level: 3, flow: 4 * W, paid: 40, gift: 1200, group: 'bronze', sub: 3 },
  { level: 4, flow: 7 * W, paid: 70, gift: 2000, group: 'silver', sub: 1 },
  { level: 5, flow: 12 * W, paid: 120, gift: 3000, group: 'silver', sub: 2 },
  { level: 6, flow: 20 * W, paid: 200, gift: 5000, group: 'silver', sub: 3 },
  { level: 7, flow: 35 * W, paid: 350, gift: 8000, group: 'gold', sub: 1 },
  { level: 8, flow: 55 * W, paid: 550, gift: 12000, group: 'gold', sub: 2 },
  { level: 9, flow: 80 * W, paid: 800, gift: 18000, group: 'gold', sub: 3 },
  { level: 10, flow: 120 * W, paid: 1200, gift: 30000, group: 'platinum', sub: 1 },
  // VIP11~15：阶梯加难，每级约 2~3 倍
  { level: 11, flow: 300 * W, paid: 2500, gift: 60000, group: 'platinum', sub: 2 },
  { level: 12, flow: 800 * W, paid: 6000, gift: 120000, group: 'diamond', sub: 1 },
  { level: 13, flow: 2200 * W, paid: 1.5 * W, gift: 250000, group: 'diamond', sub: 2 },
  { level: 14, flow: 6500 * W, paid: 4 * W, gift: 500000, group: 'stardiamond', sub: 1 },
  { level: 15, flow: 2 * Y, paid: 11 * W, gift: 1000000, group: 'stardiamond', sub: 2 },
  // VIP16~18：难度明显加大，每级约 3~4 倍
  { level: 16, flow: 6.5 * Y, paid: 35 * W, gift: 2500000, group: 'starglory', sub: 0 },
  { level: 17, flow: 25 * Y, paid: 130 * W, gift: 6000000, group: 'king', sub: 0 },
  { level: 18, flow: 100 * Y, paid: 500 * W, gift: 20000000, group: 'legend', sub: 0 },
];

export const VIP_MAX = VIP_LEVELS.length - 1;

/**
 * 各段位的权益：
 *   checkin     每日打卡奖励加成（百分比）
 *   horns       每天能发几次小喇叭；hornCost 每次花多少趣豆
 *   profileDays 改昵称、头像的间隔（天）
 *   rakeOff     对局服务费折扣（百分比，铂金 10 = 9 折 … 传奇 60 = 4 折，见 shared/rake.js）
 *   frame       头像框（段位色）
 *   withdrawMax 提现单笔上限（USDT）
 *   withdrawFee 提现手续费默认值（百分比；后台可改，存 meta withdrawFees，实际按 withdrawFeeOf()）；
 *               推荐返佣总额也按充值人的这个费率算（见 poker-server/src/referral.js）
 */
export const VIP_PERKS = {
  normal: { checkin: 0, horns: 1, hornCost: HORN_COST, profileDays: 7, rakeOff: 0, frame: false, withdrawMax: 10000, withdrawFee: 5 },
  bronze: { checkin: 10, horns: 1, hornCost: HORN_COST, profileDays: 7, rakeOff: 0, frame: false, withdrawMax: 10000, withdrawFee: 5 },
  silver: { checkin: 20, horns: 2, hornCost: HORN_COST, profileDays: 7, rakeOff: 0, frame: false, withdrawMax: 10000, withdrawFee: 5 },
  gold: { checkin: 30, horns: 2, hornCost: HORN_COST, profileDays: 3, rakeOff: 0, frame: true, withdrawMax: 10000, withdrawFee: 5 },
  platinum: { checkin: 50, horns: 3, hornCost: HORN_COST, profileDays: 3, rakeOff: 10, frame: true, withdrawMax: 10000, withdrawFee: 5 },
  diamond: { checkin: 80, horns: 4, hornCost: HORN_COST / 2, profileDays: 3, rakeOff: 20, frame: true, withdrawMax: 10000, withdrawFee: 5 },
  stardiamond: { checkin: 100, horns: 5, hornCost: HORN_COST / 2, profileDays: 1, rakeOff: 30, frame: true, withdrawMax: 50000, withdrawFee: 4 },
  starglory: { checkin: 150, horns: 6, hornCost: 0, profileDays: 1, rakeOff: 40, frame: true, withdrawMax: 50000, withdrawFee: 3 },
  king: { checkin: 200, horns: 7, hornCost: 0, profileDays: 1, rakeOff: 50, frame: true, withdrawMax: 100000, withdrawFee: 2 },
  legend: { checkin: 300, horns: 8, hornCost: 0, profileDays: 1, rakeOff: 60, frame: true, withdrawMax: 100000, withdrawFee: 1 },
};

/** 某个等级的权益 */
export const vipPerks = (level) => VIP_PERKS[vipInfo(level).group];

/** 提现手续费默认值（各段位，百分比）：普通~钻石 5%，星钻 4%、星耀 3%、王者 2%、传奇 1% */
export const WITHDRAW_FEE_DEFAULT = Object.fromEntries(Object.entries(VIP_PERKS).map(([g, p]) => [g, p.withdrawFee]));
/** 后台能设的提现手续费上限（百分比） */
export const WITHDRAW_FEE_MAX = 50;

/** 实际生效的各段位提现手续费：saved 是 meta withdrawFees（后台改过的），没改过的段位用默认值 */
export function withdrawFeeTable(saved) {
  return Object.fromEntries(Object.keys(VIP_GROUPS).map((g) => [g, typeof saved?.[g] === 'number' ? saved[g] : WITHDRAW_FEE_DEFAULT[g]]));
}

/** 某个 VIP 等级的提现手续费（百分比） */
export const withdrawFeeOf = (level, saved) => withdrawFeeTable(saved)[vipInfo(level).group];

/**
 * 校验后台提交的各段位提现手续费：每段位 0 ~ WITHDRAW_FEE_MAX，最多一位小数，段位越高不能越贵
 * @returns {{fees:object}|{error:string}}
 */
export function normalizeWithdrawFees(input) {
  const fees = {};
  let prev = Infinity;
  for (const g of Object.keys(VIP_GROUPS)) {
    const n = Number(input?.[g]);
    const name = g === 'normal' ? '普通玩家' : VIP_GROUPS[g].name;
    if (input?.[g] === '' || input?.[g] == null || !Number.isFinite(n) || n < 0 || n > WITHDRAW_FEE_MAX || Math.abs(Math.round(n * 10) - n * 10) > 1e-9) {
      return { error: `${name}的提现手续费要是 0 ~ ${WITHDRAW_FEE_MAX} 的数，最多一位小数` };
    }
    if (n > prev) return { error: `${name}的提现手续费不能比低一级的段位高` };
    fees[g] = Math.round(n * 10) / 10;
    prev = fees[g];
  }
  return { fees };
}

/** 从 from 级升到 to 级一共送多少趣豆（跨级升时每一级的礼包都给） */
export function vipGiftBetween(from, to) {
  let n = 0;
  for (let l = (from | 0) + 1; l <= Math.min(VIP_MAX, to | 0); l++) n += VIP_LEVELS[l].gift;
  return n;
}

/** VIP 加成后的打卡奖励 */
export const vipCheckinReward = (base, level) => Math.floor((base * (100 + vipPerks(level).checkin)) / 100);

/** 小喇叭：今天的次数上限、已用、剩余、每次价格（user 里 hornDay / hornCount / vip） */
export function hornQuota(user, now = Date.now()) {
  const p = vipPerks(user?.vip || 0);
  const used = user?.hornDay === checkinDay(now) ? user.hornCount || 0 : 0;
  return { limit: p.horns, used, left: Math.max(0, p.horns - used), cost: p.hornCost };
}

/** 改昵称 / 头像的间隔（毫秒） */
export const profileCooldownMs = (level) => vipPerks(level).profileDays * 86400e3;

/** 星钻（VIP14）及以上：进大厅全服广播、入座同桌提示 */
export const VIP_ANNOUNCE_MIN = 14;

const ROMAN = ['', 'Ⅰ', 'Ⅱ', 'Ⅲ'];

/** 某级的信息（超出范围按 0 / 18） */
export const vipInfo = (level) => VIP_LEVELS[Math.max(0, Math.min(VIP_MAX, level | 0))];

/** 段位名 + 段位内级别，如“星钻 Ⅰ”“王者”；tr：前端传 t 翻译段位名 */
export function vipTitle(level, tr = (s) => s) {
  const v = vipInfo(level);
  const g = VIP_GROUPS[v.group];
  return v.level === 0 ? tr('普通玩家') : `${tr(g.name)}${v.sub ? ` ${ROMAN[v.sub]}` : ''}`;
}

/**
 * 按累计流水和累计充值算出够得上的等级（两项都达到才算）
 * @param {number} flow 累计流水（趣豆）
 * @param {number} paidUnits 累计充值（0.001 USDT 单位）
 */
export function vipOf(flow, paidUnits) {
  let lv = 0;
  for (const v of VIP_LEVELS) if ((flow || 0) >= v.flow && (paidUnits || 0) >= v.paid * USDT_UNIT) lv = v.level;
  return lv;
}

/**
 * 升到下一级的进度
 * @returns {null|{next:number, flow:{have,need}, paid:{have,need}}} 已满级为 null；paid 以 USDT 计
 */
export function vipProgress(level, flow, paidUnits) {
  if (level >= VIP_MAX) return null;
  const n = VIP_LEVELS[level + 1];
  return {
    next: n.level,
    flow: { have: flow || 0, need: n.flow },
    paid: { have: (paidUnits || 0) / USDT_UNIT, need: n.paid },
  };
}

/** 进大厅的全服广播文字 */
export function vipLobbyText(level, name) {
  if (level >= 18) return `传奇现身！VIP18 传奇玩家「${name}」驾临游戏大厅，全场瞩目`;
  if (level >= 17) return `王者降临！VIP17 王者「${name}」进入游戏大厅`;
  if (level >= 16) return `星耀闪耀！VIP16 星耀玩家「${name}」进入游戏大厅`;
  return `尊贵的星钻 VIP${level} 玩家「${name}」进入游戏大厅`;
}

/** 入座时同桌的提示文字 */
export function vipTableText(level, name) {
  if (level >= 18) return `传奇玩家「${name}」入座本桌，祝各位好运`;
  if (level >= 17) return `王者「${name}」入座本桌`;
  if (level >= 16) return `星耀玩家「${name}」入座本桌`;
  return `尊贵的星钻玩家「${name}」入座本桌`;
}
