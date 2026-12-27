/**
 * @file 棋类牌桌（两人对弈）：五子棋、象棋、军棋（翻棋）、围棋共用
 *
 * 具体规则在 shared/*-rules.js（接口一致：newGame / play / legalMoves / viewFor，见 gomoku-rules.js 的说明），
 * 这里只管与玩法无关的部分：
 *
 *   waiting（两人都准备）
 *      │ startGame()：第一局 1 号位先走，之后每局交换先后手
 *      ▼
 *   playing（轮流走；每步有步时，超时判负；可以认输、求和）
 *      │ 规则判出胜负 / 和棋、认输、超时、对方离开
 *      ▼
 *   gameEnd（结算画面：离开牌局 / 进入下一局）
 *
 * 结算：赢家从输家那里拿 stake（默认 100）趣豆（输家余额不够时有多少拿多少），和棋不结算。
 * 对局中离开算认输。有机器人时（人机对战）不结算，见 BaseTable.practice。
 */
import { BaseTable } from './base-table.js';
import * as gomoku from '../../../shared/gomoku-rules.js';
import * as xiangqi from '../../../shared/xiangqi-rules.js';
import * as junqi from '../../../shared/junqi-rules.js';
import * as goRules from '../../../shared/go-rules.js';

/** 默认配置 */
export const BOARD_CONFIG = {
  stake: 100, // 每局输赢的趣豆
  turnMs: 60000, // 每步时限，超时判负
  gameEndMs: 5000, // 结算画面上“进入下一局”的倒计时
};

export class BoardTable extends BaseTable {
  /**
   * @param {object} opts 见 BaseTable；另外：
   * @param {string} opts.game 游戏标识
   * @param {object} opts.rules 规则模块
   * @param {string[]} opts.sides 先手、后手的名称（如 ['黑方', '白方']）
   * @param {object} [opts.config] 覆盖 BOARD_CONFIG
   * @param {() => number} [opts.rand]
   */
  constructor(opts) {
    super({ ...opts, maxSeats: 2 });
    this.rules = opts.rules;
    this.sideNames = opts.sides;
    this.cfg = { ...BOARD_CONFIG, ...(opts.defaults || {}), ...(opts.config || {}) };
    this.rand = opts.rand || Math.random;
    this.gameNo = 0;
    this.firstSeat = 0; // 先手方坐在哪个座位（每局交换）
    this.phase = 'waiting'; // waiting | playing | gameEnd
    this.state = null; // 规则模块的对局状态
    this.drawOffer = null; // 提出和棋的座位
    this.result = null;
  }

  isPlaying() {
    return this.phase === 'playing';
  }

  /** 座位 i 执哪一方（0 先手 / 1 后手） */
  sideOf(i) {
    return i === this.firstSeat ? 0 : 1;
  }

  /** 当前该哪个座位走 */
  get turnSeat() {
    if (!this.state || this.phase !== 'playing') return -1;
    return this.state.turn === 0 ? this.firstSeat : 1 - this.firstSeat;
  }

  // ======================================================================
  // 座位
  // ======================================================================

  sit(user, seatIdx) {
    if (this.seatOf(user.id) >= 0) return { error: '你已在本桌' };
    if (this.phase === 'playing') return { error: '本桌正在对局' };
    if (seatIdx == null) seatIdx = this.seats.findIndex((s) => !s);
    if (seatIdx < 0 || seatIdx >= 2 || this.seats[seatIdx]) return { error: '座位已被占用' };
    this.seats[seatIdx] = { userId: user.id, name: user.nickname, avatar: user.avatar, online: true, bot: !!user.bot, ready: false };
    this.system(`${user.nickname} 入座`);
    this.changed();
    return { ok: true, seat: seatIdx };
  }

