/**
 * @file 21 点规则（澳门常见玩法，前后端共享）
 *
 * - 6 副牌；A 算 1 或 11，J/Q/K 算 10。
 * - 庄家无暗牌（欧式）：开局庄家只拿 1 张明牌，所有闲家操作完后才补第二张；
 *   若庄家补成黑杰克，闲家所有未成黑杰克的手牌都输（含加倍、分牌加注的部分）。
 * - 庄家 17 点（含软 17）停牌，16 点及以下必须要牌。
 * - 黑杰克（前两张 A + 10 点牌）赔 1.5 倍（3 赔 2）；普通赢 1 赔 1；平局退回本金。
 * - 可加倍（任意前两张，只再要一张）、可分牌（点数相同的两张，最多分成 4 手；分 A 后每手只发一张），
 *   分牌后的 21 点不算黑杰克。
 * - 庄家明牌是 A 时可买保险（下注额的一半），庄家黑杰克则保险 1 赔 2。
 */

export const BJ_MIN_BET = 10;
export const BJ_MAX_BET = 10000;
export const BJ_MAX_HANDS = 4;

/** 单张牌的点数（A 先按 1 算） */
export const bjCardValue = (c) => (c.rank === 14 ? 1 : Math.min(10, c.rank));

/**
 * 一手牌的点数。
 * @returns {{total:number, soft:boolean}} soft：是否有 A 按 11 计算（软牌）
 */
export function bjValue(cards) {
  let total = 0;
  let aces = 0;
  for (const c of cards) {
    total += bjCardValue(c);
    if (c.rank === 14) aces++;
  }
  // 有 A 且加 10 不爆，就把一张 A 当 11
  if (aces && total + 10 <= 21) return { total: total + 10, soft: true };
  return { total, soft: false };
}

/** 是否为黑杰克（前两张正好 21 点，且不是分牌后的手牌） */
export const isBlackjack = (cards, fromSplit = false) => !fromSplit && cards.length === 2 && bjValue(cards).total === 21;

/** 两张牌能否分牌（点数相同，10/J/Q/K 视为相同） */
export const canSplitCards = (cards) => cards.length === 2 && bjCardValue(cards[0]) === bjCardValue(cards[1]);

/** 庄家是否需要继续要牌（17 点含软 17 停牌） */
export const dealerShouldHit = (cards) => bjValue(cards).total < 17;

/**
 * 基本策略（多副牌、庄家软 17 停牌）：给出数学上最优的操作。
 * 用于机器人决策和前端“建议”按钮。
 *
 * @param {object[]} cards 当前手牌
 * @param {object} dealerUp 庄家明牌
 * @param {{canDouble:boolean, canSplit:boolean}} allowed 当前允许的操作
 * @returns {'hit'|'stand'|'double'|'split'}
 */
export function basicStrategy(cards, dealerUp, { canDouble, canSplit }) {
  const d = bjCardValue(dealerUp) === 1 ? 11 : bjCardValue(dealerUp); // 庄家明牌点数（A 记 11）
  const { total, soft } = bjValue(cards);
  const dbl = (fallback) => (canDouble ? 'double' : fallback);

  // 对子
  if (canSplit && canSplitCards(cards)) {
    const v = bjCardValue(cards[0]);
    if (v === 1 || v === 8) return 'split'; // A、8 永远分
    if (v === 9 && d !== 7 && d <= 9) return 'split';
    if (v === 7 && d <= 7) return 'split';
    if (v === 6 && d <= 6) return 'split';
    if (v === 4 && (d === 5 || d === 6)) return 'split';
    if ((v === 2 || v === 3) && d <= 7) return 'split';
    // 5、10 不分，按普通点数处理
  }
  // 软牌
  if (soft) {
    if (total >= 20) return 'stand';
    if (total === 19) return d === 6 ? dbl('stand') : 'stand';
    if (total === 18) {
      if (d <= 6) return dbl('stand');
      if (d <= 8) return 'stand';
      return 'hit';
    }
    if (total === 17) return d >= 3 && d <= 6 ? dbl('hit') : 'hit';
    if (total >= 15) return d >= 4 && d <= 6 ? dbl('hit') : 'hit';
    return d >= 5 && d <= 6 ? dbl('hit') : 'hit';
  }
  // 硬牌
  if (total >= 17) return 'stand';
  if (total >= 13) return d <= 6 ? 'stand' : 'hit';
  if (total === 12) return d >= 4 && d <= 6 ? 'stand' : 'hit';
  if (total === 11) return d <= 10 ? dbl('hit') : 'hit';
  if (total === 10) return d <= 9 ? dbl('hit') : 'hit';
  if (total === 9) return d >= 3 && d <= 6 ? dbl('hit') : 'hit';
  return 'hit';
}

/** 操作的中文名 */
export const BJ_ACTION_NAME = { hit: '要牌', stand: '停牌', double: '加倍', split: '分牌' };
