/**
 * @file 斗地主牌桌
 *
 * 3 人，一副 54 张牌。每人 17 张，留 3 张底牌。
 *
 * 阶段 phase：
 *
 *   waiting（等 3 人准备）
 *      │ 三人都准备
 *      ▼
 *   ┌→ bidding（叫分：从随机一人开始，每人一次机会，可叫 1/2/3 分或不叫，只能比前面叫得高）
 *   │      │ 有人叫 3 分立即成为地主；三人都表态后最高分者当地主；都不叫则重新发牌
 *   │      ▼
 *   │   playing（地主拿走底牌先出，轮流出牌，先出完的一方获胜）
 *   │      │
 *   │      ▼
 *   └── handEnd（结算，显示几秒后自动开始下一局；此时离开不扣豆）
 *
 * 倍数：叫分 × 2^(炸弹数 + 王炸数) × 春天/反春（×2）。
 *   春天：地主赢且两个农民一张牌都没出过；反春：农民赢且地主只出过第一手牌。
 * 趣豆：分数 × baseCoins。地主赢则每个农民各付分数，地主赢两份；输了反过来。
 */
import { BaseTable } from './base-table.js';
import { makeDecks, shuffle } from '../../../shared/cards.js';
import { ddzChoose, ddzFindPlays, ddzSort, ddzDescribe, D } from '../../../shared/doudizhu-rules.js';

/** 默认配置 */
export const DOUDIZHU_CONFIG = {
  bidMs: 15000, // 叫分时限
  turnMs: 25000, // 出牌时限
  offlineTurnMs: 2000, // 掉线托管时限
  handEndMs: 5000, // 结算画面上“进入下一局”的倒计时（所有真人都点了就提前开）
  baseCoins: 50, // 每 1 分对应的趣豆
  escapePenalty: 300, // 中途离开的罚款（同桌有其他真人时）
  maxRedeals: 3, // 连续都不叫时最多重发几次，之后强制第一个人当地主
};

export class DoudizhuTable extends BaseTable {
  constructor(opts) {
    super({ ...opts, game: 'doudizhu', maxSeats: 3 });
    this.cfg = { ...DOUDIZHU_CONFIG, ...(opts.config || {}) };
    this.rand = opts.rand || Math.random;
    this.resetState();
  }

  /** 重置牌局状态（回到等待） */
  resetState() {
    this.phase = 'waiting'; // waiting | bidding | playing | handEnd
    this.handNo = 0; // 第几局
    this.bottom = []; // 3 张底牌
    this.landlord = -1; // 地主座位
    this.bid = 0; // 当前最高叫分
    this.bidder = -1; // 当前最高叫分者
    this.bidCount = 0; // 已表态人数
    this.redeals = 0; // 连续重发次数
    this.bombs = 0; // 本局打出的炸弹/王炸数
    this.turn = -1;
    this.lastPlay = null; // 本轮最近一次出牌 { seat, cards, play, desc }
    this.passCount = 0; // 连续不出的人数
    this.result = null; // 结算信息
  }

  isPlaying() {
    return this.phase === 'bidding' || this.phase === 'playing';
  }

  // ======================================================================
  // 座位
  // ======================================================================

  /** 入座：只能在等待或结算阶段 */
  sit(user, seatIdx) {
    if (this.seatOf(user.id) >= 0) return { error: '你已在本桌' };
    if (this.isPlaying()) return { error: '本桌牌局进行中' };
    if (seatIdx == null) seatIdx = this.seats.findIndex((s) => !s);
    if (seatIdx < 0 || seatIdx >= 3 || this.seats[seatIdx]) return { error: '座位已被占用' };
    this.seats[seatIdx] = {
      userId: user.id, name: user.nickname, avatar: user.avatar, online: true, bot: !!user.bot,
      ready: false, // 是否已准备
      hand: [], // 手牌
      lastAction: null, // 最近一次操作：{type:'bid',value} | {type:'play',cards,desc} | {type:'pass'}
      plays: 0, // 本局出过几手牌（判断春天用）
    };
    // 结算阶段有人入座：回到等待，大家重新准备
    if (this.phase === 'handEnd') this.backToWaiting();
    this.system(`${user.nickname} 入座`);
    this.changed();
    return { ok: true, seat: seatIdx };
  }

