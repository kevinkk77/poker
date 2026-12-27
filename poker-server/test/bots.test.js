/**
 * @file 机器人测试
 *
 * 用假时钟驱动整个大厅（牌桌计时器 + 机器人思考时间），模拟“一个真人 + 若干机器人”的完整对局：
 *   - 德州：真人每次都跟注/过牌，打 60 手，检查人机对战不结算、机器人确实在行动；
 *   - 掼蛋：真人由超时托管代打，打完一整场比赛（含进贡），检查比赛正常结束；
 *   - 真人离开后机器人自动离桌；机器人账号不能登录、不进排行榜；
 *   - 胜率估算的合理性（AA 对单个对手约 85%）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Lobby } from '../src/lobby.js';
import { estimateEquity, decideHoldem } from '../src/bots/holdem-bot.js';
import { decideGuandan } from '../src/bots/guandan-bot.js';
import { decideShengji } from '../src/bots/shengji-bot.js';
import { GAMES } from '../src/lobby.js';
import { validateFollow, analyzeLead } from '../../shared/shengji-rules.js';
import { fakeClock, seeded, memDB } from './helpers.js';

/** 创建大厅与一个真人用户（已连接） */
function setup(seed = 1) {
  const db = memDB();
  const clock = fakeClock();
  const lobby = new Lobby({
    db, clock, tierTables: { normal: 1, mid: 1, high: 1, vip: 1 },
    emitToUser: () => {}, emitToLobby: () => {},
    botOptions: { rand: seeded(seed) },
  });
  const me = db.createUser({ username: 'human', nickname: '真人', avatar: 0, coins: 100000, stats: {} });
  lobby.connect(me.id);
  clearTimeout(db.saveTimer); db.saveTimer = null;
  return { db, clock, lobby, me };
}

test('机器人：德州胜率估算', () => {
  const c = (rank, suit) => ({ id: rank * 10 + suit.charCodeAt(0), rank, suit });
  const aa = estimateEquity([c(14, 'S'), c(14, 'H')], [], 1, 2000, seeded(3));
  assert.ok(aa > 0.8 && aa < 0.9, `AA 胜率 ${aa}`);
  const weak = estimateEquity([c(7, 'S'), c(2, 'H')], [], 1, 2000, seeded(3));
  assert.ok(weak < 0.4, `72o 胜率 ${weak}`);
  // 已成皇家同花顺：必胜
  const nuts = estimateEquity([c(14, 'S'), c(13, 'S')], [c(12, 'S'), c(11, 'S'), c(10, 'S')], 3, 200, seeded(3));
  assert.equal(nuts, 1);
});

test('机器人：德州人机对战 60 手', () => {
  const { lobby, clock, me, db } = setup(5);
  const res = lobby.botGame(me.id, 'holdem');
  assert.ok(res.ok);
  const t = lobby.getTable('holdem', res.id);
  assert.equal(t.playerCount(), 6); // 机器人一次坐满
  assert.equal(t.seats.filter((s) => s && s.bot).length, 5);
  const coins = () => db.getUser(me.id).coins;
  clock.tick(); // 开第一手；人机对战不收入座费
  assert.equal(coins(), 100000 - 2000);
  const botActions = new Set();
  const startHand = t.handNo;
  let guard = 0;
  while (t.handNo - startHand < 60 && guard++ < 100000) {
    const s = t.seats[t.turn];
    if (s && s.userId === me.id && t.phase !== 'showdown') {
      // 真人策略：免费就过牌，跟注额不大就跟，否则弃牌
      const legal = t.legalActions(t.turn);
      lobby.act(me.id, { type: legal.canCheck ? 'check' : legal.toCall <= 100 ? 'call' : 'fold' });
    } else {
      if (s && s.bot) botActions.add(s.userId);
      assert.ok(clock.tick(), `卡住了：phase=${t.phase}`);
    }
    assert.equal(coins(), 100000 - 2000, '人机对战不应结算趣豆，也不收入座费');
    assert.ok(t.seatOf(me.id) >= 0, '人机对战输光应自动补回筹码，不离桌');
  }
  assert.ok(t.handNo - startHand >= 60, `只打了 ${t.handNo - startHand} 手`);
  assert.ok(botActions.size >= 2, '机器人没有行动');
  // 离桌按带入原数退回；真人离开后，机器人自动离桌
  lobby.leave(me.id);
  assert.equal(coins(), 100000);
  for (let i = 0; i < 50 && clock.tick(); i++);
  assert.equal(t.seats.filter((x) => x && !x.left).length, 0);
});

