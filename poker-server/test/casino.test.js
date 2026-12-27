/**
 * @file 21 点牌桌测试：下注校验、流程、离开退注、趣豆账目、21 点按基本策略的返还率
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BlackjackTable } from '../src/games/blackjack.js';
import { basicStrategy } from '../../shared/blackjack-rules.js';
import { fakeClock, memWallet, seeded, user } from './helpers.js';

test('21点：下注、发牌、操作与结算', () => {
  const clock = fakeClock();
  const wallet = memWallet(10000);
  const t = new BlackjackTable({ id: 1, wallet, clock, rand: seeded(5) });
  t.sit(user(1), 0);
  assert.equal(t.phase, 'betting');
  assert.ok(t.act(1, { type: 'hit' }).error);
  assert.ok(t.act(1, { type: 'bet', amount: 5 }).error);
  assert.ok(t.act(1, { type: 'bet', amount: 100 }).ok);
  clock.tick();
  assert.ok(['insurance', 'playing', 'dealer', 'result'].includes(t.phase));
  assert.equal(t.dealer.length, t.phase === 'result' || t.phase === 'dealer' ? t.dealer.length : 1); // 欧式：先只有一张明牌
  let guard = 0;
  while (t.phase !== 'result' && guard++ < 100) {
    if (t.phase === 'insurance') t.act(1, { type: 'insurance', take: false });
    else if (t.phase === 'playing') t.act(1, { type: 'stand' });
    else clock.tick();
  }
  assert.equal(t.phase, 'result');
  assert.ok(t.dealer.length >= 2);
  const h = t.seats[0].hands[0];
  const back = { blackjack: 250, win: 200, push: 100, lose: 0, bust: 0 }[h.result];
  assert.equal(wallet.coins[1], 10000 - 100 + back);
});

test('21点：按基本策略打 2 万局，返还率约 99%~100%', () => {
  const clock = fakeClock();
  const wallet = memWallet(1e9);
  const t = new BlackjackTable({ id: 1, wallet, clock, rand: seeded(11) });
  wallet.balance(1);
  t.sit(user(1), 0);
  const rounds = 20000;
  let wagered = 0;
  let splits = 0, doubles = 0, bjs = 0;
  for (let r = 0; r < rounds; r++) {
    assert.equal(t.phase, 'betting');
    t.act(1, { type: 'bet', amount: 100 });
    wagered += 100;
    clock.tick();
    let guard = 0;
    while (t.phase !== 'result' && guard++ < 200) {
      if (t.phase === 'insurance') t.act(1, { type: 'insurance', take: false });
      else if (t.phase === 'playing') {
        const s = t.seats[0];
        const h = s.hands[t.turn.hand];
        const ok = t.allowed(0);
        const a = basicStrategy(h.cards, t.dealer[0], { canDouble: ok.double, canSplit: ok.split });
        if (a === 'split') splits++;
        if (a === 'double') doubles++;
        assert.ok(t.act(1, { type: a }).ok);
      } else clock.tick();
    }
    if (t.seats[0].hands.some((h) => h.result === 'blackjack')) bjs++;
    clock.tick();
  }
  const rtp = (wallet.coins[1] - 1e9 + wagered) / wagered;
  // 我的战绩：局数、净输赢和钱包一致（押注含加倍、分牌，所以总押注 ≥ 每局 100）
  const tl = t.stateFor(1).tally;
  assert.equal(tl.rounds, rounds);
  assert.equal(tl.net, wallet.coins[1] - 1e9);
  assert.ok(tl.bet >= wagered);
  assert.equal(tl.recent.length, 10);
  assert.ok(rtp > 0.97 && rtp < 1.03, `返还率 ${rtp}`);
  assert.ok(splits > 100 && doubles > 1000 && bjs > 600, `分牌 ${splits} 加倍 ${doubles} 黑杰克 ${bjs}`);
  console.log(`  21点 2 万局：返还率 ${(rtp * 100).toFixed(2)}%，分牌 ${splits}，加倍 ${doubles}，黑杰克 ${bjs}`);
});

test('21点：保险与庄家黑杰克', () => {
  // 找一个庄家明牌是 A 的局
  for (let seed = 1; seed < 400; seed++) {
    const clock = fakeClock();
    const wallet = memWallet(10000);
    const t = new BlackjackTable({ id: 1, wallet, clock, rand: seeded(seed) });
    t.sit(user(1), 0);
    t.act(1, { type: 'bet', amount: 100 });
    clock.tick();
    if (t.phase !== 'insurance') continue;
    assert.ok(t.stateFor(1).needInsurance);
    assert.ok(t.act(1, { type: 'insurance', take: true }).ok);
    assert.equal(t.seats[0].insurance, 50);
    while (t.phase !== 'result') {
      if (t.phase === 'playing') t.act(1, { type: 'stand' }); else clock.tick();
    }
    const dealerBJ = t.dealer.length === 2 && t.stateFor(1).dealerBlackjack;
    if (!dealerBJ) continue;
    // 庄家黑杰克：主注输（除非自己也是黑杰克），保险赔 2 倍 → 正好保本
    const pBJ = t.seats[0].hands[0].result === 'push';
    assert.equal(wallet.coins[1], 10000 - 150 + 150 + (pBJ ? 100 : 0));
    return;
  }
  assert.fail('没有找到庄家 A 起手并黑杰克的局');
});
