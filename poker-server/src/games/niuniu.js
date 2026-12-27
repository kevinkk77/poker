/**
 * @file 牛牛牌桌（看牌抢庄）
 *
 * 2~6 人，一副牌去掉大小王，每人 5 张。准备 / 开局 / 结算画面见 round-table.js。
 *
 *   grab：每人先看自己的 4 张，同时选抢庄倍数（不抢 / 1~4 倍，15 秒）。倍数最高的当庄，一样高随机；
 *         都不抢就在所有人里随机一个按 1 倍当庄。超时算不抢。
 *   bet： 闲家同时选下注倍数（1~5 倍，15 秒），超时按 1 倍。
 *   handEnd：发第 5 张，全部亮牌，每个闲家和庄家比牌型：
 *         输赢 = 底分 × 庄家抢庄倍数 × 闲家下注倍数 × 赢家牌型倍数（见 shared/niuniu-rules.js）
 *
 * 结算：先收输家的（余额不足有多少收多少），庄家再赔赢家；庄家不够赔时按比例赔，不会凭空多出趣豆。
 * 中途离开：本局照常进行（没选的按不抢、1 倍处理），照常结算。
 */
import { RoundTable } from './round-table.js';
import { makeDecks, shuffle } from '../../../shared/cards.js';
import { NN_GRAB, NN_BET, nnEvaluate, nnAmount } from '../../../shared/niuniu-rules.js';

/** 默认配置 */
export const NIUNIU_CONFIG = {
  maxSeats: 6,
  baseCoins: 20, // 底分
  grabMs: 15000, // 抢庄时限
  betMs: 15000, // 下注时限
  handEndMs: 8000, // 结算画面（含翻牌动画）“进入下一局”的倒计时
};

export class NiuniuTable extends RoundTable {
  constructor(opts) {
    const cfg = { ...NIUNIU_CONFIG, ...(opts.config || {}) };
    super({ ...opts, game: 'niuniu', maxSeats: cfg.maxSeats });
    this.cfg = cfg;
    this.rand = opts.rand || Math.random;
    this.resetHand();
  }

  resetHand() {
    this.banker = -1;
    this.bankerGrab = 0; // 庄家的抢庄倍数（都不抢时为 1）
    this.result = null;
  }

  seatExtra() {
    return { hand: [], grab: null, bet: null, eval: null };
  }

  isPlaying() {
    return this.phase === 'grab' || this.phase === 'bet';
  }

  // ======================================================================
  // 流程
  // ======================================================================

  startHand(seats) {
    this.resetHand();
    this.started(seats.map((i) => this.seats[i].userId)); // 通知大厅开局
    const deck = shuffle(makeDecks(1), this.rand);
    seats.forEach((i, k) => { this.seats[i].hand = deck.slice(k * 5, k * 5 + 5); });
    this.phase = 'grab';
    this.system(`第 ${this.handNo} 局开始，看牌抢庄`);
    this.setTimer(this.cfg.grabMs, () => this.endGrab());
  }

