/**
 * @file 双扣牌桌
 *
 * 4 人两队：座位 0、2 为红队，座位 1、3 为蓝队（对家坐对面）。两副牌每人 27 张，不打级、不进贡，每局单独结算。
 *
 * 阶段 phase：
 *
 *   waiting（等 4 人准备）
 *      │ 四人都准备 → startHand()
 *      ▼
 *   playing（轮流出牌；一轮里最后出牌的人拿走这轮的分）
 *      │ 头游二游同队（双扣），或三人出完 → endHand()
 *      ▼
 *   handEnd（结算画面：离开牌局 / 进入下一局，倒计时结束或都点了就开下一局，由上一局头游先出）
 *
 * 计分：5 是 5 分，10、K 是 10 分。结算倍数见 shared/doukou-rules.js 的 settleDoukou()：
 * 双扣 3 倍、头游 + 三游 2 倍、头游 + 末游比抓分 1 倍（末游手里剩的分算给对方），每倍每人 coinPerMultiple 趣豆。
 */
import { BaseTable } from './base-table.js';
import { makeDecks, shuffle } from '../../../shared/cards.js';
import {
  dkChoose, dkFindPlays, dkSort, dkDescribe, sumPoints, settleDoukou,
} from '../../../shared/doukou-rules.js';

/** 默认配置，可通过构造参数 opts.config 覆盖 */
export const DOUKOU_CONFIG = {
  turnMs: 30000, // 出牌时限
  offlineTurnMs: 2000, // 掉线托管时的出牌时限
  handEndMs: 5000, // 结算画面上“进入下一局”的倒计时（所有真人都点了就提前开）
  coinPerMultiple: 50, // 每倍：胜方每人赢、负方每人输的趣豆
  escapePenalty: 300, // 中途离开的罚款（同桌有其他真人时）
};

/** 座位所属队伍：0=红队（座位 0、2），1=蓝队（座位 1、3） */
const team = (seat) => seat % 2;
const TEAM_NAME = ['红队', '蓝队'];
const PLACE = ['', '头游', '二游', '三游', '末游'];

export class DoukouTable extends BaseTable {
  /**
   * @param {object} opts 见 BaseTable；另外支持 opts.config（覆盖配置）、opts.rand（随机函数）
   */
  constructor(opts) {
    super({ ...opts, game: 'doukou', maxSeats: 4 });
    this.cfg = { ...DOUKOU_CONFIG, ...(opts.config || {}) };
    this.rand = opts.rand || Math.random;
    this.handNo = 0; // 第几局
    this.prevFirst = null; // 上一局头游（下一局由他先出）
    this.resetHand();
  }

  /** 清空一局的状态，回到等待 */
  resetHand() {
    this.phase = 'waiting'; // waiting | playing | handEnd
    this.turn = -1;
    this.finishOrder = []; // 本局出完牌的先后顺序（座位号）
    this.lastPlay = null; // 本轮最近一次出牌 { seat, cards, play, desc }；null 表示当前玩家首出
    this.passCount = 0; // 自最近一次出牌以来连续“不出”的人数
    this.trickPoints = 0; // 这一轮桌上已经出了多少分（这轮结束时归最后出牌的人）
    this.teamPoints = [0, 0]; // 两队本局抓到的分
    this.result = null; // 上一局结算（显示用）
  }

  isPlaying() {
    return this.phase === 'playing';
  }

  // ======================================================================
  // 座位
  // ======================================================================

  /** 入座：只有等待阶段才能入座 */
  sit(user, seatIdx) {
    if (this.seatOf(user.id) >= 0) return { error: '你已在本桌' };
    if (this.phase !== 'waiting') return { error: '本桌牌局进行中' };
    if (seatIdx == null) seatIdx = this.seats.findIndex((s) => !s);
    if (seatIdx < 0 || seatIdx >= 4 || this.seats[seatIdx]) return { error: '座位已被占用' };
    this.seats[seatIdx] = {
      userId: user.id, name: user.nickname, avatar: user.avatar, online: true,
      bot: !!user.bot,
      ready: false,
      hand: [],
      finished: 0, // 本局名次：0=还没出完，1~4
      points: 0, // 本局自己抓到的分
      lastAction: null, // 本轮最近一次操作 { type:'play', cards, desc } 或 { type:'pass' }
    };
    this.system(`${user.nickname} 加入${TEAM_NAME[team(seatIdx)]}`);
    this.changed();
    return { ok: true, seat: seatIdx };
  }

  /**
   * 离开。出牌中离开视为逃跑：同桌有其他真人时罚款，本局作废，回到等待。
   * 结算画面（handEnd）离开不罚款。
   */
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

  /** 回到等待：掉线的人移出，其余人取消准备 */
  backToWaiting() {
    this.clearTimer();
    this.resetHand();
    for (let i = 0; i < 4; i++) {
      const s = this.seats[i];
      if (!s) continue;
      if (!s.online) { this.seats[i] = null; this.onRemoved?.(s.userId, this); continue; }
      Object.assign(s, { ready: false, hand: [], finished: 0, points: 0, lastAction: null });
    }
  }

