/**
 * @file 人数不固定、准备后开局的牌桌基类（牛牛、炸金花）
 *
 * 2~6 人，凑齐 2 人就能玩：
 *
 *   waiting：入座后点“准备”。在座的都准备了 → 1 秒后开局；
 *            至少 2 人准备、还有人没准备 → 10 秒后只带已准备的人开局（没准备的这局旁观）
 *      │
 *      ▼
 *   一局进行中（阶段由子类定义）：不能入座；中途离开由子类处理（onLeaveMidHand：牛牛照常结算，炸金花算弃牌）
 *      │
 *      ▼
 *   handEnd：结算画面。等大家点“进入下一局”（BaseTable.waitNext），然后在座、在线的人全部参加下一局；
 *            不足 2 人就回到等待。结算画面上可以入座，下一局一起玩。
 *
 * 子类需要实现：
 *   seatExtra()           座位上的游戏字段（每局开始时也用它重置）
 *   startHand(seats)      开一局（seats：参加的座位号）；里面调用 this.started(uids) 通知大厅开局
 *   onLeaveMidHand(i)     本局参加者中途离开（座位已标记 left，下一局开始前清掉）
 *   isPlaying()           是否在一局中
 */
import { BaseTable } from './base-table.js';

export class RoundTable extends BaseTable {
  constructor(opts) {
    super(opts);
    this.phase = 'waiting';
    this.handNo = 0;
    /** 参加本局的座位号 */
    this.players = [];
    this.startDelayMs = opts.startDelayMs ?? 1000;
    this.readyWaitMs = opts.readyWaitMs ?? 10000;
  }

  /** 中途离开的“幽灵座位”不算 */
  seatOf(userId) {
    return this.seats.findIndex((s) => s && s.userId === userId && !s.left);
  }

  /** 某座位是否参加本局 */
  inHand(i) {
    return this.isPlaying() && this.players.includes(i);
  }

  // ======================================================================
  // 座位
  // ======================================================================

  sit(user, seatIdx) {
    if (this.seatOf(user.id) >= 0) return { error: '你已在本桌' };
    if (this.isPlaying()) return { error: '本局进行中，请等这局结束' };
    if (seatIdx == null) seatIdx = this.seats.findIndex((s) => !s);
    if (seatIdx < 0 || seatIdx >= this.maxSeats || this.seats[seatIdx]) return { error: '座位已被占用' };
    this.seats[seatIdx] = {
      userId: user.id, name: user.nickname, avatar: user.avatar, online: true, bot: !!user.bot, left: false,
      ready: false, ...this.seatExtra(),
    };
    this.system(`${user.nickname} 入座`);
    this.checkStart();
    this.changed();
    return { ok: true, seat: seatIdx };
  }

  leave(userId) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '不在本桌' };
    const s = this.seats[i];
    if (this.inHand(i)) {
      s.left = true; // 本局照常进行（牛牛自动下注、炸金花算弃牌），结束后清掉
      this.onLeaveMidHand(i);
    } else {
      this.seats[i] = null;
      this.system(`${s.name} 离开`);
      if (this.phase === 'waiting') this.checkStart();
    }
    this.changed();
    return { ok: true };
  }

  /** 掉线：不在本局中直接离开；在本局中先留着（轮到他时超时自动处理） */
  setOnline(userId, online) {
    const i = this.seatOf(userId);
    if (i < 0) return false;
    this.seats[i].online = online;
    if (!online && !this.inHand(i)) {
      this.leave(userId);
      return false;
    }
    this.onOnlineChange?.(i);
    this.changed();
    return true;
  }

  /** 准备 / 取消准备；结算画面上是“进入下一局” */
  ready(userId) {
    if (this.nextOpen) return this.voteNext(userId);
    const i = this.seatOf(userId);
    if (i < 0 || this.phase !== 'waiting') return { error: '当前不能准备' };
    this.seats[i].ready = !this.seats[i].ready;
    this.checkStart();
    this.changed();
    return { ok: true };
  }

  /** 等待阶段：看看够不够开局，安排开局计时器 */
  checkStart() {
    if (this.phase !== 'waiting') return;
    const seated = this.seats.filter((s) => s && !s.left);
    const ready = seated.filter((s) => s.ready);
    if (ready.length < 2) { this.clearTimer(); return; }
    if (ready.length === seated.length) this.setTimer(this.startDelayMs, () => this.beginHand());
    else if (!this.timer) this.setTimer(this.readyWaitMs, () => this.beginHand());
  }

  /** 开局：已准备、在线的人参加 */
  beginHand() {
    const seats = [];
    this.seats.forEach((s, i) => { if (s && !s.left && s.ready && s.online && this.canPlay(i)) seats.push(i); });
    if (seats.length < 2) { this.checkStart(); this.changed(); return; }
    this.handNo++;
    this.players = seats;
    for (const s of this.seats) if (s) Object.assign(s, this.seatExtra());
    this.startHand(seats);
    this.changed();
  }

  /** 这个座位能不能参加下一局（炸金花：趣豆不够最低要求的旁观） */
  canPlay() {
    return true;
  }

  /**
   * 子类结算完调用：进入结算画面，清掉中途离开的座位，等大家进入下一局。
   * @param {number} ms 结算画面倒计时
   */
  finishHand(ms) {
    this.clearTimer();
    this.phase = 'handEnd';
    this.seats.forEach((s, i) => { if (s?.left) this.seats[i] = null; });
    this.waitNext(() => {
      // 掉线的请出去，其余在座的人都参加下一局
      this.seats.forEach((s, i) => {
        if (s && !s.online) { this.seats[i] = null; this.onRemoved?.(s.userId, this); }
      });
      const n = this.seats.filter(Boolean).length;
      if (n >= 2) {
        for (const s of this.seats) if (s) s.ready = true;
        this.phase = 'waiting';
        this.beginHand();
      } else {
        this.backToWaiting();
      }
    }, ms);
  }

  /** 回到等待：清空牌局，所有人取消准备 */
  backToWaiting() {
    this.clearTimer();
    this.phase = 'waiting';
    this.players = [];
    this.seats.forEach((s, i) => {
      if (!s) return;
      if (s.left) { this.seats[i] = null; return; }
      if (!s.online) { this.seats[i] = null; this.onRemoved?.(s.userId, this); return; }
      Object.assign(s, { ready: false, ...this.seatExtra() });
    });
    this.resetHand?.();
  }
}
