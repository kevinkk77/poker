/**
 * @file 机器人管理器
 *
 * 职责：
 *   1. 机器人账号：机器人是数据库里带 bot:true 标记的特殊用户（用户名以 # 开头，
 *      真人无法注册这种用户名，也无法登录机器人账号）。按需创建，趣豆不足时自动补满。
 *   2. 自动行动：每当牌桌状态变化，检查桌上每个机器人是否需要行动（轮到它、需要准备、需要还贡），
 *      需要的话延迟 0.7~1.8 秒（模拟思考）后执行。执行时重新读取最新状态，避免用过期信息。
 *   3. 自动清理：牌桌上已经没有真人时，把机器人全部请走，不让机器人自己空转。
 *   4. 托管：真人点了“托管”（座位上 auto 为 true）时，用同样的出牌逻辑替他行动，
 *      只是不替他点“准备”（等待阶段交给玩家自己）。棋类的真人掉线时也这样代下，重连后自动停止。
 *
 * 机器人通过与真人完全相同的入口（lobby.act / lobby.ready）操作，规则校验一视同仁。
 */
import { decideHoldem } from './holdem-bot.js';
import { decideGuandan } from './guandan-bot.js';
import { decideDoukou } from './doukou-bot.js';
import { decideDoudizhu } from './doudizhu-bot.js';
import { decideMahjong } from './mahjong-bot.js';
import { decideShengji } from './shengji-bot.js';
import { decideBoard } from './board-bots.js';
import { decideNiuniu } from './niuniu-bot.js';
import { decideZhajinhua } from './zhajinhua-bot.js';
import { logger } from '../logger.js';

/** 棋类：真人掉线时也由机器人代下（其他游戏的掉线托管由牌桌自己处理） */
const BOARD_GAMES = new Set(['gomoku', 'xiangqi', 'junqi', 'go']);
/** 这个座位现在要不要由机器人替他行动：机器人、点了托管的真人、掉线的棋类玩家 */
const isDriven = (table, s) => !!s && !s.left && (s.bot || s.auto || (BOARD_GAMES.has(table.game) && s.online === false));

/** 机器人昵称 */
const BOT_NAMES = ['小智', '阿强', '老王', '小美', '大刘', '阿珍', '老李', '小林', '阿杰', '小雪', '大壮', '小飞',
  '阿福', '小琪', '老张', '阿宝'];
/** 机器人头像编号（前端 AVATARS 中的 🤖） */
export const BOT_AVATAR = 12;
/** 机器人趣豆低于此数时自动补到 BOT_COINS */
const BOT_MIN_COINS = 50000;
const BOT_COINS = 500000;

export class BotManager {
  /**
   * @param {import('../lobby.js').Lobby} lobby 大厅
   * @param {object} [opts]
   * @param {object} [opts.clock] 计时器（测试时传入假时钟）
   * @param {() => number} [opts.rand] 随机函数
   * @param {[number, number]} [opts.thinkMs] 思考时间范围（毫秒）
   */
  constructor(lobby, { clock, rand, thinkMs = [700, 1800] } = {}) {
    this.lobby = lobby;
    this.clock = clock || { setTimeout, clearTimeout };
    this.rand = rand || Math.random;
    this.thinkMs = thinkMs;
    /** 牌桌 key → Map(座位 → 计时器)，记录已安排、尚未执行的机器人行动 */
    this.pending = new Map();
    /** 已安排清理的牌桌，避免重复安排 */
    this.cleanupScheduled = new Set();
  }

  /** 某个用户是否为机器人 */
  isBot(uid) {
    return !!this.lobby.db.getUser(uid)?.bot;
  }

  /**
   * 取一个当前空闲（不在任何牌桌上）的机器人账号；没有就新建一个。
   * 顺便把趣豆补足，保证机器人随时能入座德州桌。
   */
  pickBot() {
    const { db, userTable } = this.lobby;
    const bots = db.bots();
    let bot = bots.find((u) => !userTable.has(u.id));
    if (!bot) {
      const n = bots.length;
      const name = BOT_NAMES[n % BOT_NAMES.length] + (n >= BOT_NAMES.length ? Math.floor(n / BOT_NAMES.length) + 1 : '');
      bot = db.createUser({
        username: `#bot${String(n + 1).padStart(2, '0')}`, // # 开头，真人注册不了
        nickname: name,
        bot: true,
        avatar: BOT_AVATAR,
        coins: BOT_COINS,
        stats: {},
        createdAt: Date.now(),
      });
    }
    if (bot.coins < BOT_MIN_COINS) db.updateUser(bot.id, { coins: BOT_COINS });
    return bot;
  }