test('机器人：掼蛋人机对战打完整场', () => {
  const { lobby, clock, me } = setup(7);
  const res = lobby.botGame(me.id, 'guandan');
  assert.ok(res.ok);
  const t = lobby.getTable('guandan', res.id);
  assert.equal(t.playerCount(), 4);
  assert.ok(t.seats.filter((s) => s.bot).every((s) => s.ready), '机器人应自动准备');
  lobby.ready(me.id);
  assert.equal(t.phase, 'playing');
  let sawTribute = false;
  let guard = 0;
  // 真人不操作，靠超时托管；机器人自己打
  while (t.phase !== 'matchEnd' && guard++ < 200000) {
    if (t.phase === 'tribute') sawTribute = true;
    assert.ok(clock.tick(), `卡住了：phase=${t.phase}`);
  }
  assert.equal(t.phase, 'matchEnd');
  assert.ok(sawTribute, '应该出现过进贡');
  // 整场结束：等真人点“进入下一局”；机器人不用点，真人一点就开新的一场
  assert.ok(t.nextOpen);
  assert.deepEqual(t.stateFor(me.id).next.votes, []);
  assert.ok(lobby.ready(me.id).ok);
  assert.equal(t.phase, 'playing');
  assert.equal(t.next, null);
});

test('机器人：掼蛋中途离开人机局不扣豆，机器人随后离桌', () => {
  const { lobby, clock, me, db } = setup(9);
  const res = lobby.botGame(me.id, 'guandan');
  const t = lobby.getTable('guandan', res.id);
  lobby.ready(me.id);
  const before = db.getUser(me.id).coins;
  lobby.leave(me.id);
  assert.equal(db.getUser(me.id).coins, before);
  for (let i = 0; i < 20 && clock.tick(); i++);
  assert.equal(t.playerCount(), 0);
});

test('机器人：只有自己一个真人时才能一次坐满，坐满后直接开局', () => {
  const { lobby, me, db } = setup(11);
  assert.ok(lobby.fillBots(me.id).error); // 没入座不能加
  const other = db.createUser({ username: 'other', nickname: '路人', avatar: 1, coins: 100000, stats: {} });
  lobby.connect(other.id);
  lobby.sit(me.id, 'guandan', 1, 0);
  lobby.sit(other.id, 'guandan', 1, 1);
  assert.match(lobby.fillBots(me.id).error, /其他玩家/); // 有其他真人：只能真人对战
  lobby.leave(other.id);
  const t = lobby.getTable('guandan', 1);
  assert.ok(lobby.fillBots(me.id).ok);
  assert.equal(t.playerCount(), 4);
  assert.equal(t.phase, 'playing'); // 替我准备，直接开局
  // 有机器人的桌子其他真人不能加入，快速开始也不会分到这桌
  assert.equal(lobby.botGame(me.id, 'guandan').id, t.id); // 已在人机桌上：直接回去
  const bt = t;
  assert.ok(lobby.removeBot(me.id, bt.seatOf(me.id)).error); // 自己不是机器人
  const botSeat = bt.seats.findIndex((s) => s.bot);
  assert.ok(lobby.removeBot(me.id, botSeat).error); // 比赛中不能移除
  assert.match(lobby.sit(other.id, 'guandan', bt.id, null).error, /人机对战/);
  const q = lobby.quickJoin(other.id, 'guandan');
  assert.ok(q.ok && q.id !== bt.id);
  // 机器人不能登录、不进排行榜
  const bots = db.allUsers().filter((u) => u.bot);
  assert.ok(bots.length >= 3);
  assert.ok(bots.every((b) => b.username.startsWith('#') && !b.hash));
  assert.ok(lobby.leaderboard().every((u) => !db.getUser(u.id).bot));
});

test('机器人：掼蛋决策不出非法牌、不压队友', () => {
  const { lobby, clock, me } = setup(13);
  const res = lobby.botGame(me.id, 'guandan');
  const t = lobby.getTable('guandan', res.id);
  lobby.ready(me.id);
  let checked = 0;
  for (let k = 0; k < 3000 && t.phase !== 'matchEnd'; k++) {
    if (t.phase === 'playing' && t.seats[t.turn].bot) {
      const seat = t.turn;
      const state = t.stateFor(t.seats[seat].userId);
      const action = decideGuandan(state, seeded(k));
      if (state.lastPlay && state.lastPlay.seat === (seat + 2) % 4
        && !(action.type === 'play' && action.cardIds.length === state.hand.length)) {
        assert.equal(action.type, 'pass', '不应压队友的牌');
      }
      const r = lobby.act(t.seats[seat].userId, action);
      assert.ok(r.ok, JSON.stringify(r));
      checked++;
    } else {
      clock.tick();
    }
  }
  assert.ok(checked > 50);
});

