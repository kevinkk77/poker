/**
 * @file 幸运7规则（前后端共享）
 *
 * 经典 3 转轴 × 3 行，5 条中奖线（中、上、下三条横线 + 两条对角线），每次转动 5 条线全押。
 * 每条线的押注 = 总押注 ÷ 5；中奖金额 = 线押注 × 赔率。
 *
 * 赔率（按线计算，从左往右）：
 *   7 7 7 ×300   💎💎💎 ×150   BAR×3 ×80   🔔×3 ×40   🍉×3 ×30
 *   🍊×3 ×25     🍋×3 ×16      🍒×3 ×12    🍒🍒 ×5    🍒 ×2（第一格是樱桃）
 *
 * 转轴固定为下面三条 22 格的转轴带（每格出现概率相同），
 * 由 exactRTP() 穷举全部 22³ = 10648 种停止位置算出：返还率 96.42%，中奖率约 41%。
 * 这意味着长期来看，每押 100 趣豆平均返还约 96.4 个（和真实赌场老虎机的水平相当）。
 */

/** 符号及其显示 */
export const SLOT_SYMBOLS = {
  seven: { label: '7', name: '七' },
  diamond: { label: '💎', name: '钻石' },
  bar: { label: 'BAR', name: 'BAR' },
  bell: { label: '🔔', name: '铃铛' },
  melon: { label: '🍉', name: '西瓜' },
  orange: { label: '🍊', name: '橙子' },
  lemon: { label: '🍋', name: '柠檬' },
  cherry: { label: '🍒', name: '樱桃' },
};

/** 三连赔率（线押注的倍数） */
export const SLOT_PAYS = { seven: 300, diamond: 150, bar: 80, bell: 40, melon: 30, orange: 25, lemon: 16, cherry: 12 };
/** 樱桃的部分组合：前两格樱桃 ×5，第一格樱桃 ×2 */
export const CHERRY_TWO = 5;
export const CHERRY_ONE = 2;

/** 三条转轴带（固定不变，返还率由它们决定） */
export const SLOT_REELS = [
  ['orange', 'lemon', 'cherry', 'bar', 'lemon', 'melon', 'lemon', 'diamond', 'cherry', 'cherry', 'bell', 'bar', 'lemon', 'lemon', 'melon', 'orange', 'bell', 'seven', 'orange', 'orange', 'melon', 'bell'],
  ['lemon', 'bar', 'bell', 'bell', 'orange', 'seven', 'orange', 'lemon', 'orange', 'cherry', 'lemon', 'melon', 'cherry', 'lemon', 'melon', 'cherry', 'diamond', 'orange', 'lemon', 'bar', 'melon', 'bell'],
  ['bar', 'bar', 'orange', 'bell', 'melon', 'cherry', 'lemon', 'orange', 'cherry', 'lemon', 'melon', 'diamond', 'melon', 'seven', 'cherry', 'orange', 'lemon', 'bell', 'lemon', 'lemon', 'orange', 'bell'],
];

/** 5 条中奖线：每条线在 3 个转轴上分别取第几行（0 上、1 中、2 下） */
export const SLOT_LINES = [
  [1, 1, 1], // 中线
  [0, 0, 0], // 上线
  [2, 2, 2], // 下线
  [0, 1, 2], // 左上 → 右下
  [2, 1, 0], // 左下 → 右上
];
export const SLOT_LINE_NAMES = ['中线', '上线', '下线', '斜线 ↘', '斜线 ↗'];

/** 可选的总押注（必须是 5 的倍数，每条线押注为整数） */
export const SLOT_BETS = [50, 100, 250, 500, 1000, 2500];

/**
 * 根据三个转轴的停止位置得到 3×3 的可见符号。
 * @param {number[]} stops 每个转轴中间一行对应的转轴带下标
 * @returns {string[][]} grid[行][列]
 */
export function slotGrid(stops) {
  const grid = [[], [], []];
  for (let r = 0; r < 3; r++) {
    const reel = SLOT_REELS[r];
    for (let row = 0; row < 3; row++) grid[row][r] = reel[(stops[r] + row - 1 + reel.length) % reel.length];
  }
  return grid;
}

/** 一条线（从左到右 3 个符号）的赔率倍数 */
export function linePay(a, b, c) {
  if (a === b && b === c) return SLOT_PAYS[a];
  if (a === 'cherry' && b === 'cherry') return CHERRY_TWO;
  if (a === 'cherry') return CHERRY_ONE;
  return 0;
}

/**
 * 计算一次转动的结果。
 * @param {string[][]} grid slotGrid 的结果
 * @param {number} bet 总押注
 * @returns {{wins: Array<{line:number, mult:number, amount:number, symbols:string[]}>, total:number}}
 */
export function slotEvaluate(grid, bet) {
  const lineBet = bet / SLOT_LINES.length;
  const wins = [];
  SLOT_LINES.forEach((rows, line) => {
    const symbols = rows.map((row, col) => grid[row][col]);
    const mult = linePay(...symbols);
    if (mult) wins.push({ line, mult, amount: mult * lineBet, symbols });
  });
  return { wins, total: wins.reduce((s, w) => s + w.amount, 0) };
}

/**
 * 穷举所有停止位置，精确计算返还率与中奖率。
 * @returns {{rtp:number, hitRate:number}}
 */
export function exactRTP() {
  const [a, b, c] = SLOT_REELS.map((r) => r.length);
  let paid = 0;
  let hits = 0;
  for (let x = 0; x < a; x++) {
    for (let y = 0; y < b; y++) {
      for (let z = 0; z < c; z++) {
        const { total } = slotEvaluate(slotGrid([x, y, z]), SLOT_LINES.length);
        paid += total;
        if (total) hits++;
      }
    }
  }
  const n = a * b * c;
  return { rtp: paid / (n * SLOT_LINES.length), hitRate: hits / n };
}
