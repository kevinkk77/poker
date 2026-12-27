/**
 * @file 21 点牌桌（玩家对庄家，系统坐庄）
 *
 * 最多 5 人同桌，各自和庄家比。只要桌上有真人就循环进行：
 *
 *   betting（下注倒计时）
 *     → 发牌：每位下注的玩家 2 张，庄家 1 张明牌
 *     → insurance（庄家明牌是 A 时，询问是否买保险）
 *     → playing（按座位顺序，每人依次操作自己的每一手牌：要牌/停牌/加倍/分牌）
 *     → dealer（庄家补第二张，再按规则要牌到 17 点以上）
 *     → result（结算展示）→ betting …
 *
 * 下注、加倍、分牌、保险的趣豆都在操作时立即扣除；结算时返还（含本金）。
 * 规则细节见 shared/blackjack-rules.js。
 */
import { BaseTable } from './base-table.js';
import { makeDecks, shuffle } from '../../../shared/cards.js';
import {
  BJ_MIN_BET, BJ_MAX_BET, BJ_MAX_HANDS, bjValue, isBlackjack, canSplitCards, dealerShouldHit,
} from '../../../shared/blackjack-rules.js';

/** 默认配置 */
export const BLACKJACK_CONFIG = {
  maxSeats: 5,
  betMs: 12000, // 下注时间
  insuranceMs: 8000, // 保险决定时间
  turnMs: 15000, // 每手牌的操作时间
  offlineTurnMs: 1500, // 掉线时自动停牌
  dealerMs: 900, // 庄家每张牌的间隔
  resultMs: 6000, // 结算展示时间
  decks: 6,
  minBet: BJ_MIN_BET, // 最低下注
  maxBet: BJ_MAX_BET, // 最高下注
};

export class BlackjackTable extends BaseTable {
  constructor(opts) {
    const cfg = { ...BLACKJACK_CONFIG, ...(opts.config || {}) };
    super({ ...opts, game: 'blackjack', maxSeats: cfg.maxSeats });
    this.cfg = cfg;
    this.rand = opts.rand || Math.random;
    this.phase = 'waiting'; // waiting | betting | insurance | playing | dealer | result
    this.roundNo = 0;
    this.shoe = shuffle(makeDecks(cfg.decks), this.rand);
    this.dealer = []; // 庄家的牌
    this.turn = null; // 当前操作的 { seat, hand }
  }

  isPlaying() {
    return ['insurance', 'playing', 'dealer'].includes(this.phase);
  }

  seatOf(userId) {
    return this.seats.findIndex((s) => s && s.userId === userId && !s.left);
  }

  humans() {
    return this.seats.filter((s) => s && !s.left && !s.bot && s.online).length;
  }

  /** 从牌靴取一张；不够时换新牌靴 */
  draw() {
    if (!this.shoe.length) this.shoe = shuffle(makeDecks(this.cfg.decks), this.rand);
    return this.shoe.pop();
  }

  /** 本局参与的座位（已下注、已发牌） */
  inRound(s) {
    return s && s.hands.length > 0;
  }

  // ======================================================================
  // 座位
  // ======================================================================

  sit(user, seatIdx) {
    if (this.seatOf(user.id) >= 0) return { error: '你已在本桌' };
    if (seatIdx == null) seatIdx = this.seats.findIndex((s) => !s);
    if (seatIdx < 0 || seatIdx >= this.maxSeats || this.seats[seatIdx]) return { error: '座位已被占用' };
    this.seats[seatIdx] = {
      userId: user.id, name: user.nickname, avatar: user.avatar, online: true, bot: !!user.bot, left: false,
      bet: 0, // 下注阶段的下注额
      lastBet: 0, // 上一局的下注（“重复下注”用）
      hands: [], // 本局的手牌：{ cards, bet, doubled, done, fromSplit, splitAces }
      insurance: 0, // 保险金额
      insuranceDecided: false,
      win: null, // 上一局净输赢
    };
    this.system(`${user.nickname} 入座`);
    if (this.phase === 'waiting' && this.humans() > 0) this.startBetting();
    this.changed();
    return { ok: true, seat: seatIdx };
  }

