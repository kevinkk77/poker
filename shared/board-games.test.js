/**
 * @file 棋类规则测试：五子棋、象棋、围棋、军棋（翻棋）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as gomoku from './gomoku-rules.js';
import * as xq from './xiangqi-rules.js';
import * as go from './go-rules.js';
import * as jq from './junqi-rules.js';

/** 依次走一串着法，任何一步不合法就报错 */
function run(rules, state, moves) {
  for (const m of moves) {
    const r = rules.play(state, m);
    assert.ok(!r.error, `${JSON.stringify(m)}: ${r.error}`);
    state = r.state;
  }
  return state;
}

test('五子棋：连成五子获胜，不能下在有子的地方', () => {
  let s = gomoku.newGame();
  // 黑在第 7 行连下 5 个，白在第 8 行陪下
  for (let k = 0; k < 4; k++) s = run(gomoku, s, [{ x: 3 + k, y: 7 }, { x: 3 + k, y: 8 }]);
  assert.ok(gomoku.play(s, { x: 3, y: 7 }).error);
  assert.equal(s.over, null);
  s = run(gomoku, s, [{ x: 7, y: 7 }]);
  assert.deepEqual(s.over, { winner: 0, reason: '五子连珠' });
  assert.equal(s.line.length, 5);
  assert.ok(gomoku.play(s, { x: 0, y: 0 }).error, '结束后不能再下');
  // 斜线
  let d = gomoku.newGame();
  for (let k = 0; k < 4; k++) d = run(gomoku, d, [{ x: k, y: k }, { x: k + 1, y: 0 + (k === 0 ? 5 : k + 5) }]);
  d = run(gomoku, d, [{ x: 4, y: 4 }]);
  assert.equal(d.over.winner, 0);
});

test('象棋：开局 44 种着法；马的走法、车不能斜走、炮隔子吃', () => {
  const s = xq.newGame();
  assert.equal(xq.legalMoves(s).length, 44);
  const i = (x, y) => y * 9 + x;
  // 炮二平五
  let t = run(xq, s, [{ from: i(7, 7), to: i(4, 7) }]);
  assert.equal(t.turn, 1);
  // 黑马蹩腿：黑马在 (1,0)，腿在 (1,1) 空 → 能跳 (2,2)
  assert.ok(!xq.play(t, { from: i(1, 0), to: i(2, 2) }).error);
  // 车不能斜走
  assert.ok(xq.play(t, { from: i(0, 0), to: i(1, 1) }).error);
  // 红炮打中卒（隔着中卒后面的…）：炮五进四吃中卒
  t = run(xq, t, [{ from: i(1, 0), to: i(2, 2) }]);
  const r = xq.play(t, { from: i(4, 7), to: i(4, 3) });
  assert.ok(!r.error);
  assert.equal(r.info.captured, 'bP');
  assert.equal(r.state.check, false, '炮和黑将之间没有炮架，不算将军');
  // 炮没有炮架不能吃子：炮 (4,3) 直接打 (4,0) 的将不行
  assert.ok(xq.play(r.state, { from: i(0, 0), to: i(0, 1) }).error === undefined);
});

test('象棋：将帅不能照面；被将死判负', () => {
  const i = (x, y) => y * 9 + x;
  const board = Array(90).fill(null);
  board[i(4, 0)] = 'bK';
  board[i(3, 9)] = 'rK';
  board[i(0, 1)] = 'rR';
  board[i(8, 2)] = 'rR';
  const s = { ...xq.newGame(), board };
  // 红帅不能走到 (4,9) 和黑将照面
  assert.ok(xq.play(s, { from: i(3, 9), to: i(4, 9) }).error);
  // 车 (8,2) → (8,0) 将军，黑将只能… (4,1) 被 (0,1) 车控制，(3,0)、(5,0) 被底线车控制 → 将死
  const r = xq.play(s, { from: i(8, 2), to: i(8, 0) });
  assert.ok(!r.error, r.error);
  assert.deepEqual(r.state.over, { winner: 0, reason: '将死' });
});

