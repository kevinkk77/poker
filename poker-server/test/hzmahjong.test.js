/**
 * @file 杭州麻将测试：财神胡牌判定（有财必爆、爆头、财神七对）、不能点炮、飘财限制、整局模拟与结算守恒
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HangzhouMahjongTable, hzWinInfo, isWildTile } from '../src/games/hzmahjong.js';
import { decideMahjong } from '../src/bots/mahjong-bot.js';
import { fakeClock, memWallet, seeded, user } from './helpers.js';

let uid = 20000;
const ts = (str) => str.split(' ').flatMap((tok) => {
  const suit = tok.at(-1);
  return [...tok.slice(0, -1)].map((d) => ({ id: uid++, suit, rank: Number(d) }));
});

test('杭州麻将：胡牌判定', () => {
  const W = () => ts('7z')[0]; // 白板 = 财神
  // 没有财神：正常自摸
  let hand = ts('123m 456m 789m 111p 55s');
  assert.ok(hzWinInfo(hand, 0, hand[13]).ok);
  assert.ok(!hzWinInfo(hand, 0, null).ok); // 没摸牌（吃碰后）不能胡
  // 有财神但不是爆头：不能胡（有财必爆）
  hand = [...ts('123m 456m 789m 11p 55s'), W()]; // 财神顶 1p 组刻子，将是 55s
  assert.ok(!hzWinInfo(hand, 0, hand[12]).ok);
  // 爆头：四组 + 一张财神单吊，摸到任何牌都胡
  const w = W();
  const drawn = ts('9s')[0];
  hand = [...ts('123m 456m 789m 111p'), w, drawn];
  const info = hzWinInfo(hand, 0, drawn);
  assert.ok(info.ok && info.baotou);
  // 摸到的就是财神，但手里原本没有财神：不算爆头（要“再过一轮”）
  const drawnW = W();
  hand = [...ts('123m 456m 789m 111p 5s'), drawnW];
  assert.ok(!hzWinInfo(hand, 0, drawnW).ok);
  // 财神七对
  hand = [...ts('1122m 3344p 55s 6s 7s'), W(), W()]; // 5 对 + 2 张单牌，两张财神各配一张
  const sp = hzWinInfo(hand, 0, hand[0]);
  assert.ok(sp.ok && sp.sevenPairs);
  assert.ok(isWildTile({ suit: 'z', rank: 7 }));
});

function setup(seed) {
  const clock = fakeClock();
  const wallet = memWallet(1e6);
  const t = new HangzhouMahjongTable({ id: 1, wallet, clock, rand: seeded(seed) });
  for (let u = 1; u <= 4; u++) { wallet.balance(u); t.sit(user(u), u - 1); }
  for (let u = 1; u <= 4; u++) t.ready(u);
  return { t, clock, wallet };
}

test('杭州麻将：不能点炮，财神不能要', () => {
  const { t } = setup(3);
  // 任何时候抢牌选项里都不会有“胡”
  for (let k = 0; k < 300 && t.phase === 'playing'; k++) {
    for (let i = 0; i < 4; i++) {
      const st = t.stateFor(t.seats[i].userId);
      if (st.options?.claim) {
        assert.equal(st.options.hu, false);
        assert.ok(!isWildTile(st.lastDiscard.tile));
      }
    }
    for (let i = 0; i < 4; i++) {
      const st = t.stateFor(t.seats[i].userId);
      if (st.options) { t.act(t.seats[i].userId, decideMahjong(st, seeded(k))); break; }
    }
  }
});

test('杭州麻将：机器人打 40 局，牌数与趣豆守恒，会出现爆头/飘财', () => {
  let wins = 0, baotou = 0, piao = 0, draws = 0, chengbao = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const { t, wallet } = setup(seed);
    const total = () => Object.values(wallet.coins).reduce((a, b) => a + b, 0);
    const before = total();
    const rand = seeded(seed * 13);
    let guard = 0;
    while (t.phase === 'playing' && guard++ < 3000) {
      let acted = false;
      for (let i = 0; i < 4; i++) {
        const st = t.stateFor(t.seats[i].userId);
        if (!st.options) continue;
        const a = decideMahjong(st, rand);
        const r = t.act(t.seats[i].userId, a);
        assert.ok(r.ok, `${JSON.stringify(a)} → ${JSON.stringify(r)}`);
        acted = true;
        break;
      }
      assert.ok(acted);
      if (t.phase === 'playing') {
        const n = t.wall.length + t.seats.reduce((m, s) => m + s.hand.length + s.melds.reduce((a, x) => a + x.tiles.length, 0)
          + s.discards.filter((d) => !d.taken).length, 0);
        assert.equal(n, 136);
        assert.ok(t.wall.length >= 20); // 留 20 张
      }
    }
    assert.equal(t.phase, 'handEnd');
    const d = t.result.delta.reduce((a, b) => a + b, 0);
    assert.ok(d <= 0 && d > -4, `结算不守恒 ${d}`);
    assert.equal(total() - before, d);
    if (t.result.winner === null) draws++;
    else {
      wins++;
      assert.ok(t.result.selfDraw);
      if (t.result.fans.some((f) => f.key === 'baotou')) baotou++;
      if (t.result.fans.some((f) => f.key === 'piao')) piao++;
      if (t.result.chengbao !== null) chengbao++;
      // 胡牌者坐庄
      assert.equal(t.dealer, t.result.winner);
    }
  }
  console.log(`  杭州麻将 40 局：胡 ${wins}（爆头 ${baotou}，飘财 ${piao}，承包 ${chengbao}），流局 ${draws}`);
  assert.ok(wins >= 15);
  assert.ok(baotou >= 3, '应出现爆头');
});

test('杭州麻将：飘财翻倍与限制吃碰', () => {
  const { t } = setup(9);
  const d = t.dealer;
  const s = t.seats[d];
  // 构造：庄家刚摸到 1 筒凑齐四组，手里还有 2 张财神 → 可以爆头，也可以飘财
  const W1 = { id: 9001, suit: 'z', rank: 7 };
  const W2 = { id: 9002, suit: 'z', rank: 7 };
  const drawn = { id: 9003, suit: 'p', rank: 1 };
  s.hand = [...ts('123m 456m 789m 11p'), W1, W2, drawn];
  t.drawn = drawn;
  const st = t.stateFor(s.userId);
  assert.ok(st.options.hu && st.canPiao);
  // 飘财：打出一张财神
  assert.ok(t.act(s.userId, { type: 'discard', tileId: W1.id }).ok);
  assert.equal(t.piaoSeat, d);
  assert.equal(s.piao, 1);
  // 飘财后到庄家再次摸牌前，其他人打的牌别人不能吃碰
  let guard = 0;
  while (t.turn !== d && guard++ < 20) {
    if (t.step === 'discard') {
      const p = t.seats[t.turn];
      t.act(p.userId, { type: 'discard', tileId: (t.drawn || p.hand[0]).id });
      if (t.step === 'claim') {
        for (const [i] of t.claims) assert.equal(i, d, '飘财期间只有飘财者本人可以吃碰');
        for (const [i] of t.claims) t.act(t.seats[i].userId, { type: 'pass' });
      }
    } else break;
  }
  // 回到庄家：摸到任何牌都是爆头，胡牌含“财飘”
  assert.equal(t.turn, d);
  assert.equal(t.piaoSeat, -1);
  assert.ok(t.stateFor(s.userId).options.hu);
  t.act(s.userId, { type: 'hu' });
  const names = t.result.fans.map((f) => f.name);
  assert.ok(names.includes('爆头') && names.includes('财飘'), names.join());
  assert.equal(t.result.total, 4 * (t.afterKong ? 2 : 1)); // 爆头 ×2 × 财飘 ×2
});
