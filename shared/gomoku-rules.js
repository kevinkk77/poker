/**
 * @file 五子棋规则（前后端共享）
 *
 * 15 路棋盘，黑先白后，无禁手：横、竖、斜任意方向连成 5 子或以上获胜；棋盘下满算和棋。
 *
 * 所有棋类规则模块（gomoku / xiangqi / junqi / go）接口一致，供 games/board-table.js 使用：
 *   newGame(rand)        → 初始状态（纯 JSON），state.turn 为该谁走（0 = 先手方，1 = 后手方）
 *   play(state, move)    → { state, info } 或 { error }；不修改传入的 state
 *   legalMoves(state)    → 当前方所有合法着法（机器人用）
 *   viewFor(state, side) → 给某一方看的状态（五子棋没有隐藏信息，原样返回）
 *   state.over           → 结束时为 { winner: 0|1|null, reason }，未结束为 null
 */

export const GOMOKU_SIZE = 15;
const N = GOMOKU_SIZE;
const DIRS = [[1, 0], [0, 1], [1, 1], [1, -1]];

/** 先后手名称 */
export const GOMOKU_SIDES = ['黑方', '白方'];

export function newGame() {
  return { size: N, board: Array(N * N).fill(-1), turn: 0, moves: 0, last: null, line: null, over: null };
}

/** 落子位置 (x, y) 处沿某方向连续同色的棋子（含自己） */
function lineThrough(board, x, y, dx, dy, side) {
  const cells = [[x, y]];
  for (const s of [1, -1]) {
    let cx = x + dx * s, cy = y + dy * s;
    while (cx >= 0 && cy >= 0 && cx < N && cy < N && board[cy * N + cx] === side) {
      cells.push([cx, cy]);
      cx += dx * s; cy += dy * s;
    }
  }
  return cells;
}

/**
 * 落子。move = { x, y }（0 起，x 为列、y 为行）。
 * @returns {{state:object, info:object}|{error:string}}
 */
export function play(state, move) {
  if (state.over) return { error: '对局已结束' };
  const x = Number(move?.x), y = Number(move?.y);
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= N || y >= N) return { error: '位置不对' };
  if (state.board[y * N + x] !== -1) return { error: '这里已经有棋子了' };
  const board = state.board.slice();
  const side = state.turn;
  board[y * N + x] = side;
  const next = { ...state, board, turn: 1 - side, moves: state.moves + 1, last: { x, y } };
  for (const [dx, dy] of DIRS) {
    const cells = lineThrough(board, x, y, dx, dy, side);
    if (cells.length >= 5) {
      next.line = cells;
      next.over = { winner: side, reason: '五子连珠' };
      break;
    }
  }
  if (!next.over && next.moves === N * N) next.over = { winner: null, reason: '棋盘下满' };
  return { state: next, info: { side, x, y } };
}

/** 所有空位 */
export function legalMoves(state) {
  if (state.over) return [];
  const out = [];
  for (let i = 0; i < N * N; i++) if (state.board[i] === -1) out.push({ x: i % N, y: Math.floor(i / N) });
  return out;
}

export const viewFor = (state) => state;

/**
 * 机器人用的局面评估：在 (x, y) 落 side 方的子能形成的棋形分数（越大越好）。
 * 按四个方向统计连子数和两端是否被堵，常见棋形分：成五 > 活四 > 冲四 / 活三 > 眠三 / 活二 …
 */
export function gomokuPointScore(board, x, y, side) {
  let total = 0;
  for (const [dx, dy] of DIRS) {
    let count = 1;
    let open = 0;
    for (const s of [1, -1]) {
      let cx = x + dx * s, cy = y + dy * s;
      while (cx >= 0 && cy >= 0 && cx < N && cy < N && board[cy * N + cx] === side) { count++; cx += dx * s; cy += dy * s; }
      if (cx >= 0 && cy >= 0 && cx < N && cy < N && board[cy * N + cx] === -1) open++;
    }
    if (count >= 5) total += 1e7;
    else if (count === 4) total += open === 2 ? 1e6 : open === 1 ? 1e5 : 0;
    else if (count === 3) total += open === 2 ? 5e4 : open === 1 ? 2e3 : 0;
    else if (count === 2) total += open === 2 ? 1e3 : open === 1 ? 100 : 0;
    else total += open === 2 ? 10 : open === 1 ? 2 : 0;
  }
  return total;
}
