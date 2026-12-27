/**
 * @file 中国象棋规则（前后端共享）
 *
 * 9 × 10 棋盘，下标 i = y * 9 + x；y = 0 在上方（黑方底线），y = 9 在下方（红方底线）。
 * 红方先走（side 0），黑方后走（side 1）。棋子用两个字符表示：颜色 r / b + 兵种：
 *   K 帅/将  A 仕/士  B 相/象  N 马  R 车  C 炮  P 兵/卒
 *
 * 规则：马蹩腿、相（象）塞眼且不能过河、仕和帅不出九宫、兵过河后可以横走、炮隔一子吃；
 * 将帅不能照面；走完不能让自己的将帅被将军。
 * 结束：轮到的一方没有合法着法（被将死或困毙）判负；连续 120 步（60 回合）没有吃子判和；总步数到 600 判和。
 * 接口见 gomoku-rules.js 的说明。
 */

export const XQ_COLS = 9;
export const XQ_ROWS = 10;
export const XIANGQI_SIDES = ['红方', '黑方'];
const COLOR = ['r', 'b'];

/** 棋子中文名 [红, 黑] */
export const XQ_NAMES = {
  K: ['帅', '将'], A: ['仕', '士'], B: ['相', '象'], N: ['马', '马'], R: ['车', '车'], C: ['炮', '炮'], P: ['兵', '卒'],
};

const idx = (x, y) => y * 9 + x;
const inBoard = (x, y) => x >= 0 && x < 9 && y >= 0 && y < 10;
const sideOf = (p) => (p ? (p[0] === 'r' ? 0 : 1) : -1);
const inPalace = (x, y, side) => x >= 3 && x <= 5 && (side === 0 ? y >= 7 : y <= 2);
const ownHalf = (y, side) => (side === 0 ? y >= 5 : y <= 4);

export function newGame() {
  const board = Array(90).fill(null);
  const back = ['R', 'N', 'B', 'A', 'K', 'A', 'B', 'N', 'R'];
  back.forEach((t, x) => { board[idx(x, 0)] = `b${t}`; board[idx(x, 9)] = `r${t}`; });
  for (const x of [1, 7]) { board[idx(x, 2)] = 'bC'; board[idx(x, 7)] = 'rC'; }
  for (const x of [0, 2, 4, 6, 8]) { board[idx(x, 3)] = 'bP'; board[idx(x, 6)] = 'rP'; }
  return { board, turn: 0, moves: 0, sinceCapture: 0, last: null, check: false, over: null };
}

/** 某个格子上棋子的伪合法着法（不考虑送将），返回目标下标数组 */
export function pieceTargets(board, i) {
  const p = board[i];
  if (!p) return [];
  const side = sideOf(p);
  const t = p[1];
  const x = i % 9, y = Math.floor(i / 9);
  const out = [];
  const add = (nx, ny) => {
    if (!inBoard(nx, ny)) return;
    const q = board[idx(nx, ny)];
    if (!q || sideOf(q) !== side) out.push(idx(nx, ny));
  };
  switch (t) {
    case 'K':
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (inPalace(x + dx, y + dy, side)) add(x + dx, y + dy);
      break;
    case 'A':
      for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) if (inPalace(x + dx, y + dy, side)) add(x + dx, y + dy);
      break;
    case 'B':
      for (const [dx, dy] of [[2, 2], [2, -2], [-2, 2], [-2, -2]]) {
        const nx = x + dx, ny = y + dy;
        if (inBoard(nx, ny) && ownHalf(ny, side) && !board[idx(x + dx / 2, y + dy / 2)]) add(nx, ny);
      }
      break;
    case 'N':
      for (const [dx, dy, lx, ly] of [[1, 2, 0, 1], [-1, 2, 0, 1], [1, -2, 0, -1], [-1, -2, 0, -1], [2, 1, 1, 0], [2, -1, 1, 0], [-2, 1, -1, 0], [-2, -1, -1, 0]]) {
        if (inBoard(x + lx, y + ly) && !board[idx(x + lx, y + ly)]) add(x + dx, y + dy);
      }
      break;
    case 'R':
    case 'C':
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        let nx = x + dx, ny = y + dy;
        let screen = false;
        while (inBoard(nx, ny)) {
          const q = board[idx(nx, ny)];
          if (t === 'R') {
            if (!q) out.push(idx(nx, ny));
            else { if (sideOf(q) !== side) out.push(idx(nx, ny)); break; }
          } else if (!screen) {
            if (!q) out.push(idx(nx, ny));
            else screen = true;
          } else if (q) {
            if (sideOf(q) !== side) out.push(idx(nx, ny));
            break;
          }
          nx += dx; ny += dy;
        }
      }
      break;
    case 'P': {
      const fwd = side === 0 ? -1 : 1;
      add(x, y + fwd);
      if (!ownHalf(y, side)) { add(x + 1, y); add(x - 1, y); }
      break;
    }
    default:
  }
  return out;
}