  /** 离开：牌局进行中离开视为逃跑（同桌有其他真人时扣豆），本局作废 */
  leave(userId) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '不在本桌' };
    const s = this.seats[i];
    if (this.isPlaying()) {
      const othersHuman = this.seats.some((x) => x && !x.bot && x.userId !== userId);
      const fine = s.bot || !othersHuman ? 0 : this.escapeFine(userId, this.cfg.escapePenalty);
      this.system(fine ? `${s.name} 中途离开，扣除 ${this.money(fine)}，本局作废` : `${s.name} 离开，本局作废`);
    } else {
      this.system(`${s.name} 离开`);
    }
    this.seats[i] = null;
    if (this.phase !== 'waiting') this.backToWaiting();
    this.changed();
    return { ok: true };
  }

  /** 回到等待阶段：清空牌局，所有人取消准备，移出掉线玩家 */
  backToWaiting() {
    this.clearTimer();
    this.resetState();
    for (let i = 0; i < 3; i++) {
      const s = this.seats[i];
      if (!s) continue;
      if (!s.online) { this.seats[i] = null; this.onRemoved?.(s.userId, this); continue; }
      Object.assign(s, { ready: false, hand: [], lastAction: null, plays: 0 });
    }
  }

  /** 上线/掉线：等待阶段掉线直接离开；牌局中掉线由托管代打；真人都掉线则本局作废 */
  setOnline(userId, online) {
    const i = this.seatOf(userId);
    if (i < 0) return false;
    this.seats[i].online = online;
    if (!online && !this.isPlaying()) {
      this.leave(userId);
      return false;
    }
    if (!online && this.seats.every((x) => !x || !x.online || x.bot)) {
      this.system('所有玩家已离线，本局作废');
      this.backToWaiting();
      this.changed();
      return false;
    }
    if (this.turn === i) this.startTurnTimer();
    this.changed();
    return true;
  }

  /** 准备 / 取消准备；三人都准备后开局 */
  ready(userId) {
    if (this.nextOpen) return this.voteNext(userId); // 结算画面上点“进入下一局”
    const i = this.seatOf(userId);
    if (i < 0 || this.phase !== 'waiting') return { error: '当前不能准备' };
    this.seats[i].ready = !this.seats[i].ready;
    if (this.seats.every((s) => s && s.ready)) this.startHand();
    this.changed();
    return { ok: true };
  }

  // ======================================================================
  // 流程
  // ======================================================================

  /** 发牌并进入叫分 */
  startHand() {
    this.started(this.seats.filter(Boolean).map((s) => s.userId)); // 通知大厅开局
    this.clearTimer();
    this.handNo++;
    this.result = null;
    this.bottom = [];
    this.landlord = -1;
    this.bid = 0;
    this.bidder = -1;
    this.bidCount = 0;
    this.bombs = 0;
    this.lastPlay = null;
    this.passCount = 0;
    const deck = shuffle(makeDecks(1, true), this.rand);
    for (let i = 0; i < 3; i++) {
      Object.assign(this.seats[i], { hand: deck.slice(i * 17, i * 17 + 17), lastAction: null, plays: 0, ready: true });
    }
    this.bottom = deck.slice(51);
    this.phase = 'bidding';
    this.bidStart = Math.floor(this.rand() * 3);
    this.turn = this.bidStart;
    this.system(`第 ${this.handNo} 局开始，叫分`);
    this.startTurnTimer();
    this.changed();
  }

  /**
   * 叫分。
   * @param {number} seat
   * @param {number} value 0 表示不叫；否则 1~3，且必须高于当前最高分
   */
  doBid(seat, value) {
    value = Number(value) || 0;
    if (value !== 0 && (value <= this.bid || value > 3)) return { error: `只能叫比 ${this.bid} 分高的分数` };
    this.clearTimer();
    this.seats[seat].lastAction = { type: 'bid', value };
    this.bidCount++;
    if (value > 0) { this.bid = value; this.bidder = seat; }
    if (value === 3 || this.bidCount === 3) {
      if (this.bidder >= 0) return this.setLandlord(this.bidder);
      // 都不叫：重新发牌；连续多次都不叫，强制第一个叫分的人当 1 分地主
      this.redeals++;
      if (this.redeals > this.cfg.maxRedeals) {
        this.bid = 1;
        return this.setLandlord(this.bidStart);
      }
      this.system('都不叫，重新发牌');
      this.startHand();
      return { ok: true };
    }
    this.turn = (seat + 1) % 3;
    this.startTurnTimer();
    this.changed();
    return { ok: true };
  }

  /** 确定地主：拿走底牌，先出牌 */
  setLandlord(seat) {
    this.redeals = 0;
    this.landlord = seat;
    this.seats[seat].hand.push(...this.bottom);
    for (const s of this.seats) s.lastAction = null;
    this.phase = 'playing';
    this.turn = seat;
    this.lastPlay = null;
    this.passCount = 0;
    this.system(`${this.seats[seat].name} 以 ${this.bid} 分成为地主`);
    this.startTurnTimer();
    this.changed();
    return { ok: true };
  }

  /** 开始当前行动者的倒计时；超时托管 */
  startTurnTimer() {
    const s = this.seats[this.turn];
    if (!s) return;
    const ms = !s.online ? this.cfg.offlineTurnMs : this.phase === 'bidding' ? this.cfg.bidMs : this.cfg.turnMs;
    const at = this.turn;
    const hand = this.handNo;
    const phase = this.phase;
    this.setTimer(ms, () => {
      if (this.turn !== at || this.handNo !== hand || this.phase !== phase) return;
      this.autoAct(at);
    });
  }

  /** 托管：叫分时不叫；首出出最小的牌；跟牌不出 */
  autoAct(seat) {
    if (this.phase === 'bidding') return this.doBid(seat, 0);
    if (!this.lastPlay) {
      const plays = ddzFindPlays(this.seats[seat].hand, null);
      return this.playCards(seat, plays[0].cards.map((c) => c.id));
    }
    return this.pass(seat);
  }

  /**
   * 玩家操作入口。
   * @param {{type:'bid',value:number}|{type:'play',cardIds:number[]}|{type:'pass'}} action
   */
  act(userId, action) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '你不在本桌' };
    if (this.turn !== i) return { error: '还没轮到你' };
    if (this.phase === 'bidding') {
      if (action.type !== 'bid') return { error: '现在是叫分阶段' };
      return this.doBid(i, action.value);
    }
    if (this.phase !== 'playing') return { error: '当前不能出牌' };
    if (action.type === 'play') return this.playCards(i, action.cardIds || []);
    if (action.type === 'pass') return this.pass(i);
    return { error: '未知操作' };
  }

  /** 出牌：校验牌在手里、牌型合法且能压过上家 */
  playCards(seat, cardIds) {
    const s = this.seats[seat];
    const ids = [...new Set(cardIds)];
    const cards = ids.map((id) => s.hand.find((c) => c.id === id));
    if (!cards.length || cards.some((c) => !c)) return { error: '请选择要出的牌' };
    const play = ddzChoose(cards, this.lastPlay?.play || null);
    if (!play) return { error: this.lastPlay ? '牌型不对或压不过上家' : '牌型不合法' };
    this.clearTimer();
    if (!this.lastPlay) for (const x of this.seats) x.lastAction = null; // 新一轮，清空桌面
    const set = new Set(ids);
    s.hand = s.hand.filter((c) => !set.has(c.id));
    s.plays++;
    if (play.type === D.BOMB || play.type === D.ROCKET) this.bombs++;
    this.lastPlay = { seat, cards: ddzSort(cards), play, desc: ddzDescribe(play) };
    s.lastAction = { type: 'play', cards: this.lastPlay.cards, desc: this.lastPlay.desc };
    this.passCount = 0;
    if (s.hand.length === 0) return this.endHand(seat);
    this.turn = (seat + 1) % 3;
    this.startTurnTimer();
    this.changed();
    return { ok: true };
  }

  /** 不出：另外两人都不出时，最后出牌者重新首出 */
  pass(seat) {
    if (!this.lastPlay) return { error: '你是首家，必须出牌' };
    this.clearTimer();
    this.seats[seat].lastAction = { type: 'pass' };
    this.passCount++;
    if (this.passCount >= 2) {
      this.turn = this.lastPlay.seat;
      this.lastPlay = null;
      this.passCount = 0;
    } else {
      this.turn = (seat + 1) % 3;
    }
    this.startTurnTimer();
    this.changed();
    return { ok: true };
  }

  /** 当前倍数 = 叫分 × 2^炸弹数 */
  get multiple() {
    return Math.max(1, this.bid) * 2 ** this.bombs;
  }

  /** 一局结束：计算春天、倍数和趣豆 */
  endHand(winner) {
    this.clearTimer();
    this.turn = -1;
    const L = this.landlord;
    const landlordWin = winner === L;
    const farmers = [0, 1, 2].filter((i) => i !== L);
    let spring = false;
    if (landlordWin && farmers.every((f) => this.seats[f].plays === 0)) spring = true; // 春天
    if (!landlordWin && this.seats[L].plays === 1) spring = true; // 反春
    const score = this.multiple * (spring ? 2 : 1);
    const unit = score * this.cfg.baseCoins;
    const delta = [0, 0, 0];
    if (landlordWin) {
      // 每个农民付给地主（余额不足按实际余额）
      for (const f of farmers) {
        const pay = Math.min(unit, this.wallet.balance(this.seats[f].userId));
        this.wallet.take(this.seats[f].userId, pay);
        delta[f] -= pay;
        delta[L] += pay;
      }
      this.wallet.give(this.seats[L].userId, delta[L]);
    } else {
      // 地主付给每个农民
      for (const f of farmers) {
        const pay = Math.min(unit, this.wallet.balance(this.seats[L].userId));
        this.wallet.take(this.seats[L].userId, pay);
        this.wallet.give(this.seats[f].userId, pay);
        delta[L] -= pay;
        delta[f] += pay;
      }
    }
    for (let i = 0; i < 3; i++) {
      this.wallet.stat(this.seats[i].userId, 'doudizhu', landlordWin ? i === L : i !== L);
    }
    this.result = {
      winner, landlord: L, landlordWin, spring, bid: this.bid, bombs: this.bombs, score, delta,
      hands: this.seats.map((s) => ddzSort(s.hand)), // 结束时各人剩余的牌（亮牌）
    };
    this.phase = 'handEnd';
    const springText = spring ? (landlordWin ? '，春天！' : '，反春！') : '';
    this.system(`${landlordWin ? '地主' : '农民'}获胜${springText}本局 ${score} 分`);
    this.changed();
    // 等大家点“进入下一局”（倒计时 handEndMs）；那时有人掉线 / 离开就回到等待
    this.waitNext(() => {
      if (this.seats.every((s) => s && s.online)) this.startHand();
      else this.backToWaiting();
    }, this.cfg.handEndMs);
    return { ok: true };
  }

  // ======================================================================
  // 视图
  // ======================================================================

  /** 玩家视角的状态：只包含自己的手牌；底牌在确定地主后公开 */
  stateFor(userId) {
    const me = this.seatOf(userId);
    return {
      game: 'doudizhu',
      id: this.id,
      phase: this.phase,
      handNo: this.handNo,
      mySeat: me,
      turn: this.turn,
      deadline: this.deadline,
      next: this.nextView(), // 结算画面“进入下一局”：{ ms, votes }，不在等待时为 null
      landlord: this.landlord,
      bid: this.bid,
      multiple: this.multiple,
      bottom: this.landlord >= 0 ? ddzSort(this.bottom) : [],
      lastPlay: this.lastPlay && { seat: this.lastPlay.seat, cards: this.lastPlay.cards, desc: this.lastPlay.desc, play: this.lastPlay.play },
      seats: this.seats.map((s) => s && {
        userId: s.userId, name: s.name, avatar: s.avatar, online: s.online, ready: s.ready, bot: s.bot,
        cardCount: s.hand.length, lastAction: s.lastAction,
      }),
      hand: me >= 0 && this.seats[me] ? ddzSort(this.seats[me].hand) : [],
      result: this.result,
    };
  }
}