  /** 牌桌上的真人数量（不含机器人、不含中途离开的幽灵座位） */
  humanCount(table) {
    return table.seats.filter((s) => s && !s.left && !s.bot).length;
  }

  /** 取消某张牌桌上所有已安排的机器人行动 */
  cancel(table) {
    const m = this.pending.get(table.key);
    if (!m) return;
    for (const t of m.values()) this.clock.clearTimeout(t);
    this.pending.delete(table.key);
  }

  /**
   * 牌桌状态变化时由大厅调用。
   * 每次都先取消该桌已安排的行动，再根据最新状态重新安排，保证机器人不会用过期信息行动。
   */
  onTableChange(table) {
    this.cancel(table);
    const botSeats = table.seats
      .map((s, i) => (s && s.bot && !s.left ? i : -1))
      .filter((i) => i >= 0);
    // 要替它行动的座位：机器人 + 托管中的真人
    const driven = table.seats
      .map((s, i) => (isDriven(table, s) ? i : -1))
      .filter((i) => i >= 0);
    if (!driven.length) return;

    // 没有真人了：把机器人请走（延后执行，避免在牌桌自身的处理过程中再修改牌桌）
    if (botSeats.length && this.humanCount(table) === 0) {
      if (this.cleanupScheduled.has(table.key)) return;
      this.cleanupScheduled.add(table.key);
      this.clock.setTimeout(() => {
        this.cleanupScheduled.delete(table.key);
        if (this.humanCount(table) > 0) return;
        for (const s of table.seats.slice()) {
          if (s && s.bot && !s.left) this.lobby.leave(s.userId);
        }
      }, 0);
      return;
    }

    for (const seat of driven) {
      const uid = table.seats[seat].userId;
      if (!this.needsAction(table, seat, uid)) continue;
      const [lo, hi] = this.thinkMs;
      const delay = lo + Math.floor(this.rand() * (hi - lo));
      const timer = this.clock.setTimeout(() => {
        this.pending.get(table.key)?.delete(seat);
        this.act(table, uid);
      }, delay);
      if (!this.pending.has(table.key)) this.pending.set(table.key, new Map());
      this.pending.get(table.key).set(seat, timer);
    }
  }

  /** 判断座位上的机器人现在是否需要做点什么 */
  needsAction(table, seat, uid) {
    const s = table.seats[seat];
    if (!s || s.userId !== uid || !isDriven(table, s)) return false;
    // 需要准备的游戏：机器人等待阶段没准备就去准备（托管的真人不替他准备）
    if (table.phase === 'waiting') return !!s.bot && typeof table.ready === 'function' && !s.ready;
    switch (table.game) {
      case 'holdem':
        return table.turn === seat && ['preflop', 'flop', 'turn', 'river'].includes(table.phase);
      case 'guandan':
        if (table.phase === 'tribute') return !!table.tribute?.returns.some((r) => r.from === seat && !r.card);
        return table.phase === 'playing' && table.turn === seat;
      case 'shengji':
        if (table.phase === 'bidding') return !table.bidPassed.has(seat);
        if (table.phase === 'burying') return table.dealer === seat;
        return table.phase === 'playing' && table.turn === seat && !table.trickDone;
      case 'doukou':
        return table.phase === 'playing' && table.turn === seat;
      case 'doudizhu':
        return (table.phase === 'bidding' || table.phase === 'playing') && table.turn === seat;
      case 'niuniu':
        if (!table.players.includes(seat)) return false;
        if (table.phase === 'grab') return s.grab == null;
        return table.phase === 'bet' && table.banker !== seat && s.bet == null;
      case 'zhajinhua':
        return table.phase === 'playing' && table.turn === seat;
      case 'scmahjong':
        if (table.phase !== 'playing' || s.won) return false;
        if (table.step === 'swap') return !s.swapOut;
        if (table.step === 'que') return !s.que;
        if (table.step === 'discard') return table.turn === seat;
        return table.step === 'claim' && !!table.claims?.get(seat) && !table.claims.get(seat).choice;
      case 'gomoku':
      case 'xiangqi':
      case 'junqi':
      case 'go':
        return table.phase === 'playing' && table.turnSeat === seat;
      case 'mahjong':
      case 'hzmahjong':
        if (table.phase !== 'playing') return false;
        if (table.step === 'discard') return table.turn === seat;
        return table.step === 'claim' && !!table.claims?.get(seat) && !table.claims.get(seat).choice;
      default:
        return false;
    }
  }