/** side 方的将帅是否正被攻击（含将帅照面） */
export function inCheck(board, side) {
  const king = board.findIndex((p) => p === `${COLOR[side]}K`);
  if (king < 0) return true;
  const kx = king % 9;
  // 将帅照面
  const other = board.findIndex((p) => p === `${COLOR[1 - side]}K`);
  if (other >= 0 && other % 9 === kx) {
    const [a, b] = [Math.min(king, other), Math.max(king, other)];
    let blocked = false;
    for (let j = a + 9; j < b; j += 9) if (board[j]) { blocked = true; break; }
    if (!blocked) return true;
  }
  for (let i = 0; i < 90; i++) {
    const p = board[i];
    if (p && sideOf(p) !== side && pieceTargets(board, i).includes(king)) return true;
  }
  return false;
}

/** 当前方所有合法着法 [{from, to}]（from / to 为下标） */
export function legalMoves(state) {
  if (state.over) return [];
  const { board, turn } = state;
  const out = [];
  for (let i = 0; i < 90; i++) {
    if (sideOf(board[i]) !== turn) continue;
    for (const to of pieceTargets(board, i)) {
      const b = board.slice();
      b[to] = b[i];
      b[i] = null;
      if (!inCheck(b, turn)) out.push({ from: i, to });
    }
  }
  return out;
}

/**
 * 走一步。move = { from, to }（下标）。
 * @returns {{state:object, info:{captured:string|null, check:boolean}}|{error:string}}
 */
export function play(state, move) {
  if (state.over) return { error: '对局已结束' };
  const from = Number(move?.from), to = Number(move?.to);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= 90 || to < 0 || to >= 90) return { error: '着法不对' };
  if (sideOf(state.board[from]) !== state.turn) return { error: '请走自己的棋子' };
  if (!pieceTargets(state.board, from).includes(to)) return { error: '这步棋不符合走法' };
  const board = state.board.slice();
  const captured = board[to];
  board[to] = board[from];
  board[from] = null;
  if (inCheck(board, state.turn)) return { error: '不能送将（走完自己的将帅会被吃）' };
  const next = {
    ...state, board, turn: 1 - state.turn, moves: state.moves + 1,
    sinceCapture: captured ? 0 : state.sinceCapture + 1, last: { from, to },
  };
  next.check = inCheck(board, next.turn);
  if (!legalMoves(next).length) next.over = { winner: state.turn, reason: next.check ? '将死' : '困毙' };
  else if (next.sinceCapture >= 120) next.over = { winner: null, reason: '60 回合没有吃子，和棋' };
  else if (next.moves >= 600) next.over = { winner: null, reason: '步数太多，和棋' };
  return { state: next, info: { captured, check: next.check } };
}

export const viewFor = (state) => state;

/** 子力价值（机器人评估用） */
export const XQ_VALUE = { K: 10000, R: 900, C: 450, N: 400, B: 200, A: 200, P: 100 };

/**
 * 局面评估（站在 side 方的角度，越大越好）：子力 + 过河兵加分 + 车马炮位置的简单加分。
 */
export function xqEvaluate(board, side) {
  let score = 0;
  for (let i = 0; i < 90; i++) {
    const p = board[i];
    if (!p) continue;
    const s = sideOf(p);
    const t = p[1];
    const y = Math.floor(i / 9), x = i % 9;
    let v = XQ_VALUE[t];
    if (t === 'P' && !ownHalf(y, s)) v += 80 + (x >= 2 && x <= 6 ? 20 : 0);
    if (t === 'N' || t === 'C') v += x >= 2 && x <= 6 ? 10 : 0;
    if (t === 'R') v += !ownHalf(y, s) ? 20 : 0;
    score += s === side ? v : -v;
  }
  return score;
}