test('机器人：德州决策总是合法', () => {
  const { lobby, clock, me } = setup(17);
  const res = lobby.botGame(me.id, 'holdem');
  const t = lobby.getTable('holdem', res.id);
  let checked = 0;
  for (let k = 0; k < 4000 && checked < 150; k++) {
    const s = t.seats[t.turn];
    if (s && s.bot && t.phase !== 'showdown') {
      const r = lobby.act(s.userId, decideHoldem(t.stateFor(s.userId), seeded(k)));
      assert.ok(r.ok, JSON.stringify(r));
      checked++;
    } else if (s && s.userId === me.id && t.phase !== 'showdown') {
      lobby.act(me.id, { type: 'fold' });
    } else if (!clock.tick()) break;
  }
  assert.ok(checked >= 50, `只检查了 ${checked} 次`);
});

test('机器人：斗地主人机对战打 3 局', () => {
  const { lobby, clock, me } = setup(21);
  const res = lobby.botGame(me.id, 'doudizhu');
  assert.ok(res.ok);
  const t = lobby.getTable('doudizhu', res.id);
  assert.equal(t.playerCount(), 3);
  lobby.ready(me.id);
  assert.equal(t.phase, 'bidding');
  let guard = 0;
  // 真人不操作，靠超时托管（不叫、首出最小、跟牌不出）
  while (t.handNo < 4 && guard++ < 100000) assert.ok(clock.tick(), `卡住了 phase=${t.phase}`);
  assert.ok(t.handNo >= 4, '应自动连续开局');
  assert.ok(lobby.fillBots(me.id).error); // 牌局中不能加机器人
});

test('机器人：麻将人机对战打 3 局', () => {
  const { lobby, clock, me } = setup(23);
  const res = lobby.botGame(me.id, 'mahjong');
  assert.ok(res.ok);
  const t = lobby.getTable('mahjong', res.id);
  assert.equal(t.playerCount(), 4);
  lobby.ready(me.id);
  assert.equal(t.phase, 'playing');
  let guard = 0;
  const results = [];
  while (t.handNo < 4 && guard++ < 200000) {
    if (t.phase === 'handEnd' && results.length < t.handNo) results.push(t.result);
    assert.ok(clock.tick(), `卡住了 phase=${t.phase} step=${t.step}`);
  }
  assert.ok(t.handNo >= 4);
  // 真人离开后机器人自动离桌
  lobby.leave(me.id);
  for (let i = 0; i < 20 && clock.tick(); i++);
  assert.equal(t.playerCount(), 0);
});

test('机器人：澳门类游戏（21点、幸运7）只和平台玩，不能加机器人', () => {
  for (const game of ['blackjack', 'slots']) {
    const { lobby, me } = setup(31);
    assert.ok(lobby.botGame(me.id, game).error);
    assert.ok(lobby.quickJoin(me.id, game).ok);
    assert.ok(lobby.fillBots(me.id).error);
    lobby.leave(me.id);
  }
});

for (const [game, seed] of [['niuniu', 61], ['zhajinhua', 62]]) {
  test(`机器人：${game} 人机对战（真人托管）打 5 局，不结算`, () => {
    const { lobby, clock, me, db } = setup(seed);
    const res = lobby.botGame(me.id, game);
    assert.ok(res.ok, res.error);
    const t = lobby.getTable(game, res.id);
    assert.equal(t.playerCount(), 6);
    lobby.setAuto(me.id, true);
    const coins = db.getUser(me.id).coins;
    let guard = 0;
    while (t.handNo < 6 && guard++ < 200000) assert.ok(clock.tick(), `卡住了 phase=${t.phase}`);
    assert.ok(t.handNo >= 6);
    assert.equal(db.getUser(me.id).coins, coins, '人机对战不结算、不收入座费');
    // 真人离开后机器人自动离桌
    lobby.leave(me.id);
    for (let i = 0; i < 200 && clock.tick(); i++);
    assert.equal(t.seats.filter((x) => x && !x.left).length, 0);
  });
}