  /**
   * 机器人执行一次行动：读取自己视角的最新状态 → 决策 → 通过大厅提交。
   * 如果决策出的操作被规则拒绝（理论上不会），退回到牌桌自带的托管逻辑。
   */
  act(table, uid) {
    const seat = table.seatOf(uid);
    if (seat < 0 || !this.needsAction(table, seat, uid)) return;
    const lobby = this.lobby;
    try {
      if (table.phase === 'waiting') {
        lobby.ready(uid);
        return;
      }
      const state = table.stateFor(uid);
      switch (table.game) {
        case 'holdem': {
          const res = lobby.act(uid, decideHoldem(state, this.rand));
          if (res?.error) lobby.act(uid, { type: state.legal?.canCheck ? 'check' : 'fold' });
          return;
        }
        case 'doukou': {
          const action = decideDoukou(state, this.rand);
          if (!action) return;
          const res = lobby.act(uid, action);
          if (res?.error) {
            // 兜底：能不出就不出，否则交给牌桌的托管逻辑出最小的牌
            if (state.lastPlay) lobby.act(uid, { type: 'pass' });
            else table.autoPlay(seat);
          }
          return;
        }
        case 'guandan': {
          const action = decideGuandan(state, this.rand);
          if (!action) return;
          const res = lobby.act(uid, action);
          if (res?.error && action.type !== 'return') {
            // 兜底：能不出就不出，否则交给牌桌的托管逻辑出最小的牌
            if (state.lastPlay) lobby.act(uid, { type: 'pass' });
            else table.autoPlay(seat);
          }
          return;
        }
        case 'shengji': {
          const action = decideShengji(state);
          if (!action) return;
          const res = lobby.act(uid, action);
          if (res?.error) table.autoAct(seat);
          return;
        }
        case 'doudizhu': {
          const action = decideDoudizhu(state, this.rand);
          if (!action) return;
          const res = lobby.act(uid, action);
          if (res?.error) table.autoAct(seat);
          return;
        }
        case 'niuniu': {
          const action = decideNiuniu(state, this.rand);
          if (!action) return;
          const res = lobby.act(uid, action);
          if (res?.error) lobby.act(uid, table.phase === 'grab' ? { type: 'grab', value: 0 } : { type: 'bet', value: 1 });
          return;
        }
        case 'zhajinhua': {
          const action = decideZhajinhua(state, this.rand);
          if (!action) return;
          const res = lobby.act(uid, action);
          if (res?.error) lobby.act(uid, { type: 'fold' });
          return;
        }
        case 'gomoku':
        case 'xiangqi':
        case 'junqi':
        case 'go': {
          const move = decideBoard(table.game, state, this.rand);
          const res = move ? lobby.act(uid, { type: 'move', move }) : { error: 'none' };
          if (res?.error) table.autoAct(seat);
          return;
        }
        case 'mahjong':
        case 'hzmahjong':
        case 'scmahjong': {
          const action = decideMahjong(state, this.rand);
          if (!action) return;
          const res = lobby.act(uid, action);
          if (res?.error) {
            if (table.step === 'discard') table.autoDiscard(seat);
            else if (table.step === 'swap' || table.step === 'que') table.restartTimer();
            else lobby.act(uid, { type: 'pass' });
          }
          return;
        }
        default:
      }
    } catch (e) {
      logger('bot').error('机器人行动出错', e);
    }
  }
}