  /**
   * 上线/掉线：
   *   - 不在出牌中掉线：直接离开；
   *   - 出牌中掉线：保留座位并托管（超时很短），重连后恢复；
   *   - 真人都掉线了：本局作废。
   * @returns {boolean} 玩家是否仍在桌上
   */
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

  /** 准备 / 取消准备；四人都准备好时开局。结算画面上则是“进入下一局” */
  ready(userId) {
    if (this.nextOpen) return this.voteNext(userId);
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

  /** 开始新的一局：洗牌、每人 27 张；第一局随机先出，之后由上一局头游先出 */
  startHand() {
    this.started(this.seats.map((s) => s.userId)); // 通知大厅开局
    this.resetHand();
    this.handNo++;
    this.phase = 'playing';
    const deck = shuffle(makeDecks(2, true), this.rand); // 两副牌含王，共 108 张
    for (let i = 0; i < 4; i++) {
      Object.assign(this.seats[i], { hand: deck.slice(i * 27, i * 27 + 27), finished: 0, points: 0, lastAction: null, ready: true });
    }
    this.turn = this.prevFirst ?? Math.floor(this.rand() * 4);
    this.system(`第 ${this.handNo} 局开始，${this.seats[this.turn].name} 先出`);
    this.startTurnTimer();
    this.changed();
  }

  /** 从 from 的下一家开始，找下一个还有牌的座位 */
  nextActive(from) {
    for (let k = 1; k <= 4; k++) {
      const i = (from + k) % 4;
      if (this.seats[i].hand.length > 0) return i;
    }
    return -1;
  }

  /** 还有牌的人数 */
  activeCount() {
    return this.seats.filter((s) => s.hand.length > 0).length;
  }

  /** 为当前出牌者开始倒计时，超时托管 */
  startTurnTimer() {
    if (!this.isPlaying() || this.turn < 0) return;
    const s = this.seats[this.turn];
    const ms = s.online ? this.cfg.turnMs : this.cfg.offlineTurnMs;
    const at = this.turn;
    const hand = this.handNo;
    this.setTimer(ms, () => {
      if (!this.isPlaying() || this.turn !== at || this.handNo !== hand) return;
      this.autoPlay(at);
    });
  }

  /** 托管：首出时出最小的一手牌；跟牌一律不出 */
  autoPlay(seat) {
    if (!this.lastPlay) {
      const plays = dkFindPlays(this.seats[seat].hand, null);
      const pick = plays.length ? plays[0].cards : [this.seats[seat].hand[0]];
      this.playCards(seat, pick.map((c) => c.id));
    } else {
      this.pass(seat);
    }
  }

  /**
   * 玩家操作入口。
   * @param {{type:'play', cardIds:number[]}|{type:'pass'}} action
   */
  act(userId, action) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '你不在本桌' };
    if (!this.isPlaying()) return { error: '当前不能出牌' };
    if (this.turn !== i) return { error: '还没轮到你' };
    if (action.type === 'play') return this.playCards(i, action.cardIds || []);
    if (action.type === 'pass') return this.pass(i);
    return { error: '未知操作' };
  }

  /** 出牌：校验牌在手里、牌型合法且能压过上家；出完牌记录名次 */
  playCards(seat, cardIds) {
    const s = this.seats[seat];
    const ids = [...new Set(cardIds)];
    const cards = ids.map((id) => s.hand.find((c) => c.id === id));
    if (!cards.length || cards.some((c) => !c)) return { error: '请选择要出的牌' };
    const play = dkChoose(cards, this.lastPlay?.play || null);
    if (!play) return { error: this.lastPlay ? '牌型不对或压不过上家' : '牌型不合法' };
    this.clearTimer();
    if (!this.lastPlay) for (const x of this.seats) x.lastAction = null; // 新一轮：清空上一轮的出牌显示
    const set = new Set(ids);
    s.hand = s.hand.filter((c) => !set.has(c.id));
    this.lastPlay = { seat, cards: dkSort(cards), play, desc: dkDescribe(play) };
    s.lastAction = { type: 'play', cards: this.lastPlay.cards, desc: this.lastPlay.desc };
    this.trickPoints += sumPoints(cards);
    this.passCount = 0;
    if (s.hand.length === 0) {
      this.finishOrder.push(seat);
      s.finished = this.finishOrder.length;
      this.system(`${s.name} 出完了牌，${PLACE[s.finished]}！`);
      if (this.checkHandOver()) return { ok: true };
    }
    this.turn = this.nextActive(seat);
    this.startTurnTimer();
    this.changed();
    return { ok: true };
  }

  /** 这一轮结束：桌上的分归最后出牌的人 */
  collectTrick() {
    if (!this.lastPlay) return;
    const w = this.lastPlay.seat;
    if (this.trickPoints) {
      this.seats[w].points += this.trickPoints;
      this.teamPoints[team(w)] += this.trickPoints; // 分数显示在头像旁，不发系统消息（每轮都发太刷屏）
    }
    this.trickPoints = 0;
  }

  /**
   * 不出。其余还有牌的人都不出时这一轮结束，最后出牌的人拿分并首出；
   * 他已经出完了牌，则由对家接风（对家也出完了，由他的下家首出）。
   */
  pass(seat) {
    if (!this.lastPlay) return { error: '你是首家，必须出牌' };
    this.clearTimer();
    this.seats[seat].lastAction = { type: 'pass' };
    this.passCount++;
    const lp = this.lastPlay.seat;
    const lastActive = this.seats[lp].hand.length > 0;
    const need = this.activeCount() - (lastActive ? 1 : 0);
    if (this.passCount >= need) {
      this.collectTrick();
      let leader = lp;
      if (!lastActive) {
        const partner = (lp + 2) % 4;
        leader = this.seats[partner].hand.length > 0 ? partner : this.nextActive(lp);
      }
      this.lastPlay = null;
      this.passCount = 0;
      this.turn = leader;
    } else {
      this.turn = this.nextActive(seat);
    }
    this.startTurnTimer();
    this.changed();
    return { ok: true };
  }

  /**
   * 本局是否结束：头游、二游同队（双扣）立即结束；否则三人出完结束。
   * 结束时桌上没收的分归最后出牌的人，没出完的人按剩余张数补进名次。
   */
  checkHandOver() {
    const fo = this.finishOrder;
    const done = (fo.length >= 2 && team(fo[0]) === team(fo[1])) || fo.length >= 3;
    if (!done) return false;
    this.collectTrick();
    const rest = [0, 1, 2, 3].filter((i) => !fo.includes(i))
      .sort((a, b) => this.seats[a].hand.length - this.seats[b].hand.length);
    for (const i of rest) {
      fo.push(i);
      this.seats[i].finished = fo.length;
    }
    this.endHand();
    return true;
  }

  /** 结算：名次 + 抓分，见 settleDoukou() */
  endHand() {
    this.clearTimer();
    this.turn = -1;
    this.lastPlay = null;
    const fo = this.finishOrder.slice();
    // 末游手里剩的分算给对方
    const last = fo[3];
    const leftPoints = sumPoints(this.seats[last].hand);
    const points = this.teamPoints.slice();
    points[1 - team(last)] += leftPoints;
    const { team: win, multiple, kind } = settleDoukou(fo, points);
    const unit = this.cfg.coinPerMultiple * multiple;
    // 输方每人付 unit（余额不足时扣到 0 为止），赢方平分实际收到的
    const delta = [0, 0, 0, 0];
    if (win !== null) {
      const uids = (t) => [0, 1, 2, 3].filter((i) => team(i) === t).map((i) => this.seats[i].userId);
      const net = this.settleTeams(uids(win), uids(1 - win), unit);
      for (let i = 0; i < 4; i++) delta[i] = net.get(this.seats[i].userId) || 0;
    }
    for (let i = 0; i < 4; i++) this.wallet.stat(this.seats[i].userId, 'doukou', win !== null && team(i) === win);
    this.prevFirst = fo[0];
    this.result = {
      finishOrder: fo, team: win, multiple, kind, coins: unit, delta,
      teamPoints: points, leftPoints, leftSeat: last,
      seatPoints: this.seats.map((s) => s.points),
      hands: this.seats.map((s) => dkSort(s.hand)), // 结束时各人剩余的牌
    };
    this.phase = 'handEnd';
    const how = { double: '双扣', first_third: '头游 + 三游', points: `抓分 ${points[0]} : ${points[1]}` }[kind];
    this.system(win === null
      ? `头游 + 末游，抓分 ${points[0]} : ${points[1]} 打平，本局不输不赢`
      : `${TEAM_NAME[win]}获胜（${how}），${multiple} 倍，每人 ${this.money(unit)}`);
    this.changed();
    // 等大家点“进入下一局”（倒计时 handEndMs）；那时有人掉线 / 离开就回到等待
    this.waitNext(() => {
      if (this.seats.every((s) => s && s.online)) this.startHand();
      else this.backToWaiting();
    }, this.cfg.handEndMs);
  }

  // ======================================================================
  // 视图
  // ======================================================================

  /** 某玩家视角的状态：只包含自己的手牌，其他人只给张数 */
  stateFor(userId) {
    const me = this.seatOf(userId);
    return {
      game: 'doukou',
      id: this.id,
      phase: this.phase,
      handNo: this.handNo,
      mySeat: me,
      turn: this.turn,
      deadline: this.deadline,
      next: this.nextView(), // 结算画面“进入下一局”：{ ms, votes }，不在等待时为 null
      lastPlay: this.lastPlay && { seat: this.lastPlay.seat, cards: this.lastPlay.cards, desc: this.lastPlay.desc, play: this.lastPlay.play },
      trickPoints: this.trickPoints,
      teamPoints: this.teamPoints,
      seats: this.seats.map((s, i) => s && {
        userId: s.userId, name: s.name, avatar: s.avatar, online: s.online, ready: s.ready, bot: s.bot,
        team: team(i), cardCount: s.hand.length, finished: s.finished, points: s.points, lastAction: s.lastAction,
      }),
      hand: me >= 0 && this.seats[me] ? dkSort(this.seats[me].hand) : [],
      result: this.result,
    };
  }
}
