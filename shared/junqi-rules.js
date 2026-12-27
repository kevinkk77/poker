/**
 * @file 军棋（两人翻棋）规则（前后端共享）
 *
 * 棋盘：标准陆战棋盘，5 列 × 12 行，下标 i = 行 * 5 + 列。每方 6 行，中间隔着山界（只有第 1、3、5 列能过）。
 *   - 行营（10 个）：(2,1) (2,3) (3,2) (4,1) (4,3) 及下方对称位置。行营里的棋子不能被攻击，行营和斜角相连；
 *   - 铁路：第 1、5、6、10 行整行，第 0、4 列的第 1~10 行，以及中间一列跨过山界的那一段。
 *     在铁路上可以沿直线走任意格（中间不能有子）；工兵在铁路上可以拐弯；
 *   - 其余是公路，每次走一格（行营可以斜着进出）。
 *
 * 翻棋：双方各 25 个子（司令、军长、师长×2、旅长×2、团长×2、营长×2、连长×3、排长×3、工兵×3、地雷×3、炸弹×2、军旗），
 * 共 50 个子背面朝上随机放在行营以外的 50 个位置上。轮流行动：翻开一个子，或走自己颜色已翻开的子。
 * 第一个翻棋的人拿到所翻棋子的颜色，另一方拿另一种颜色。
 *
 * 吃子：大吃小，同级同归于尽；炸弹和任何子同归于尽；碰地雷的子阵亡（工兵可以排雷，炸弹和地雷同归于尽）；
 * 地雷、军旗不能走；只能攻击已翻开的敌方棋子，行营里的不能攻击。
 * 胜负：吃掉对方军旗获胜；轮到的一方没有任何可走的（不能翻也不能走）判负；
 * 连续 60 步没有翻棋也没有吃子判和。
 * 接口见 gomoku-rules.js 的说明。
 */

export const JQ_ROWS = 12;
export const JQ_COLS = 5;
export const JUNQI_COLORS = ['红', '蓝'];

/** 棋子：数字为军衔（10 司令 … 3 排长，2 工兵），B 炸弹，M 地雷，F 军旗 */
export const JQ_NAMES = { 10: '司令', 9: '军长', 8: '师长', 7: '旅长', 6: '团长', 5: '营长', 4: '连长', 3: '排长', 2: '工兵', B: '炸弹', M: '地雷', F: '军旗' };
const SET = [10, 9, 8, 8, 7, 7, 6, 6, 5, 5, 4, 4, 4, 3, 3, 3, 2, 2, 2, 'M', 'M', 'M', 'B', 'B', 'F'];

const at = (r, c) => r * 5 + c;
const rc = (i) => [Math.floor(i / 5), i % 5];
const CAMPS = new Set([[2, 1], [2, 3], [3, 2], [4, 1], [4, 3], [7, 1], [7, 3], [8, 2], [9, 1], [9, 3]].map(([r, c]) => at(r, c)));
export const isCamp = (i) => CAMPS.has(i);

/** 是否在铁路上 */
export function onRail(i) {
  const [r, c] = rc(i);
  if (r === 1 || r === 5 || r === 6 || r === 10) return true;
  return (c === 0 || c === 4) && r >= 1 && r <= 10;
}

/** 两个相邻点之间是否有铁路直接相连 */
function railEdge(a, b) {
  if (!onRail(a) || !onRail(b)) return false;
  const [ra, ca] = rc(a), [rb, cb] = rc(b);
  if (ra === rb && Math.abs(ca - cb) === 1) return [1, 5, 6, 10].includes(ra);
  if (ca === cb && Math.abs(ra - rb) === 1) {
    if (ca === 0 || ca === 4) return true;
    return ca === 2 && Math.min(ra, rb) === 5; // 中间一列只有跨山界的一段
  }
  return false;
}

/** 公路一步能到的相邻点 */
export function roadNeighbors(i) {
  const [r, c] = rc(i);
  const out = [];
  for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const nr = r + dr, nc = c + dc;
    if (nr < 0 || nr >= 12 || nc < 0 || nc >= 5) continue;
    if (dr && Math.min(r, nr) === 5 && (c === 1 || c === 3)) continue; // 山界
    out.push(at(nr, nc));
  }
  for (const [dr, dc] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const nr = r + dr, nc = c + dc;
    if (nr < 0 || nr >= 12 || nc < 0 || nc >= 5) continue;
    const j = at(nr, nc);
    if (isCamp(i) || isCamp(j)) out.push(j); // 行营斜角相连
  }
  return out;
}

/** 洗牌（Fisher–Yates） */
function shuffled(arr, rand) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function newGame(rand = Math.random) {
  const pieces = shuffled([...SET.map((k) => ({ c: 0, k })), ...SET.map((k) => ({ c: 1, k }))], rand);
  const board = Array(60).fill(null);
  let n = 0;
  for (let i = 0; i < 60; i++) if (!isCamp(i)) board[i] = { ...pieces[n++], up: false };
  return { board, turn: 0, colorOf: [null, null], moves: 0, quiet: 0, last: null, dead: [[], []], over: null };
}