  /** 离开：对局中离开算认输 */
  leave(userId) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '不在本桌' };
    const s = this.seats[i];
    if (this.phase === 'playing' && !this.dismissing) this.finish(1 - i, `${s.name} 离开，判负`); // 后台解散不判负
    else this.system(`${s.name} 离开`);
    this.seats[i] = null;
    this.backToWaiting();
    this.changed();
    return { ok: true };
  }

  /** 回到等待：掉线的人移出，其余人取消准备 */
  backToWaiting() {
    this.clearTimer();
    this.next = null;
    this.phase = 'waiting';
    this.state = null;
    this.drawOffer = null;
    for (let i = 0; i < 2; i++) {
      const s = this.seats[i];
      if (!s) continue;
      if (!s.online) { this.seats[i] = null; this.onRemoved?.(s.userId, this); continue; }
      s.ready = false;
    }
  }

  /** 上线 / 掉线：不在对局中掉线直接离开；对局中掉线保留座位，由机器人管理器自动托管代下，重连后恢复手动 */
  setOnline(userId, online) {
    const i = this.seatOf(userId);
    if (i < 0) return false;
    this.seats[i].online = online;
    if (!online && this.phase !== 'playing') {
      this.leave(userId);
      return false;
    }
    if (!online && this.seats.every((x) => !x || !x.online || x.bot)) {
      this.system('所有玩家已离线，本局作废');
      this.backToWaiting();
      this.changed();
      return false;
    }
    this.changed();
    return true;
  }

  /** 准备 / 取消准备；两人都准备好开局。结算画面上则是“进入下一局” */
  ready(userId) {
    if (this.nextOpen) return this.voteNext(userId);
    const i = this.seatOf(userId);
    if (i < 0 || this.phase !== 'waiting') return { error: '当前不能准备' };
    this.seats[i].ready = !this.seats[i].ready;
    if (this.seats.every((s) => s && s.ready)) this.startGame();
    this.changed();
    return { ok: true };
  }

  // ======================================================================
  // 对局
  // ======================================================================

  startGame() {
    this.started(this.seats.map((s) => s.userId)); // 通知大厅开局
    if (this.gameNo > 0) this.firstSeat = 1 - this.firstSeat; // 每局交换先后手
    this.gameNo++;
    this.phase = 'playing';
    this.state = this.rules.newGame(this.rand);
    this.drawOffer = null;
    this.result = null;
    for (const s of this.seats) s.ready = true;
    this.system(`第 ${this.gameNo} 局开始，${this.seats[this.firstSeat].name}（${this.sideNames[0]}）先走`);
    this.startTurnTimer();
    this.changed();
  }

  /** 每步倒计时，超时判负 */
  startTurnTimer() {
    const seat = this.turnSeat;
    if (seat < 0) return;
    this.setTimer(this.cfg.turnMs, () => {
      if (this.phase !== 'playing' || this.turnSeat !== seat) return;
      this.finish(1 - seat, `${this.seats[seat].name} 超时，判负`);
    });
  }

  /**
   * 玩家操作：
   *   { type:'move', move }  走一步（move 的格式见各规则模块）
   *   { type:'resign' }      认输
   *   { type:'draw' }        提出和棋 / 同意对方提出的和棋
   */
  act(userId, action) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '你不在本桌' };
    if (this.phase !== 'playing') return { error: '对局还没开始' };
    switch (action?.type) {
      case 'move': {
        if (this.turnSeat !== i) return { error: '还没轮到你' };
        const r = this.rules.play(this.state, action.move);
        if (r.error) return { error: r.error };
        this.state = r.state;
        this.lastInfo = r.info;
        if (this.drawOffer !== null && this.drawOffer !== i) this.drawOffer = null; // 走棋视为拒绝和棋
        if (this.state.over) {
          const w = this.state.over.winner;
          this.finish(w === null ? null : (w === 0 ? this.firstSeat : 1 - this.firstSeat), this.state.over.reason);
        } else {
          this.startTurnTimer();
        }
        this.changed();
        return { ok: true };
      }
      case 'resign':
        this.finish(1 - i, `${this.seats[i].name} 认输`);
        this.changed();
        return { ok: true };
      case 'draw':
        if (this.drawOffer === 1 - i) {
          this.finish(null, '双方同意和棋');
        } else {
          if (this.drawOffer === i) return { error: '已经提出过和棋，等对方回应' };
          this.drawOffer = i;
          this.system(`${this.seats[i].name} 提出和棋`);
        }
        this.changed();
        return { ok: true };
      default:
        return { error: '未知操作' };
    }
  }

  /**
   * 托管 / 机器人出错时兜底：随机走一步合法的（围棋不填自己的眼，没地方下就停一手）。
   * @param {number} seat
   */
  autoAct(seat) {
    if (this.turnSeat !== seat) return;
    const s = this.seats[seat];
    let moves = this.rules.legalMoves(this.state);
    if (this.game === 'go') moves = moves.filter((m) => !goRules.isEye(this.state.board, m.y * goRules.GO_SIZE + m.x, this.state.turn));
    if (moves.length) this.act(s.userId, { type: 'move', move: moves[Math.floor(this.rand() * moves.length)] });
    else this.act(s.userId, { type: 'move', move: { pass: true } });
  }

  /**
   * 一局结束：结算、记战绩、显示结算画面。
   * @param {number|null} winSeat 赢家座位，和棋为 null
   * @param {string} reason
   */
  finish(winSeat, reason) {
    if (this.phase !== 'playing') return;
    this.clearTimer();
    this.phase = 'gameEnd';
    this.drawOffer = null;
    const delta = [0, 0];
    if (winSeat !== null && this.seats[winSeat] && this.seats[1 - winSeat]) {
      const win = this.seats[winSeat];
      const lose = this.seats[1 - winSeat];
      const n = Math.min(this.cfg.stake, this.wallet.balance(lose.userId));
      if (n > 0) {
        this.wallet.take(lose.userId, n);
        this.wallet.give(win.userId, n);
      }
      delta[winSeat] = this.practice ? 0 : n;
      delta[1 - winSeat] = this.practice ? 0 : -n;
    }
    this.seats.forEach((s, i) => { if (s) this.wallet.stat(s.userId, this.game, winSeat === i); });
    this.result = { winSeat, reason, delta, firstSeat: this.firstSeat };
    this.system(winSeat === null
      ? `和棋（${reason}）`
      : `${this.seats[winSeat]?.name}（${this.sideNames[this.sideOf(winSeat)]}）获胜：${reason}${delta[winSeat] ? `，赢 ${this.money(delta[winSeat])}` : ''}`);
    this.waitNext(() => {
      if (this.seats.every((s) => s && s.online)) this.startGame();
      else this.backToWaiting();
    }, this.cfg.gameEndMs);
  }

  // ======================================================================
  // 视图
  // ======================================================================

  stateFor(userId) {
    const me = this.seatOf(userId);
    const mySide = me >= 0 ? this.sideOf(me) : 0;
    return {
      game: this.game,
      id: this.id,
      phase: this.phase,
      gameNo: this.gameNo,
      mySeat: me,
      mySide,
      firstSeat: this.firstSeat,
      turn: this.turnSeat,
      deadline: this.deadline,
      turnMs: this.cfg.turnMs,
      stake: this.cfg.stake,
      sides: this.sideNames,
      next: this.nextView(),
      drawOffer: this.drawOffer,
      seats: this.seats.map((s, i) => s && {
        userId: s.userId, name: s.name, avatar: s.avatar, online: s.online, ready: s.ready, bot: s.bot, side: this.sideOf(i),
      }),
      board: this.state ? this.rules.viewFor(this.state, mySide) : null,
      result: this.result,
    };
  }
}

/** 五子棋：15 路，每步 30 秒 */
export class GomokuTable extends BoardTable {
  constructor(opts) {
    super({ ...opts, game: 'gomoku', rules: gomoku, sides: gomoku.GOMOKU_SIDES, defaults: { turnMs: 30000 } });
  }
}

/** 象棋：每步 60 秒 */
export class XiangqiTable extends BoardTable {
  constructor(opts) {
    super({ ...opts, game: 'xiangqi', rules: xiangqi, sides: xiangqi.XIANGQI_SIDES, defaults: { turnMs: 60000 } });
  }
}

/**
 * 军棋（翻棋）：每步 30 秒。先手 / 后手的颜色要等第一次翻棋才知道，所以座位名称用“先手 / 后手”。
 */
export class JunqiTable extends BoardTable {
  constructor(opts) {
    super({ ...opts, game: 'junqi', rules: junqi, sides: ['先手', '后手'], defaults: { turnMs: 30000 } });
  }
}

/** 围棋：19 路，每步 60 秒 */
export class GoTable extends BoardTable {
  constructor(opts) {
    super({ ...opts, game: 'go', rules: goRules, sides: goRules.GO_SIDES, defaults: { turnMs: 60000 } });
  }
}