  /**
   * 离桌：下注阶段离开退回下注；牌局中离开，剩下的手牌自动停牌，照常结算，座位保留到本局结束。
   */
  leave(userId) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '不在本桌' };
    const s = this.seats[i];
    this.system(`${s.name} 离开`);
    if (this.phase === 'betting' && s.bet) {
      this.wallet.give(userId, s.bet);
      s.bet = 0;
    }
    if (this.isPlaying() && this.inRound(s)) {
      s.left = true;
      s.insuranceDecided = true;
      for (const h of s.hands) h.done = true;
      if (this.phase === 'insurance') this.maybeEndInsurance();
      else if (this.phase === 'playing' && this.turn?.seat === i) this.nextTurn();
    } else {
      this.seats[i] = null;
    }
    this.stopIfEmpty();
    this.changed();
    return { ok: true };
  }

  setOnline(userId, online) {
    const i = this.seatOf(userId);
    if (i < 0) return false;
    const s = this.seats[i];
    s.online = online;
    if (!online && !(this.isPlaying() && this.inRound(s))) {
      this.leave(userId);
      return false;
    }
    if (!online && this.turn?.seat === i) this.startTurnTimer();
    this.changed();
    return true;
  }

  /** 没有真人时停下（退回下注阶段已下的注） */
  stopIfEmpty() {
    if (this.humans() > 0 || this.isPlaying()) return false;
    if (this.phase === 'betting') {
      for (const s of this.seats) if (s && s.bet) { this.wallet.give(s.userId, s.bet); s.bet = 0; }
    }
    this.clearTimer();
    this.phase = 'waiting';
    return true;
  }

  // ======================================================================
  // 流程
  // ======================================================================

  /** 开始下注倒计时（牌靴剩余不到四分之一时换新牌靴） */
  startBetting() {
    if (this.stopIfEmpty()) return;
    if (this.shoe.length < this.cfg.decks * 52 / 4) {
      this.shoe = shuffle(makeDecks(this.cfg.decks), this.rand);
      this.system('换新牌靴');
    }
    this.roundNo++;
    this.phase = 'betting';
    this.dealer = [];
    this.turn = null;
    for (const s of this.seats) {
      if (s) Object.assign(s, { bet: 0, hands: [], insurance: 0, insuranceDecided: false });
    }
    this.setTimer(this.cfg.betMs, () => this.deal());
    this.changed();
  }

  /**
   * 玩家操作：
   *   下注阶段：{type:'bet', amount} 加注 / {type:'clear'} 撤回 / {type:'rebet'} 重复上局
   *   保险阶段：{type:'insurance', take:boolean}
   *   操作阶段：{type:'hit'|'stand'|'double'|'split'}
   */
  act(userId, action) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '你不在本桌' };
    const s = this.seats[i];
    if (this.phase === 'betting') {
      if (action.type === 'clear') {
        this.wallet.give(s.userId, s.bet);
        s.bet = 0;
        this.changed();
        return { ok: true };
      }
      const amount = action.type === 'rebet' ? s.lastBet : Math.floor(Number(action.amount));
      if (action.type === 'rebet' && !amount) return { error: '没有上一局的下注' };
      if (action.type !== 'bet' && action.type !== 'rebet') return { error: '现在是下注时间' };
      if (!Number.isFinite(amount) || amount <= 0) return { error: '下注金额无效' };
      if (s.bet + amount < this.cfg.minBet) return { error: `最低下注 ${this.money(this.cfg.minBet)}` };
      if (s.bet + amount > this.cfg.maxBet) return { error: `最高下注 ${this.money(this.cfg.maxBet)}` };
      this.started([s.userId]); // 通知大厅开局
      if (this.wallet.balance(s.userId) < amount) return { error: `${this.currency}不足` };
      this.wallet.take(s.userId, amount);
      s.bet += amount;
      this.changed();
      return { ok: true };
    }
    if (this.phase === 'insurance') {
      if (action.type !== 'insurance') return { error: '请先决定是否买保险' };
      return this.decideInsurance(i, !!action.take);
    }
    if (this.phase === 'playing') {
      if (this.turn?.seat !== i) return { error: '还没轮到你' };
      return this.playAction(i, action.type);
    }
    return { error: '现在不能操作' };
  }

  /** 下注结束：给下注的玩家各发 2 张，庄家 1 张明牌 */
  deal() {
    const players = this.seats.map((s, i) => (s && !s.left && s.bet > 0 ? i : -1)).filter((i) => i >= 0);
    if (!players.length) {
      // 没人下注：如果还有真人在，就再开一轮下注
      this.startBetting();
      return;
    }
    for (const i of players) {
      const s = this.seats[i];
      s.hands = [{ cards: [], bet: s.bet, doubled: false, done: false, fromSplit: false, splitAces: false }];
      s.lastBet = s.bet;
      s.win = null;
    }
    // 发牌顺序：每人一张 → 庄家一张 → 每人第二张
    for (const i of players) this.seats[i].hands[0].cards.push(this.draw());
    this.dealer = [this.draw()];
    for (const i of players) this.seats[i].hands[0].cards.push(this.draw());
    for (const i of players) {
      const h = this.seats[i].hands[0];
      if (isBlackjack(h.cards)) h.done = true; // 黑杰克不用再操作
    }
    if (this.dealer[0].rank === 14) {
      // 庄家明牌是 A：询问保险（已经是黑杰克的玩家也可以买，相当于“等额赔付”）
      this.phase = 'insurance';
      for (const i of players) this.seats[i].insuranceDecided = this.seats[i].left;
      this.setTimer(this.cfg.insuranceMs, () => {
        for (const s of this.seats) if (this.inRound(s)) s.insuranceDecided = true;
        this.maybeEndInsurance();
      });
      this.changed();
      if (players.every((i) => this.seats[i].insuranceDecided)) this.maybeEndInsurance();
      return;
    }
    this.startPlaying();
  }

  /** 买或不买保险（下注额的一半） */
  decideInsurance(seat, take) {
    const s = this.seats[seat];
    if (!this.inRound(s) || s.insuranceDecided) return { error: '无需决定保险' };
    if (take) {
      const cost = Math.floor(s.hands[0].bet / 2);
      if (this.wallet.balance(s.userId) < cost) return { error: `${this.currency}不足` };
      this.wallet.take(s.userId, cost);
      s.insurance = cost;
    }
    s.insuranceDecided = true;
    this.maybeEndInsurance();
    this.changed();
    return { ok: true };
  }

  /** 所有人都决定了保险后进入操作阶段 */
  maybeEndInsurance() {
    if (this.phase !== 'insurance') return;
    if (this.seats.some((s) => this.inRound(s) && !s.insuranceDecided)) return;
    this.clearTimer();
    this.startPlaying();
  }

  /** 进入操作阶段：从第一个还有未完成手牌的座位开始 */
  startPlaying() {
    this.phase = 'playing';
    this.turn = null;
    this.nextTurn();
  }

  /** 找到下一手需要操作的牌；没有了就轮到庄家 */
  nextTurn() {
    this.clearTimer();
    for (let i = 0; i < this.maxSeats; i++) {
      const s = this.seats[i];
      if (!this.inRound(s)) continue;
      const h = s.hands.findIndex((x) => !x.done);
      if (h >= 0) {
        this.turn = { seat: i, hand: h };
        this.startTurnTimer();
        this.changed();
        return;
      }
    }
    this.turn = null;
    this.dealerPlay();
  }

  /** 当前手牌的操作倒计时，超时自动停牌 */
  startTurnTimer() {
    const { seat, hand } = this.turn;
    const s = this.seats[seat];
    const ms = s.online && !s.left ? this.cfg.turnMs : this.cfg.offlineTurnMs;
    const round = this.roundNo;
    this.setTimer(ms, () => {
      if (this.roundNo !== round || this.turn?.seat !== seat || this.turn?.hand !== hand) return;
      this.playAction(seat, 'stand');
    });
  }

  /** 当前手牌允许的操作 */
  allowed(seat) {
    if (this.phase !== 'playing' || this.turn?.seat !== seat) return null;
    const s = this.seats[seat];
    const h = s.hands[this.turn.hand];
    const two = h.cards.length === 2;
    const balance = this.wallet.balance(s.userId);
    return {
      hit: true,
      stand: true,
      double: two && balance >= h.bet,
      split: two && canSplitCards(h.cards) && s.hands.length < BJ_MAX_HANDS && balance >= h.bet,
    };
  }

  /** 执行要牌/停牌/加倍/分牌 */
  playAction(seat, type) {
    const s = this.seats[seat];
    const h = s.hands[this.turn.hand];
    const ok = this.allowed(seat);
    if (!ok || !ok[type]) return { error: '现在不能这样操作' };
    this.clearTimer();
    if (type === 'hit') {
      h.cards.push(this.draw());
      if (bjValue(h.cards).total >= 21) h.done = true; // 爆牌或 21 点自动结束
    } else if (type === 'stand') {
      h.done = true;
    } else if (type === 'double') {
      this.wallet.take(s.userId, h.bet);
      h.bet *= 2;
      h.doubled = true;
      h.cards.push(this.draw());
      h.done = true; // 加倍只要一张
    } else if (type === 'split') {
      this.wallet.take(s.userId, h.bet);
      const aces = h.cards[0].rank === 14;
      const second = { cards: [h.cards.pop()], bet: h.bet, doubled: false, done: false, fromSplit: true, splitAces: aces };
      h.fromSplit = true;
      h.splitAces = aces;
      h.cards.push(this.draw());
      second.cards.push(this.draw());
      s.hands.splice(this.turn.hand + 1, 0, second);
      // 分 A 后每手只发一张；其他情况拿到 21 点也自动结束
      for (const x of [h, second]) if (aces || bjValue(x.cards).total === 21) x.done = true;
    }
    if (h.done) this.nextTurn();
    else { this.startTurnTimer(); this.changed(); }
    return { ok: true };
  }

  /** 庄家：补第二张，然后按规则要牌（17 点停），每张间隔一会儿 */
  dealerPlay() {
    this.phase = 'dealer';
    this.changed();
    // 所有手牌都爆了，庄家只补第二张亮一下即可
    const live = this.seats.some((s) => this.inRound(s) && s.hands.some((h) => bjValue(h.cards).total <= 21));
    const step = () => {
      const needSecond = this.dealer.length < 2;
      const dealerBJ = this.dealer.length === 2 && isBlackjack(this.dealer);
      if (needSecond || (live && !dealerBJ && dealerShouldHit(this.dealer))) {
        this.dealer.push(this.draw());
        this.changed();
        this.setTimer(this.cfg.dealerMs, step);
      } else {
        this.settle();
      }
    };
    this.setTimer(this.cfg.dealerMs, step);
  }

  /**
   * 结算每一手牌：
   *   黑杰克（庄家不是黑杰克）返还 2.5 倍；赢返还 2 倍；平局退回本金；输 0。
   *   庄家黑杰克时，闲家非黑杰克的手牌全输；保险返还 3 倍。
   */
  settle() {
    const dv = bjValue(this.dealer).total;
    const dealerBJ = isBlackjack(this.dealer);
    for (let i = 0; i < this.maxSeats; i++) {
      const s = this.seats[i];
      if (!this.inRound(s)) continue;
      let back = 0;
      let staked = s.insurance;
      if (dealerBJ && s.insurance) back += s.insurance * 3;
      for (const h of s.hands) {
        staked += h.bet;
        const pv = bjValue(h.cards).total;
        const pBJ = isBlackjack(h.cards, h.fromSplit);
        let r;
        if (pBJ && !dealerBJ) r = 'blackjack';
        else if (pBJ && dealerBJ) r = 'push';
        else if (dealerBJ) r = 'lose';
        else if (pv > 21) r = 'bust';
        else if (dv > 21 || pv > dv) r = 'win';
        else if (pv === dv) r = 'push';
        else r = 'lose';
        h.result = r;
        if (r === 'blackjack') back += h.bet + Math.floor(h.bet * 1.5);
        else if (r === 'win') back += h.bet * 2;
        else if (r === 'push') back += h.bet;
      }
      if (back) this.wallet.give(s.userId, back);
      s.win = back - staked;
      this.noteTally(s, staked, s.win);
      this.wallet.stat(s.userId, 'blackjack', s.win > 0, undefined, staked); // VIP 流水按下注额
    }
    this.system(`庄家 ${dealerBJ ? '黑杰克' : dv > 21 ? `${dv} 点爆牌` : `${dv} 点`}`);
    this.phase = 'result';
    this.changed();
    this.setTimer(this.cfg.resultMs, () => this.cleanup());
  }

  /** 结算展示结束：清理离开/掉线的座位，开始下一局 */
  cleanup() {
    for (let i = 0; i < this.maxSeats; i++) {
      const s = this.seats[i];
      if (!s) continue;
      if (s.left) { this.seats[i] = null; continue; }
      if (!s.online) { this.seats[i] = null; this.onRemoved?.(s.userId, this); }
    }
    this.startBetting();
    if (this.phase === 'waiting') this.changed();
  }

  // ======================================================================
  // 视图
  // ======================================================================

  stateFor(userId) {
    const me = this.seatOf(userId);
    const dv = bjValue(this.dealer);
    return {
      game: 'blackjack',
      id: this.id,
      phase: this.phase,
      roundNo: this.roundNo,
      mySeat: me,
      deadline: this.deadline,
      dealer: this.dealer,
      dealerTotal: dv.total,
      dealerSoft: dv.soft,
      dealerBlackjack: this.dealer.length === 2 && isBlackjack(this.dealer),
      turn: this.turn,
      seats: this.seats.map((s) => s && !s.left ? {
        userId: s.userId, name: s.name, avatar: s.avatar, online: s.online, bot: s.bot,
        bet: s.bet, insurance: s.insurance, insuranceDecided: s.insuranceDecided, win: s.win, lastBet: s.lastBet,
        hands: s.hands.map((h) => ({
          ...h, total: bjValue(h.cards).total, soft: bjValue(h.cards).soft, blackjack: isBlackjack(h.cards, h.fromSplit),
        })),
      } : null),
      allowed: me >= 0 ? this.allowed(me) : null,
      tally: me >= 0 ? this.seats[me].tally || null : null, // 我的战绩（本次入座以来，见 BaseTable.noteTally）
      needInsurance: me >= 0 && this.phase === 'insurance' && this.inRound(this.seats[me]) && !this.seats[me].insuranceDecided,
      limits: { min: this.cfg.minBet, max: this.cfg.maxBet },
    };
  }
}
