/**
 * @file 风控数据：真人同桌两两输赢流向（防互刷，pairFlows / Lobby.notePair → db.addPairFlow）
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby, pairFlows, dayKey } from '../src/lobby.js';
import { fakeClock, memDB } from './helpers.js';

test('两两流向：输家输掉的按赢家赢的比例分；每对都算同桌一局', () => {
  // 1 输 300；2 赢 200、3 赢 100；4 打平
  const out = pairFlows([{ uid: 3, gross: 100 }, { uid: 1, gross: -300 }, { uid: 2, gross: 200 }, { uid: 4, gross: 0 }]);
  const get = (a, b) => out.find((p) => p.a === a && p.b === b);
  assert.equal(out.length, 6);
  assert.deepEqual(get(1, 2), { a: 1, b: 2, flow: 200, vol: 200 });
  assert.deepEqual(get(1, 3), { a: 1, b: 3, flow: 100, vol: 100 });
  assert.deepEqual(get(2, 3), { a: 2, b: 3, flow: 0, vol: 0 });
  assert.deepEqual(get(1, 4), { a: 1, b: 4, flow: 0, vol: 0 });
  // 大 ID 输给小 ID：flow 为负
  assert.deepEqual(pairFlows([{ uid: 9, gross: -50 }, { uid: 5, gross: 50 }]), [{ a: 5, b: 9, flow: -50, vol: 50 }]);
});

test('真人对局结束后按天累计两两流向（服务费前）；人机对战、和平台对赌的游戏不记', async () => {
  const db = memDB();
  const clock = fakeClock();
  const lobby = new Lobby({ db, clock, tierTables: { normal: 1, mid: 1, high: 1, vip: 1 }, emitToUser() {}, emitToLobby() {} });
  clearTimeout(db.saveTimer); db.saveTimer = null;
  const [a, b] = [1, 2].map((n) => db.createUser({ username: `u${n}`, nickname: `u${n}`, avatar: 0, coins: 100000, stats: {} }));
  lobby.sit(a.id, 'niuniu', 1, 0);
  lobby.sit(b.id, 'niuniu', 1, 1);
  const t = lobby.getTable('niuniu', 1);
  let rounds = 0;
  for (let hand = 0; hand < 4; hand++) {
    lobby.ready(a.id);
    lobby.ready(b.id);
    let guard = 0;
    while (t.phase !== 'handEnd' && guard++ < 1000) clock.tick();
    rounds++;
    while (t.phase === 'handEnd' && guard++ < 2000) clock.tick();
  }
  await Promise.resolve();
  const rows = Object.entries(db.data.pairFlow || {});
  assert.equal(rows.length, 1);
  const [key, p] = rows[0];
  assert.equal(key, `${dayKey(Date.now())}|${a.id}|${b.id}`);
  assert.equal(p.rounds, rounds);
  // a 的累计输赢（服务费前）= -flow
  const gross = (u) => db.data.history[u.id].reduce((n, h) => n + h.delta + (h.rake || 0), 0);
  assert.equal(gross(a), -p.flow || 0); // 几手正好打平时 flow 是 0（-0 和 0 严格比较不相等）
  assert.equal(gross(b), p.flow);
  assert.ok(p.vol >= Math.abs(p.flow));

  // 幸运7（和平台对赌）不记
  lobby.leave(a.id);
  const r = lobby.quickJoin(a.id, 'slots');
  const s = lobby.getTable('slots', r.id);
  s.lastSpinAt = -1e9;
  lobby.act(a.id, { type: 'spin', bet: s.cfg.bets[0] });
  await Promise.resolve();
  assert.equal(Object.keys(db.data.pairFlow).length, 1);
});
