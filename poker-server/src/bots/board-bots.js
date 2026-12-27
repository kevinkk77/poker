/**
 * @file 棋类机器人：五子棋、象棋、军棋（翻棋）、围棋
 *
 * 只使用 BoardTable.stateFor(机器人) 里的 board（规则模块的 viewFor 结果，军棋看不到背面朝上的棋子）。
 *   - 五子棋：给每个空点打分（自己连起来的价值 + 堵对方的价值），选最高的；
 *   - 象棋：3 层 alpha-beta 搜索（子力 + 位置评估），吃将直接算赢；
 *   - 军棋：能稳吃就吃（吃大的优先），不去送死，被大子盯上就跑，其余时候多翻棋；
 *   - 围棋（入门水平）：提子、救被打吃的棋、打吃对方，不自填眼、不往自己的地里下、不送吃；
 *     没有像样的地方可下，或者对方刚停一手而自己领先时，停一手。
 */
import * as gomoku from '../../../shared/gomoku-rules.js';
import * as xq from '../../../shared/xiangqi-rules.js';
import * as jq from '../../../shared/junqi-rules.js';
import * as go from '../../../shared/go-rules.js';

/**
 * @param {string} game gomoku | xiangqi | junqi | go
 * @param {object} state BoardTable.stateFor 的结果
 * @param {() => number} rand
 * @returns {object|null} 着法（交给规则模块 play 的 move）
 */
export function decideBoard(game, state, rand = Math.random) {
  const b = state.board;
  if (!b || b.over) return null;
  switch (game) {
    case 'gomoku': return decideGomoku(b, rand);
    case 'xiangqi': return decideXiangqi(b, rand);
    case 'junqi': return decideJunqi(b, rand);
    case 'go': return decideGo(b, rand);
    default: return null;
  }
}

// ======================================================================
// 五子棋
// ======================================================================

function decideGomoku(s, rand) {
  const N = s.size;
  const me = s.turn;
  if (!s.board.some((v) => v !== -1)) return { x: (N - 1) / 2, y: (N - 1) / 2 };
  let best = null;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (s.board[y * N + x] !== -1) continue;
      // 只看已有棋子周围两格以内的点
      let near = false;
      for (let dy = -2; dy <= 2 && !near; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < N && ny < N && s.board[ny * N + nx] !== -1) { near = true; break; }
        }
      }
      if (!near) continue;
      const v = gomoku.gomokuPointScore(s.board, x, y, me) * 1.1 + gomoku.gomokuPointScore(s.board, x, y, 1 - me) + rand();
      if (!best || v > best.v) best = { x, y, v };
    }
  }
  return best && { x: best.x, y: best.y };
}

// ======================================================================
// 象棋
// ======================================================================

const MATE = 100000;

/** 某方所有伪合法着法（不检查送将），吃子的排前面 */
function xqMoves(board, side) {
  const caps = [], quiet = [];
  for (let i = 0; i < 90; i++) {
    const p = board[i];
    if (!p || (p[0] === 'r' ? 0 : 1) !== side) continue;
    for (const to of xq.pieceTargets(board, i)) {
      const q = board[to];
      if (q) caps.push({ from: i, to, v: xq.XQ_VALUE[q[1]] * 10 - xq.XQ_VALUE[p[1]] });
      else quiet.push({ from: i, to, v: 0 });
    }
  }
  caps.sort((a, b) => b.v - a.v);
  return caps.concat(quiet);
}

/** negamax + alpha-beta；吃掉对方的将帅直接算赢 */
function negamax(board, side, depth, alpha, beta) {
  if (depth === 0) return xq.xqEvaluate(board, side);
  const moves = xqMoves(board, side);
  if (!moves.length) return -MATE;
  for (const m of moves) {
    const q = board[m.to];
    if (q && q[1] === 'K') return MATE + depth; // 能吃将
    board[m.to] = board[m.from];
    board[m.from] = null;
    const v = -negamax(board, 1 - side, depth - 1, -beta, -alpha);
    board[m.from] = board[m.to];
    board[m.to] = q;
    if (v > alpha) alpha = v;
    if (alpha >= beta) break;
  }
  return alpha;
}

function decideXiangqi(s, rand) {
  const side = s.turn;
  const moves = xq.legalMoves(s);
  if (!moves.length) return null;
  const board = s.board.slice();
  const scored = [];
  for (const m of moves) {
    const q = board[m.to];
    board[m.to] = board[m.from];
    board[m.from] = null;
    const v = -negamax(board, 1 - side, 2, -Infinity, Infinity);
    board[m.from] = board[m.to];
    board[m.to] = q;
    scored.push({ m, v });
  }
  const top = Math.max(...scored.map((x) => x.v));
  const good = scored.filter((x) => x.v >= top - 15); // 差不多好的着法里随机挑，避免每盘一样
  return good[Math.floor(rand() * good.length)].m;
}

