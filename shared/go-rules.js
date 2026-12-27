/**
 * @file 围棋规则（前后端共享）
 *
 * 19 路棋盘，黑先（side 0）白后（side 1），中国规则：
 *   - 落子后提掉没有气的对方棋子；不能自杀（落下后自己没气又提不了对方）；
 *   - 打劫：不能下出和自己上一手走完时一样的局面（相当于不能立即提回劫）；
 *   - 可以停一手（pass）；双方连续停一手，对局结束，数子：棋盘上自己的子 + 只被自己围住的空点，
 *     白方另加贴目 7.5（贴 3¾ 子），多的一方获胜；
 *   - 终局时棋盘上的子都算活棋，所以停一手前要先把对方的死子提干净；
 *   - 总步数到 722 也直接数子。
 * 接口见 gomoku-rules.js 的说明。
 */

export const GO_SIZE = 19;
export const GO_KOMI = 7.5;
export const GO_SIDES = ['黑方', '白方'];
const N = GO_SIZE;

export function newGame() {
  return { size: N, board: Array(N * N).fill(-1), turn: 0, moves: 0, passes: 0, captures: [0, 0], ko: null, last: null, over: null, score: null };
}

/** 相邻点下标 */
export function neighbors(i) {
  const x = i % N, y = Math.floor(i / N);
  const out = [];
  if (x > 0) out.push(i - 1);
  if (x < N - 1) out.push(i + 1);
  if (y > 0) out.push(i - N);
  if (y < N - 1) out.push(i + N);
  return out;
}

/** 包含 i 的一块棋和它的气 { stones, libs:Set } */
export function groupAt(board, i) {
  const color = board[i];
  const stones = [i];
  const seen = new Set([i]);
  const libs = new Set();
  for (let k = 0; k < stones.length; k++) {
    for (const j of neighbors(stones[k])) {
      if (board[j] === -1) libs.add(j);
      else if (board[j] === color && !seen.has(j)) { seen.add(j); stones.push(j); }
    }
  }
  return { stones, libs };
}

/**
 * 在 i 落 side 方的子，返回新棋盘和提子数；不合法返回 { error }（不检查打劫）。
 */
export function placeStone(board, i, side) {
  if (board[i] !== -1) return { error: '这里已经有棋子了' };
  const b = board.slice();
  b[i] = side;
  let captured = 0;
  for (const j of neighbors(i)) {
    if (b[j] === 1 - side) {
      const g = groupAt(b, j);
      if (g.libs.size === 0) { for (const s of g.stones) b[s] = -1; captured += g.stones.length; }
    }
  }
  if (groupAt(b, i).libs.size === 0) return { error: '不能下在没有气的地方（禁止自杀）' };
  return { board: b, captured };
}

/** 中国规则数子：{ black, white（含贴目）, winner, margin } */
export function scoreArea(board) {
  const area = [0, 0];
  const seen = new Set();
  for (let i = 0; i < N * N; i++) {
    if (board[i] !== -1) { area[board[i]]++; continue; }
    if (seen.has(i)) continue;
    // 一片空点：只碰到一种颜色就归那一方
    const region = [i];
    seen.add(i);
    const touch = new Set();
    for (let k = 0; k < region.length; k++) {
      for (const j of neighbors(region[k])) {
        if (board[j] === -1) { if (!seen.has(j)) { seen.add(j); region.push(j); } } else touch.add(board[j]);
      }
    }
    if (touch.size === 1) area[[...touch][0]] += region.length;
  }
  const black = area[0];
  const white = area[1] + GO_KOMI;
  return { black, white, winner: black > white ? 0 : 1, margin: Math.abs(black - white) };
}

const key = (board) => board.join(',');

/**
 * 落子或停一手。move = { x, y } 或 { pass: true }。
 * @returns {{state:object, info:{captured:number, pass?:boolean}}|{error:string}}
 */
export function play(state, move) {
  if (state.over) return { error: '对局已结束' };
  const side = state.turn;
  let next;
  if (move?.pass) {
    next = { ...state, turn: 1 - side, moves: state.moves + 1, passes: state.passes + 1, ko: null, last: { pass: true, side } };
    if (next.passes >= 2) finish(next, '双方停一手');
    return { state: next, info: { captured: 0, pass: true } };
  }
  const x = Number(move?.x), y = Number(move?.y);
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= N || y >= N) return { error: '位置不对' };
  const r = placeStone(state.board, y * N + x, side);
  if (r.error) return r;
  if (state.ko && key(r.board) === state.ko) return { error: '打劫：不能马上提回，先在别处走一手' };
  const captures = state.captures.slice();
  captures[side] += r.captured;
  next = {
    ...state, board: r.board, turn: 1 - side, moves: state.moves + 1, passes: 0, captures,
    ko: key(state.board), last: { x, y, side },
  };
  if (next.moves >= N * N * 2) finish(next, '步数到上限');
  return { state: next, info: { captured: r.captured } };
}

function finish(state, reason) {
  const s = scoreArea(state.board);
  state.score = s;
  state.over = { winner: s.winner, reason: `${reason}，数子：黑 ${s.black}，白 ${s.white}（含贴 ${GO_KOMI}）` };
}

/** 合法落点（不含停一手；机器人自己决定什么时候停） */
export function legalMoves(state) {
  if (state.over) return [];
  const out = [];
  for (let i = 0; i < N * N; i++) {
    if (state.board[i] !== -1) continue;
    const r = placeStone(state.board, i, state.turn);
    if (r.error || (state.ko && key(r.board) === state.ko)) continue;
    out.push({ x: i % N, y: Math.floor(i / N) });
  }
  return out;
}

export const viewFor = (state) => {
  const { ko, ...rest } = state; // 打劫用的局面串很长，不发给前端
  return { ...rest, koPoint: null };
};

/**
 * i 是不是 side 方的“眼”：四周都是自己的子（或边），并且斜角大多也是自己的子。机器人不往自己眼里填子。
 */
export function isEye(board, i, side) {
  if (board[i] !== -1) return false;
  for (const j of neighbors(i)) if (board[j] !== side) return false;
  const x = i % N, y = Math.floor(i / N);
  let bad = 0, total = 0;
  for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const nx = x + dx, ny = y + dy;
    if (nx < 0 || ny < 0 || nx >= N || ny >= N) continue;
    total++;
    if (board[ny * N + nx] === 1 - side) bad++;
  }
  return total < 4 ? bad === 0 : bad <= 1;
}
