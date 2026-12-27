/**
 * @file 幸运7（一人一台，和平台对赌）
 *
 * 每台机器只有 1 个座位。玩家选押注后点“转动”：
 *   服务端扣除押注 → 随机决定三个转轴的停止位置 → 按赔付表算奖金 → 奖金加回钱包。
 * 结果完全由服务端决定（前端只负责播放转动动画），玩家无法作弊。
 * 两次转动之间至少间隔 spinCooldownMs，只用来防刷（脚本连发）。前端每次转动的动画要 1.25 秒以上，正常点不到这么快；
 * 间隔不能定得接近动画时长：网络一抖，上一次请求晚到、这一次早到，服务端看到的间隔会比前端实际的短。
 * 赔付表与返还率见 shared/slots-rules.js。
 */
import { BaseTable } from './base-table.js';
import { SLOT_BETS, SLOT_REELS, slotGrid, slotEvaluate } from '../../../shared/slots-rules.js';

export const SLOTS_CONFIG = {
  spinCooldownMs: 600, // 两次转动的最短间隔（毫秒，防刷用，比前端动画短得多，见上）
  historySize: 12, // 记录最近几次转动
  bets: SLOT_BETS, // 可选押注档位（每档都必须能被 5 条线整除）
};

export class SlotsTable extends BaseTable {
  constructor(opts) {
    super({ ...opts, game: 'slots', maxSeats: 1 });
    this.cfg = { ...SLOTS_CONFIG, ...(opts.config || {}) };
    this.rand = opts.rand || Math.random;
    this.phase = 'idle';
    this.reset();
  }

  /** 换人时清空记录 */
  reset() {
    this.stops = [0, 0, 0].map(() => Math.floor(this.rand() * SLOT_REELS[0].length));
    this.last = null; // 最近一次转动 { spinNo, bet, grid, wins, total }
    this.spinNo = 0;
    this.lastSpinAt = -Infinity;
    this.session = { spins: 0, bet: 0, won: 0, biggest: 0 }; // 本次入座以来的统计
    this.history = [];
  }

  sit(user, seatIdx) {
    if (this.seatOf(user.id) >= 0) return { error: '你已经在这台机器上' };
    if (this.seats[0]) return { error: '这台机器有人在玩' };
    if (seatIdx != null && Number(seatIdx) !== 0) return { error: '座位不存在' };
    this.reset();
    this.seats[0] = { userId: user.id, name: user.nickname, avatar: user.avatar, online: true, bot: false };
    this.changed();
    return { ok: true, seat: 0 };
  }

  leave(userId) {
    if (this.seatOf(userId) < 0) return { error: '不在这台机器上' };
    this.seats[0] = null;
    this.changed();
    return { ok: true };
  }

  /** 掉线直接离开（每次转动都是即时结算，没有未完成的局） */
  setOnline(userId, online) {
    if (this.seatOf(userId) < 0) return false;
    if (!online) { this.leave(userId); return false; }
    this.seats[0].online = true;
    this.changed();
    return true;
  }

  /**
   * 玩家操作：{type:'spin', bet}
   */
  act(userId, action) {
    if (this.seatOf(userId) < 0) return { error: '你不在这台机器上' };
    if (action.type !== 'spin') return { error: '未知操作' };
    const bet = Number(action.bet);
    if (!this.cfg.bets.includes(bet)) return { error: '押注金额无效' };
    const now = this.clock.now();
    if (now - this.lastSpinAt < this.cfg.spinCooldownMs) return { error: '转得太快了，等转轴停下来' };
    this.started([userId]); // 通知大厅开局
    if (this.wallet.balance(userId) < bet) return { error: `${this.currency}不足` };

    this.wallet.take(userId, bet);
    this.lastSpinAt = now;
    this.stops = SLOT_REELS.map((reel) => Math.floor(this.rand() * reel.length));
    const grid = slotGrid(this.stops);
    const { wins, total } = slotEvaluate(grid, bet);
    if (total) this.wallet.give(userId, total);
    this.wallet.stat(userId, 'slots', total > bet, undefined, bet); // VIP 流水按押注额

    this.spinNo++;
    this.last = { spinNo: this.spinNo, bet, stops: this.stops, grid, wins, total };
    this.session.spins++;
    this.session.bet += bet;
    this.session.won += total;
    this.session.biggest = Math.max(this.session.biggest, total);
    this.history.unshift({ spinNo: this.spinNo, bet, total });
    this.history.length = Math.min(this.history.length, this.cfg.historySize);
    if (total >= bet * 50) this.system(`${this.seats[0].name} 中了大奖：${this.money(total)}！`);
    this.changed();
    return { ok: true, total };
  }

  stateFor(userId) {
    return {
      game: 'slots',
      id: this.id,
      phase: 'idle',
      mySeat: this.seatOf(userId),
      seats: this.seats.map((s) => s && { userId: s.userId, name: s.name, avatar: s.avatar, online: s.online, bot: false }),
      stops: this.stops,
      grid: slotGrid(this.stops),
      last: this.last,
      session: this.session,
      history: this.history,
      bets: this.cfg.bets,
      cooldownMs: this.cfg.spinCooldownMs,
    };
  }
}
