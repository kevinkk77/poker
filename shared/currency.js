/**
 * @file 平台货币（前后端共享）
 *
 * 平台只有一种货币：趣豆。注册不送，可以每天打卡、做每日任务领取（见 daily.js）；
 * 也可以用 USDT 充值（ETH / BSC / TRON 链）：充值先进入 USDT 余额（用户字段 usdt），
 * 玩家在个人中心“我的财富”里双向兑换：1 USDT = BEANS_PER_USDT 趣豆，BEANS_PER_USDT 趣豆也能换回 1 USDT。
 * USDT 余额可以提现到链上地址，收 WITHDRAW_FEE_PCT% 手续费（提现 100 USDT 到账 90 USDT，VIP 钻石起更低）；趣豆要先换成 USDT 才能提现。
 *
 * 入座不收费（入座费已取消，改为真人对局赢家按盈利收服务费，见 rake.js）。
 */

/** 和真人打真钱局至少要有的趣豆；不够的只能坐空桌和机器人练习（和平台对赌的游戏不能入座） */
export const MIN_SIT_COINS = 10;

/** 1 USDT 兑换的趣豆数 */
export const BEANS_PER_USDT = 1000;

/**
 * USDT 金额（十进制字符串，比如 "12.5"）换算成趣豆，不足 1 趣豆的部分舍去。
 * 用字符串计算，避免浮点误差（BSC 上 USDT 有 18 位小数）。
 * @param {string} amount
 * @returns {number|null} 格式不对时返回 null
 */
export function usdtToBeans(amount) {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(amount ?? ''));
  if (!m) return null;
  const frac = (m[2] || '').padEnd(3, '0').slice(0, 3); // BEANS_PER_USDT = 1000，正好取 3 位小数
  return Number(m[1]) * BEANS_PER_USDT + Number(frac);
}

/**
 * USDT 余额的最小单位是 0.001 USDT：用户的 usdt 字段、充值记录的 beans 字段（历史列名）都存这个单位的整数。
 * 1 个单位正好兑换 BEANS_PER_USDT / USDT_UNIT = 1 趣豆。
 */
export const USDT_UNIT = 1000;

/**
 * USDT 金额字符串换算成 0.001 USDT 单位的整数，不足 0.001 的零头舍去（字符串计算，无浮点误差）。
 * @param {string} amount
 * @returns {number|null} 格式不对时返回 null
 */
export function usdtToUnits(amount) {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(amount ?? ''));
  if (!m || m[1].length > 12) return null;
  return Number(m[1]) * USDT_UNIT + Number((m[2] || '').padEnd(3, '0').slice(0, 3));
}

/** 最低充值（USDT）：单笔少于这个数的充值不入账（记录状态 below_min，不返佣） */
export const DEPOSIT_MIN_USDT = 1;

/** 提现手续费（百分比）：基础费率（普通玩家的默认值），VIP 星钻起更低；各段位后台可改，见 shared/vip.js withdrawFeeOf */
export const WITHDRAW_FEE_PCT = 5;

/** 单笔提现的最小、最大数额（USDT，按扣除的余额算） */
export const WITHDRAW_MIN_USDT = 50; // 太小的单平台留的手续费不够付链上转账费
export const WITHDRAW_MAX_USDT = 10000;

/**
 * 提现 units（0.001 USDT 单位）要扣的手续费和实际到账，手续费向上取整到 0.001。
 * @param {number} units
 * @param {number} [pct] 手续费率（百分比），默认基础费率；按 VIP 用 withdrawFeeOf(level, meta withdrawFees)
 * @returns {{fee:number, net:number}}
 */
export function withdrawFee(units, pct = WITHDRAW_FEE_PCT) {
  const fee = Math.ceil((units * pct) / 100);
  return { fee, net: units - fee };
}

/** 0.001 USDT 单位 → 十进制金额字符串（不带千分位，发给 gwallet 用），例如 90000 → "90" */
export function unitsToAmount(units) {
  const frac = String(units % USDT_UNIT).padStart(3, '0').replace(/0+$/, '');
  return frac ? `${Math.floor(units / USDT_UNIT)}.${frac}` : String(Math.floor(units / USDT_UNIT));
}