  /**
   * 玩家操作：
   *   {type:'grab', value}  抢庄倍数（0 = 不抢）
   *   {type:'bet', value}   下注倍数
   */
  act(userId, action) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '你不在本桌' };
    if (!this.inHand(i)) return { error: '你没有参加这一局' };
    const s = this.seats[i];
    const v = Number(action.value);
    if (action.type === 'grab') {
      if (this.phase !== 'grab') return { error: '现在不是抢庄阶段' };
      if (s.grab != null) return { error: '你已经选过了' };
      if (!NN_GRAB.includes(v)) return { error: '抢庄倍数不对' };
      s.grab = v;
      if (this.players.every((p) => this.seats[p].grab != null)) this.endGrab();
      else this.changed();
      return { ok: true };
    }
    if (action.type === 'bet') {
      if (this.phase !== 'bet') return { error: '现在不是下注阶段' };
      if (i === this.banker) return { error: '庄家不用下注' };
      if (s.bet != null) return { error: '你已经下过注了' };
      if (!NN_BET.includes(v)) return { error: '下注倍数不对' };
      s.bet = v;
      if (this.players.every((p) => p === this.banker || this.seats[p].bet != null)) this.reveal();
      else this.changed();
      return { ok: true };
    }
    return { error: '未知操作' };
  }

  /** 中途离开：没选的按默认处理，本局照常结算 */
  onLeaveMidHand(i) {
    const s = this.seats[i];
    this.system(`${s.name} 离开，本局照常结算`);
    if (this.phase === 'grab' && s.grab == null) {
      s.grab = 0;
      if (this.players.every((p) => this.seats[p].grab != null)) this.endGrab();
    } else if (this.phase === 'bet' && i !== this.banker && s.bet == null) {
      s.bet = 1;
      if (this.players.every((p) => p === this.banker || this.seats[p].bet != null)) this.reveal();
    }
  }

  /** 抢庄结束：定庄家，进入下注 */
  endGrab() {
    if (this.phase !== 'grab') return;
    this.clearTimer();
    for (const p of this.players) this.seats[p].grab ??= 0;
    const max = Math.max(...this.players.map((p) => this.seats[p].grab));
    const cands = this.players.filter((p) => this.seats[p].grab === max);
    this.banker = cands[Math.floor(this.rand() * cands.length)];
    this.bankerGrab = Math.max(1, max);
    this.phase = 'bet';
    this.system(`${this.seats[this.banker].name} ${max ? `抢庄 ${max} 倍` : '（都不抢，随机）'}当庄`);
    this.setTimer(this.cfg.betMs, () => this.reveal());
    this.changed();
  }

  /** 下注结束：亮牌、结算 */
  reveal() {
    if (this.phase !== 'bet') return;
    this.clearTimer();
    const B = this.banker;
    const bs = this.seats[B];
    for (const p of this.players) {
      const s = this.seats[p];
      s.eval = nnEvaluate(s.hand);
      if (p !== B) s.bet ??= 1;
    }
    // 先算应付，再收输家的、赔赢家的
    const delta = {};
    let bankerIn = 0;
    const owed = []; // [座位, 应得]
    for (const p of this.players) {
      if (p === B) continue;
      const s = this.seats[p];
      const amt = nnAmount(this.cfg.baseCoins, this.bankerGrab, s.bet, s.eval, bs.eval);
      if (amt < 0) {
        const pay = this.practice ? -amt : Math.min(-amt, this.wallet.balance(s.userId));
        if (pay > 0) this.wallet.take(s.userId, pay);
        bankerIn += pay;
        delta[p] = -pay;
      } else {
        owed.push([p, amt]);
      }
    }
    if (bankerIn > 0) this.wallet.give(bs.userId, bankerIn);
    const want = owed.reduce((a, [, n]) => a + n, 0);
    const have = this.practice ? want : this.wallet.balance(bs.userId);
    const ratio = want > have ? have / want : 1;
    let bankerOut = 0;
    for (const [p, n] of owed) {
      const pay = Math.floor(n * ratio);
      if (pay > 0) {
        this.wallet.take(bs.userId, pay);
        this.wallet.give(this.seats[p].userId, pay);
      }
      bankerOut += pay;
      delta[p] = pay;
    }
    delta[B] = bankerIn - bankerOut;
    for (const p of this.players) this.wallet.stat(this.seats[p].userId, 'niuniu', delta[p] > 0);
    this.result = { delta, short: ratio < 1 };
    this.system(`第 ${this.handNo} 局：庄家 ${bs.name}（${bs.eval.name}）${delta[B] >= 0 ? '赢' : '输'} ${this.money(Math.abs(delta[B]))}`);
    this.finishHand(this.cfg.handEndMs);
    this.changed();
  }

  // ======================================================================
  // 视图
  // ======================================================================

  /**
   * 玩家视角：抢庄、下注时只能看到自己的前 4 张；亮牌后能看到所有人的牌和牌型。
   * 别人选了什么倍数在亮牌前也公开（抢庄、下注都是明着选的），但没选完时只显示“已选”。
   */
  stateFor(userId) {
    const me = this.seatOf(userId);
    const shown = this.phase === 'handEnd' && !!this.result;
    const mine = me >= 0 ? this.seats[me] : null;
    const myIn = me >= 0 && this.players.includes(me) && this.phase !== 'waiting';
    return {
      game: 'niuniu',
      id: this.id,
      phase: this.phase,
      handNo: this.handNo,
      mySeat: me,
      deadline: this.deadline,
      next: this.nextView(),
      config: { base: this.cfg.baseCoins, grab: NN_GRAB, bet: NN_BET, grabMs: this.cfg.grabMs, betMs: this.cfg.betMs },
      banker: this.banker,
      bankerGrab: this.bankerGrab,
      players: this.phase === 'waiting' ? [] : this.players,
      seats: this.seats.map((s, i) => s && !s.left ? {
        userId: s.userId, name: s.name, avatar: s.avatar, online: s.online, bot: s.bot, ready: s.ready,
        inHand: this.phase !== 'waiting' && this.players.includes(i),
        grab: s.grab, bet: s.bet,
        cards: shown && this.players.includes(i) ? s.hand : null,
        eval: shown && s.eval ? { name: s.eval.name, mult: s.eval.mult, pick: s.eval.pick, type: s.eval.type } : null,
        delta: shown ? this.result.delta[i] ?? null : null,
      } : null),
      // 我的牌：亮牌前只给 4 张
      hand: myIn && mine ? (shown ? mine.hand : mine.hand.slice(0, 4)) : [],
      result: shown ? this.result : null,
    };
  }
}