const movable = (p) => p && p.up && p.k !== 'M' && p.k !== 'F';

/** 从 from 出发（棋子 p）能到达的目标点 */
function targets(board, from) {
  const p = board[from];
  if (!movable(p)) return [];
  const canEnter = (j) => {
    const q = board[j];
    if (!q) return true;
    return q.up && q.c !== p.c && !isCamp(j);
  };
  const out = new Set();
  for (const j of roadNeighbors(from)) if (canEnter(j)) out.add(j);
  if (onRail(from)) {
    if (p.k === 2) {
      // 工兵：沿铁路走任意路线（经过的点必须为空）
      const seen = new Set([from]);
      const queue = [from];
      while (queue.length) {
        const cur = queue.shift();
        for (const j of [cur - 1, cur + 1, cur - 5, cur + 5]) {
          if (j < 0 || j >= 60 || seen.has(j) || !railEdge(cur, j)) continue;
          seen.add(j);
          if (!board[j]) { out.add(j); queue.push(j); } else if (canEnter(j)) out.add(j);
        }
      }
    } else {
      for (const d of [-1, 1, -5, 5]) {
        let cur = from;
        for (;;) {
          const j = cur + d;
          if (j < 0 || j >= 60 || !railEdge(cur, j)) break;
          if (!board[j]) { out.add(j); cur = j; continue; }
          if (canEnter(j)) out.add(j);
          break;
        }
      }
    }
  }
  return [...out];
}

/** 当前方所有合法行动：翻棋 { type:'flip', at } 和走棋 { type:'move', from, to } */
export function legalMoves(state) {
  if (state.over) return [];
  const out = [];
  const { board, turn, colorOf } = state;
  for (let i = 0; i < 60; i++) if (board[i] && !board[i].up) out.push({ type: 'flip', at: i });
  if (colorOf[turn] != null) {
    for (let i = 0; i < 60; i++) {
      const p = board[i];
      if (p && p.up && p.c === colorOf[turn]) for (const to of targets(board, i)) out.push({ type: 'move', from: i, to });
    }
  }
  return out;
}

/** 攻击结果：'win' 进攻方吃掉对方、'lose' 进攻方阵亡、'both' 同归于尽 */
export function fight(a, d) {
  if (d.k === 'F') return 'win';
  if (a.k === 'B' || d.k === 'B') return 'both';
  if (d.k === 'M') return a.k === 2 ? 'win' : 'lose';
  if (a.k === d.k) return 'both';
  return a.k > d.k ? 'win' : 'lose';
}

/**
 * 行动一步。
 * @returns {{state:object, info:object}|{error:string}}
 */
export function play(state, move) {
  if (state.over) return { error: '对局已结束' };
  const side = state.turn;
  const board = state.board.slice();
  const colorOf = state.colorOf.slice();
  const dead = [state.dead[0].slice(), state.dead[1].slice()];
  let info;
  let quiet = state.quiet + 1;
  let flagTaken = false;
  if (move?.type === 'flip') {
    const i = Number(move.at);
    const p = board[i];
    if (!p || p.up) return { error: '只能翻背面朝上的棋子' };
    board[i] = { ...p, up: true };
    if (colorOf[side] == null) { colorOf[side] = p.c; colorOf[1 - side] = 1 - p.c; }
    quiet = 0;
    info = { type: 'flip', at: i, piece: board[i] };
  } else if (move?.type === 'move') {
    const from = Number(move.from), to = Number(move.to);
    const p = board[from];
    if (colorOf[side] == null) return { error: '先翻一个棋子确定颜色' };
    if (!p || !p.up || p.c !== colorOf[side]) return { error: '请走自己颜色的棋子' };
    if (!movable(p)) return { error: `${JQ_NAMES[p.k]}不能移动` };
    if (!targets(board, from).includes(to)) return { error: '走不到那里' };
    const d = board[to];
    info = { type: 'move', from, to, piece: p };
    board[from] = null;
    if (!d) board[to] = p;
    else {
      const r = fight(p, d);
      info.target = d;
      info.result = r;
      quiet = 0;
      if (r === 'win') { board[to] = p; dead[d.c].push(d.k); if (d.k === 'F') flagTaken = true; }
      else if (r === 'lose') { dead[p.c].push(p.k); }
      else { board[to] = null; dead[p.c].push(p.k); dead[d.c].push(d.k); }
    }
  } else return { error: '操作不对' };

  const next = { ...state, board, colorOf, dead, turn: 1 - side, moves: state.moves + 1, quiet, last: info };
  if (flagTaken) next.over = { winner: side, reason: '扛走军旗' };
  else if (!legalMoves(next).length) next.over = { winner: side, reason: '对方无棋可走' };
  else if (quiet >= 60) next.over = { winner: null, reason: '连续 60 步没有翻棋和吃子，和棋' };
  return { state: next, info };
}

/** 给某一方看的状态：背面朝上的棋子只告诉“有子” */
export function viewFor(state) {
  return { ...state, board: state.board.map((p) => (p && !p.up ? { up: false } : p)) };
}