test('牛牛 / 炸金花：两个真人对战，结算真实趣豆（赢家扣服务费）', () => {
  for (const game of ['niuniu', 'zhajinhua']) {
    const { lobby, clock, me, db } = setup(63);
    const other = db.createUser({ username: `o-${game}`, nickname: '对手', avatar: 1, coins: 100000, stats: {} });
    lobby.connect(other.id);
    assert.ok(lobby.quickJoin(me.id, game).ok);
    assert.ok(lobby.quickJoin(other.id, game).ok);
    const t = lobby.userTable.get(me.id);
    assert.equal(t, lobby.userTable.get(other.id));
    lobby.ready(me.id);
    lobby.ready(other.id);
    clock.tick();
    assert.ok(t.isPlaying());
    let guard = 0;
    while (t.phase !== 'handEnd' && guard++ < 1000) assert.ok(clock.tick()); // 都超时：牛牛按默认结算，炸金花超时弃牌
    const sum = db.getUser(me.id).coins + db.getUser(other.id).coins;
    const rake = [me, other].reduce((n, u) => n + (db.data.history[u.id]?.[0]?.rake || 0), 0);
    assert.equal(sum, 200000 - rake, game); // 只少了赢家的服务费
    lobby.leave(me.id);
    lobby.leave(other.id);
  }
});

for (const [game, seed] of [['hzmahjong', 37], ['scmahjong', 38]]) {
  test(`机器人：${game} 人机对战打 3 局`, () => {
    const { lobby, clock, me } = setup(seed);
    const res = lobby.botGame(me.id, game);
    assert.ok(res.ok);
    const t = lobby.getTable(game, res.id);
    assert.equal(t.playerCount(), 4);
    lobby.ready(me.id);
    lobby.setAuto(me.id, true); // 真人也托管，整局由机器人逻辑打
    let guard = 0;
    while (t.handNo < 4 && guard++ < 200000) assert.ok(clock.tick(), `卡住了 phase=${t.phase} step=${t.step}`);
    assert.ok(t.handNo >= 4);
  });
}

for (const [game, seed, games] of [['gomoku', 51, 3], ['xiangqi', 52, 1], ['junqi', 53, 3], ['go', 54, 1]]) {
  test(`机器人：${game} 人机对弈（真人托管）能下完 ${games} 局`, () => {
    const { lobby, clock, me } = setup(seed);
    const res = lobby.botGame(me.id, game);
    assert.ok(res.ok, res.error);
    const t = lobby.getTable(game, res.id);
    assert.equal(t.playerCount(), 2);
    if (t.phase === 'waiting') lobby.ready(me.id);
    lobby.setAuto(me.id, true);
    let guard = 0;
    while (t.gameNo <= games && guard++ < 100000) {
      if (t.phase === 'gameEnd' && t.gameNo === games) break;
      assert.ok(clock.tick(), `卡住了 phase=${t.phase}`);
    }
    assert.equal(t.phase, 'gameEnd', `第 ${t.gameNo} 局没下完`);
    assert.ok(t.result.reason);
  });
}

test('大厅：hidden 的游戏暂时下架：大厅不显示，不能入座、快速加入、人机对战', (t0) => {
  const hz = GAMES.find((g) => g.key === 'hzmahjong');
  hz.hidden = true;
  t0.after(() => { delete hz.hidden; });
  const { lobby, me } = setup(42);
  const snap = lobby.lobbySnapshot();
  assert.ok(!snap.games.some((g) => g.key === 'hzmahjong'));
  assert.ok(!snap.tables.hzmahjong);
  assert.ok(lobby.quickJoin(me.id, 'hzmahjong').error);
  assert.ok(lobby.botGame(me.id, 'hzmahjong').error);
  assert.ok(lobby.sit(me.id, 'hzmahjong', 1, 0).error);
});