// ======================================================================
// 军棋（翻棋）
// ======================================================================

const jqValue = (k) => (k === 'F' ? 100 : k === 'B' ? 7 : k === 'M' ? 3 : k);

function decideJunqi(s, rand) {
  const moves = jq.legalMoves(s);
  if (!moves.length) return null;
  const me = s.colorOf[s.turn];
  const b = s.board;
  /** j 周围有没有能吃掉 p 的对方明子（只看一步之内，铁路上的冲锋不算） */
  const threatened = (j, p, from) => jq.roadNeighbors(j).some((n) => {
    if (n === from) return false;
    const q = b[n];
    return q && q.up && q.c !== me && q.k !== 'M' && q.k !== 'F' && !jq.isCamp(j) && jq.fight(q, p) !== 'lose';
  });
  let best = null;
  for (const m of moves) {
    let v;
    if (m.type === 'flip') {
      v = 1 + rand() * 2;
    } else {
      const p = b[m.from];
      const d = b[m.to];
      if (d) {
        const r = jq.fight(p, d);
        v = r === 'win' ? 10 + jqValue(d.k) * 2 : r === 'both' ? jqValue(d.k) - jqValue(p.k) + 3 : -20;
      } else {
        v = rand();
        if (threatened(m.from, p, -1)) v += 5 + jqValue(p.k) / 2; // 被盯上了就跑
        if (jq.isCamp(m.to)) v += 1;
      }
      if (b[m.to] === null || jq.fight(p, b[m.to]) === 'win') {
        if (threatened(m.to, p, m.from)) v -= 4 + jqValue(p.k);
      }
    }
    if (!best || v > best.v) best = { m, v };
  }
  return best.m;
}

// ======================================================================
// 围棋（入门）
// ======================================================================

/** 每个空点所在的空白区域：{ owner: 只碰到一种颜色时为该颜色，否则 -1, size } */
function regions(board) {
  const N = go.GO_SIZE;
  const info = new Array(N * N).fill(null);
  for (let i = 0; i < N * N; i++) {
    if (board[i] !== -1 || info[i]) continue;
    const region = [i];
    const seen = new Set([i]);
    const touch = new Set();
    for (let k = 0; k < region.length; k++) {
      for (const j of go.neighbors(region[k])) {
        if (board[j] === -1) { if (!seen.has(j)) { seen.add(j); region.push(j); } } else touch.add(board[j]);
      }
    }
    const r = { owner: touch.size === 1 ? [...touch][0] : -1, size: region.length };
    for (const j of region) info[j] = r;
  }
  return info;
}

function decideGo(s, rand) {
  const N = go.GO_SIZE;
  const me = s.turn;
  const board = s.board;
  const stones = board.filter((v) => v !== -1).length;
  // 对方刚停一手，而且现在数子自己领先：跟着停，结束对局
  if (s.last?.pass && go.scoreArea(board).winner === me && stones > 20) return { pass: true };
  const reg = regions(board);
  let best = null;
  for (let i = 0; i < N * N; i++) {
    if (board[i] !== -1) continue;
    if (go.isEye(board, i, me)) continue;
    const r = reg[i];
    // 已经是自己的地（不大的空白、只挨着自己的子）不往里填；对方的小块地也不去送
    if (r.owner === me && r.size <= 40 && stones > 10) continue;
    const placed = go.placeStone(board, i, me);
    if (placed.error) continue;
    const x = i % N, y = Math.floor(i / N);
    let v = rand() * 3;
    v += placed.captured * 100;
    // 救被打吃的自己的棋 / 打吃对方
    for (const j of go.neighbors(i)) {
      if (board[j] === me) {
        const g = go.groupAt(board, j);
        if (g.libs.size === 1) v += 60 * g.stones.length;
      } else if (board[j] === 1 - me) {
        const g = go.groupAt(board, j);
        if (g.libs.size === 2) v += 15 * g.stones.length;
      }
    }
    const mine = go.groupAt(placed.board, i);
    if (mine.libs.size === 1 && !placed.captured) v -= 150; // 送吃
    else if (mine.libs.size === 2) v -= 5;
    if (r.owner === 1 - me && r.size <= 8) v -= 40;
    // 布局：三、四线好，一线差
    const line = Math.min(x, y, N - 1 - x, N - 1 - y);
    if (stones < 60) v += line === 2 || line === 3 ? 8 : line === 0 ? -15 : line === 1 ? -6 : 2;
    else if (line === 0) v -= 4;
    // 靠近已有棋子（大局里有接触才有意义）
    let near = 0;
    for (const j of go.neighbors(i)) if (board[j] !== -1) near++;
    if (stones >= 6) v += near ? 3 : 0;
    if (!best || v > best.v) best = { x, y, v };
  }
  if (!best || (best.v < 2 && stones > 80)) return { pass: true };
  return { x: best.x, y: best.y };
}