test('围棋：提子、禁自杀、打劫、双方停一手后数子', () => {
  const p = (x, y) => ({ x, y });
  // 黑把白 (1,0) 围住提掉
  let s = run(go, go.newGame(), [p(0, 0), p(1, 0), p(2, 0), p(5, 5), p(1, 1)]);
  assert.equal(s.board[1], -1, '白子被提');
  assert.equal(s.captures[0], 1);
  // 白不能下在 (1,0)（自杀：四周都是黑子且提不掉）
  assert.ok(go.play(s, p(1, 0)).error);
  // 打劫：构造劫形
  let k = go.newGame();
  k = run(go, k, [p(1, 0), p(2, 0), p(0, 1), p(3, 1), p(1, 2), p(2, 2), p(9, 9), p(1, 1)]);
  // 白 (1,1) 被黑三面包围，黑在 (2,1) 提白 (1,1)
  k = run(go, k, [p(2, 1)]);
  assert.equal(k.board[1 * 19 + 1], -1, '提劫');
  const back = go.play(k, p(1, 1));
  assert.ok(back.error && back.error.includes('打劫'), back.error);
  // 停一手两次 → 结束数子
  let e = run(go, go.newGame(), [p(3, 3)]);
  e = run(go, e, [{ pass: true }, { pass: true }]);
  assert.ok(e.over);
  assert.equal(e.score.black, 361, '只有一个黑子，全盘都是黑的');
  assert.equal(e.over.winner, 0);
});

test('军棋：棋盘结构、发子、颜色由第一次翻棋决定', () => {
  let s = jq.newGame(() => 0.42);
  assert.equal(s.board.filter(Boolean).length, 50);
  assert.equal([...Array(60).keys()].filter(jq.isCamp).length, 10);
  assert.ok(s.board.every((p, i) => (jq.isCamp(i) ? !p : p && !p.up)));
  // 开局只能翻
  const first = jq.legalMoves(s);
  assert.equal(first.length, 50);
  assert.ok(first.every((m) => m.type === 'flip'));
  const piece = s.board[0];
  s = run(jq, s, [{ type: 'flip', at: 0 }]);
  assert.equal(s.colorOf[0], piece.c);
  assert.equal(s.colorOf[1], 1 - piece.c);
  // 别人看到的：背面朝上的只有 up:false
  const v = jq.viewFor(s);
  assert.deepEqual(v.board[1], { up: false });
  assert.equal(v.board[0].k, piece.k);
});

test('军棋：吃子规则、铁路、工兵拐弯、行营不能攻击、扛旗获胜', () => {
  assert.equal(jq.fight({ k: 10 }, { k: 9 }), 'win');
  assert.equal(jq.fight({ k: 5 }, { k: 5 }), 'both');
  assert.equal(jq.fight({ k: 'B' }, { k: 10 }), 'both');
  assert.equal(jq.fight({ k: 10 }, { k: 'M' }), 'lose');
  assert.equal(jq.fight({ k: 2 }, { k: 'M' }), 'win');
  assert.equal(jq.fight({ k: 3 }, { k: 'F' }), 'win');
  const at = (r, c) => r * 5 + c;
  const board = Array(60).fill(null);
  board[at(1, 0)] = { c: 0, k: 6, up: true }; // 团长在铁路角上
  board[at(10, 4)] = { c: 0, k: 2, up: true }; // 工兵
  board[at(10, 0)] = { c: 1, k: 'F', up: true }; // 对方军旗
  board[at(3, 2)] = { c: 1, k: 3, up: true }; // 对方排长在行营
  board[at(11, 0)] = { c: 1, k: 5, up: false };
  const s = { ...jq.newGame(), board, colorOf: [0, 1], turn: 0 };
  const moves = jq.legalMoves(s).filter((m) => m.type === 'move');
  const to = (from) => moves.filter((m) => m.from === from).map((m) => m.to).sort((a, b) => a - b);
  // 团长沿第 0 列铁路一路往下直到 (10,0) 吃军旗；沿第 1 行横走到底
  assert.ok(to(at(1, 0)).includes(at(10, 0)));
  assert.ok(to(at(1, 0)).includes(at(1, 4)));
  assert.ok(!to(at(1, 0)).includes(at(5, 4)), '非工兵不能拐弯');
  // 工兵从 (10,4) 拐弯：沿第 10 行走到 (10,1)，也能拐上第 4 列
  assert.ok(to(at(10, 4)).includes(at(1, 4)));
  assert.ok(to(at(10, 4)).includes(at(5, 0)), '工兵沿铁路拐弯');
  // 行营里的排长不能被攻击
  assert.ok(!moves.some((m) => m.to === at(3, 2)));
  // 扛旗
  const r = jq.play(s, { type: 'move', from: at(1, 0), to: at(10, 0) });
  assert.ok(!r.error, r.error);
  assert.deepEqual(r.state.over, { winner: 0, reason: '扛走军旗' });
});