test('大厅：四大分类与幸运7一人一台', () => {
  const { lobby, me, db } = setup(41);
  const other = db.createUser({ username: 'other', nickname: '路人', avatar: 1, coins: 100000, stats: {} });
  lobby.connect(other.id);
  const users = [me, other];
  const snap = lobby.lobbySnapshot();
  assert.deepEqual(snap.categories.map((c) => c.name), ['扑克', '麻将', '棋类', '其他']);
  const byCat = (k) => snap.games.filter((g) => g.category === k).map((g) => g.name);
  assert.deepEqual(byCat('poker'), ['掼蛋', '德州扑克', '斗地主', '双扣', '升级', '炸金花', '牛牛'], '默认顺序（后台可调）');
  assert.deepEqual(byCat('mahjong'), ['大众麻将', '杭州麻将', '四川麻将']);
  assert.deepEqual(byCat('board'), ['五子棋', '象棋', '军棋', '围棋']);
  assert.deepEqual(byCat('macau'), ['21点', '幸运7']);
  const a = lobby.quickJoin(users[0].id, 'slots');
  const b = lobby.quickJoin(users[1].id, 'slots');
  assert.ok(a.ok && b.ok && a.id !== b.id); // 两个人分到两台机器
});

test('机器人：升级人机对战打完整场', () => {
  const { lobby, clock, me } = setup(43);
  const res = lobby.botGame(me.id, 'shengji');
  assert.ok(res.ok);
  const t = lobby.getTable('shengji', res.id);
  assert.equal(t.playerCount(), 4);
  lobby.ready(me.id);
  assert.equal(t.phase, 'bidding');
  let guard = 0;
  let rounds = 0;
  let prev = t.roundNo;
  // 真人不操作，靠超时托管；机器人自己打
  while (t.phase !== 'matchEnd' && guard++ < 400000) {
    assert.ok(clock.tick(), `卡住了：phase=${t.phase}`);
    if (t.roundNo !== prev) { rounds++; prev = t.roundNo; }
  }
  assert.equal(t.phase, 'matchEnd');
  assert.ok(rounds >= 3);
});

test('机器人：升级决策总是合法', () => {
  const { lobby, clock, me } = setup(47);
  const res = lobby.botGame(me.id, 'shengji');
  const t = lobby.getTable('shengji', res.id);
  lobby.ready(me.id);
  let checked = 0;
  for (let k = 0; k < 20000 && t.roundNo < 4; k++) {
    if (t.phase === 'playing' && !t.trickDone && t.seats[t.turn].bot) {
      const seat = t.turn;
      const state = t.stateFor(t.seats[seat].userId);
      const action = decideShengji(state);
      if (t.trick.lead) {
        const hand = t.seats[seat].hand;
        const cards = action.cardIds.map((id) => hand.find((c) => c.id === id));
        assert.equal(validateFollow(hand, cards, t.trick.lead, t.ctx), null);
      } else {
        assert.ok(!analyzeLead(action.cardIds.map((id) => t.seats[seat].hand.find((c) => c.id === id)), t.ctx).error);
      }
      const r = lobby.act(t.seats[seat].userId, action);
      assert.ok(r.ok, JSON.stringify(r));
      checked++;
    } else {
      clock.tick();
    }
  }
  assert.ok(checked > 100);
});

test('棋类：真人对局中掉线自动托管（机器人代下），重连后停止代下', () => {
  const { lobby, clock, me, db } = setup(61);
  const other = db.createUser({ username: 'other', nickname: '对手', avatar: 1, coins: 100000, stats: {} });
  lobby.connect(other.id);
  assert.ok(lobby.sit(me.id, 'gomoku', 1, 0).ok);
  assert.ok(lobby.sit(other.id, 'gomoku', 1, 1).ok);
  lobby.ready(me.id);
  lobby.ready(other.id);
  const t = lobby.getTable('gomoku', 1);
  assert.equal(t.phase, 'playing');
  assert.equal(t.turnSeat, 0);
  lobby.disconnect(me.id); // 轮到我时掉线
  assert.equal(t.seats[0].online, false);
  assert.equal(t.phase, 'playing', '对局中掉线保留座位');
  clock.tick(); // 机器人思考 0.7~1.8 秒后代下（远早于 30 秒步时）
  assert.equal(t.state.moves, 1);
  assert.equal(t.phase, 'playing');
  assert.ok(lobby.act(other.id, { type: 'move', move: { x: 0, y: 0 } }).ok);
  clock.tick();
  assert.equal(t.state.moves, 3, '还在掉线，继续代下');
  assert.ok(lobby.act(other.id, { type: 'move', move: { x: 0, y: 1 } }).ok);
  lobby.connect(me.id); // 重连
  assert.equal(t.seats[0].online, true);
  assert.equal(t.state.moves, 4);
  clock.tick(); // 只剩步时计时器
  assert.equal(t.phase, 'gameEnd', '重连后不再代下，不走就超时判负');
  assert.equal(t.result.winSeat, 1);
});