/** 若干 0.001 USDT 单位能兑换多少趣豆 */
export const unitsToBeans = (units) => Math.floor((units * BEANS_PER_USDT) / USDT_UNIT);

/** 若干趣豆能兑换多少 0.001 USDT 单位（零头舍去；现在 1 趣豆正好 1 个单位） */
export const beansToUnits = (beans) => Math.floor((beans * USDT_UNIT) / BEANS_PER_USDT);

/**
 * USDT 余额显示：units 为 0.001 USDT 单位的整数，去掉小数末尾的 0，例如 12500 → "12.5"。
 * @param {number} units
 */
export function formatUsdt(units) {
  const n = Math.max(0, Math.floor(units || 0));
  const int = Math.floor(n / USDT_UNIT).toLocaleString();
  const frac = String(n % USDT_UNIT).padStart(3, '0').replace(/0+$/, '');
  return frac ? `${int}.${frac}` : int;
}

/** 货币信息 */
export const CURRENCY = { name: '趣豆', icon: '🫘' };

/**
 * 金额的数字部分（整数，带千分位）。
 * @param {number} n
 */
export function formatAmount(n) {
  return Math.round(n ?? 0).toLocaleString();
}

/** 带单位的金额，例如“1,200 趣豆” */
export function money(n) {
  return `${formatAmount(n)} ${CURRENCY.name}`;
}

/** 打卡按北京时间（UTC+8）的日期算“一天”，和今日赢豆榜一致；返回 YYYY-MM-DD */
export const checkinDay = (ms = Date.now()) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
/** 昵称、头像各自多久能改一次（7 天） */
export const PROFILE_COOLDOWN_MS = 7 * 86400e3; // 普通玩家；VIP 见 shared/vip.js 的 profileCooldownMs

/** 小喇叭：每次花费的趣豆、普通玩家每天（北京时间）最多几次（VIP 更多、更便宜，见 shared/vip.js 的 hornQuota）、每条最多几个字 */
export const HORN_COST = 200;
export const HORN_DAILY = 1;
export const HORN_MAX_LEN = 50;



/** 系统公告最多同时几条、每条最多几个字 */
export const ANNOUNCE_MAX = 10;
export const ANNOUNCE_MAX_LEN = 300;

/**
 * 返佣是谁带来的：一级是“直属伙伴 X”，二级是“二级伙伴 C（直属伙伴 B 邀请）”（viaName / viaId 是邀请 C 的那个直属伙伴；
 * 加这两个字段之前的老记录没有，就只写“二级伙伴 C”）。withId：名字后面带上（ID n），后台用
 */
export function refFromText(e, withId = false) {
  // 名字后面带了（ID n）就不再空格
  const name = (nm, n) => (withId && n != null ? `${nm ?? ''}（ID ${n}）` : `${nm ?? ''} `);
  const who = name(e.fromName, e.fromId);
  if (e.level === 1) return `直属伙伴 ${who}`;
  if (e.viaName != null || e.viaId != null) {
    const via = withId && e.viaId != null ? `${e.viaName ?? ''}（ID ${e.viaId}）` : `${e.viaName ?? ''} `;
    const id = withId && e.fromId != null ? `ID ${e.fromId}，` : '';
    return `二级伙伴 ${e.fromName ?? ''}（${id}直属伙伴 ${via}邀请）`;
  }
  return `二级伙伴 ${who}`;
}

/**
 * 昵称脱敏（“我的团队”里的二级伙伴、二级返佣的说明用）：保留首尾各一个字，中间换成 *。
 * 例：张三丰 → 张*丰，ab → a*，x → *
 */
export function maskName(name) {
  const cs = Array.from(String(name ?? ''));
  if (cs.length <= 1) return '*';
  if (cs.length === 2) return `${cs[0]}*`;
  return `${cs[0]}${'*'.repeat(Math.min(cs.length - 2, 3))}${cs[cs.length - 1]}`;
}
