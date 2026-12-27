/**
 * @file 通用扑克牌定义（前后端共享）
 *
 * 本模块只包含与具体游戏无关的“牌”本身：花色、点数、生成牌堆、洗牌、显示文字。
 * 德州扑克和掼蛋都基于这里的牌对象来实现各自的规则。
 *
 * 牌对象结构：
 *   { id: number, suit: 'S'|'H'|'C'|'D'|'J', rank: number }
 *   - id    ：在一局中唯一的编号（两副牌时也不会重复），前后端都用它来指代某张牌
 *   - suit  ：花色，S=黑桃 H=红桃 C=梅花 D=方块 J=王（大小王没有花色）
 *   - rank  ：点数，2..14（11=J，12=Q，13=K，14=A），16=小王，17=大王
 *             （15 故意空出来，掼蛋里用 15 表示“级牌”的牌力，见 guandan-rules.js）
 */

/** 四种花色，按“黑红梅方”的顺序 */
export const SUITS = ['S', 'H', 'C', 'D'];

/** 花色对应的显示符号；王没有花色符号 */
export const SUIT_SYMBOL = { S: '♠', H: '♥', C: '♣', D: '♦', J: '' };

/** 点数对应的显示文字 */
export const RANK_LABEL = {
  2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10',
  11: 'J', 12: 'Q', 13: 'K', 14: 'A', 16: '小王', 17: '大王',
};

/** 小王的点数 */
export const SMALL_JOKER = 16;
/** 大王的点数 */
export const BIG_JOKER = 17;

/**
 * 生成 n 副牌（未洗）。
 *
 * @param {number} [n=1]            副数：德州用 1 副，掼蛋用 2 副
 * @param {boolean} [withJokers=false] 是否包含大小王（德州不要，掼蛋要）
 * @returns {Array<{id:number,suit:string,rank:number}>} 牌数组，id 从 0 开始连续编号
 */
export function makeDecks(n = 1, withJokers = false) {
  const cards = [];
  let id = 0; // 全局递增编号，保证多副牌时 id 也唯一
  for (let d = 0; d < n; d++) {
    for (const suit of SUITS) {
      for (let rank = 2; rank <= 14; rank++) cards.push({ id: id++, suit, rank });
    }
    if (withJokers) {
      cards.push({ id: id++, suit: 'J', rank: SMALL_JOKER });
      cards.push({ id: id++, suit: 'J', rank: BIG_JOKER });
    }
  }
  return cards;
}

/**
 * Fisher–Yates 洗牌，返回新数组，不修改原数组。
 *
 * @template T
 * @param {T[]} arr 要洗的数组
 * @param {() => number} [rand=Math.random] 随机数函数（返回 [0,1)）。
 *        测试时传入固定种子的伪随机函数，可以让发牌结果可复现。
 * @returns {T[]} 洗好的新数组
 */
export function shuffle(arr, rand = Math.random) {
  const a = arr.slice();
  // 从后往前，每次在 [0, i] 中随机挑一个与第 i 个交换，保证每种排列概率相等
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * 牌的简短显示文字，用于系统消息，例如“♥A”“♠10”“大王”。
 *
 * @param {{suit:string,rank:number}} c 牌对象
 * @returns {string}
 */
export function cardLabel(c) {
  if (!c) return '';
  return c.suit === 'J' ? RANK_LABEL[c.rank] : SUIT_SYMBOL[c.suit] + RANK_LABEL[c.rank];
}
