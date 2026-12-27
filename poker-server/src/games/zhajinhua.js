/**
 * @file 炸金花牌桌
 *
 * 2~6 人，一副牌去掉大小王，每人 3 张。准备 / 开局 / 结算画面见 round-table.js。
 *
 * 开局每人下底注（ante），庄家位每局轮转，从庄家下家开始轮流行动。牌发下来是扣着的：
 *   - 看牌：随时可以看（不占用行动）。看过牌的人（明牌）下注是闷牌的 2 倍。
 *   - 跟注：按当前单注下注（闷牌 1 倍、明牌 2 倍）。
 *   - 加注：把单注提高到更高一档（底注的 1 / 2 / 5 / 10 / 20 倍），再按新单注下注。
 *   - 比牌：付一次跟注的钱，和指定的一家比大小，小的出局；一样大主动比的一方输。
 *           从第 2 轮开始才能比牌（余额不够跟注时随时可以全下比牌）。比完双方互相看到对方的牌。
 *   - 弃牌：放弃，已下的注不退。
 * 只剩一家时赢得底池；打满 maxRounds 轮还有多家，系统强制比牌，最大的赢（一样大平分）。
 * 牌型见 shared/zjh-rules.js。没有抽水：底池全部归赢家。
 *
 * 余额不足 minCoins 的玩家不能参加下一局（旁观）；人机对战不结算（BaseTable.practice）。
 * 中途离开算弃牌；轮到你时超时也算弃牌。
 */
import { RoundTable } from './round-table.js';
import { makeDecks, shuffle } from '../../../shared/cards.js';
import { zjhEvaluate, zjhCompare } from '../../../shared/zjh-rules.js';

/** 默认配置 */
export const ZJH_CONFIG = {
  maxSeats: 6,
  ante: 10, // 底注
  levels: [1, 2, 5, 10, 20], // 单注档位（底注的倍数）
  maxRounds: 15, // 最多下注几轮，之后强制比牌
  compareFrom: 2, // 第几轮开始可以比牌
  minCoins: 200, // 参加一局至少要有的趣豆
  turnMs: 20000, // 行动时限
  offlineMs: 3000, // 掉线时的行动时限
  handEndMs: 6000, // 结算画面倒计时
};

export class ZhajinhuaTable extends RoundTable {
  constructor(opts) {
    const cfg = { ...ZJH_CONFIG, ...(opts.config || {}) };
    super({ ...opts, game: 'zhajinhua', maxSeats: cfg.maxSeats });
    this.cfg = cfg;
    this.rand = opts.rand || Math.random;
    this.dealer = -1;
    this.resetHand();
  }

  resetHand() {
    this.pot = 0;
    this.level = 0; // 当前单注档位（cfg.levels 的下标）
    this.round = 0; // 第几轮
    this.turn = -1;
    this.result = null;
    this.lastCompare = null; // 最近一次比牌 { from, to, loser, n }（前端播放动画）
    this.compareNo = 0;
  }

  seatExtra() {
    return { hand: [], seen: false, folded: false, lost: false, spent: 0, knows: [], lastAction: null };
  }

  isPlaying() {
    return this.phase === 'playing';
  }

  /** 当前单注 */
  get unit() {
    return this.cfg.ante * this.cfg.levels[this.level];
  }

  /** 还在牌局里（没弃牌、没比输）的座位 */
  active() {
    return this.players.filter((p) => !this.seats[p].folded && !this.seats[p].lost);
  }

  /** 可用的趣豆：人机对战时钱包不动，要减去本局已经“下”的 */
  available(i) {
    const s = this.seats[i];
    return Math.max(0, this.bank.balance(s.userId) - (this.practice ? s.spent : 0));
  }

  canPlay(i) {
    const s = this.seats[i];
    if (s.bot || this.practice || this.bank.balance(s.userId) >= this.cfg.minCoins) return true;
    this.system(`${s.name} 的${this.currency}不足 ${this.money(this.cfg.minCoins)}，本局旁观`);
    s.ready = false;
    return false;
  }

  /** 某座位按当前单注跟一次要多少（明牌 2 倍） */
  costFor(i, level = this.level) {
    return this.cfg.ante * this.cfg.levels[level] * (this.seats[i].seen ? 2 : 1);
  }

  /** 下注（进底池） */
  put(i, n) {
    const s = this.seats[i];
    if (n > 0) this.wallet.take(s.userId, n);
    s.spent += n;
    this.pot += n;
  }

  // ======================================================================
  // 流程
  // ======================================================================

  startHand(seats) {
    this.resetHand();
    this.started(seats.map((i) => this.seats[i].userId)); // 通知大厅开局
    const deck = shuffle(makeDecks(1), this.rand);
    seats.forEach((i, k) => {
      this.seats[i].hand = deck.slice(k * 3, k * 3 + 3);
      this.put(i, Math.min(this.cfg.ante, this.available(i)));
    });
    // 庄家位轮转：上一局庄家的下一个参加者
    this.dealer = seats.find((i) => i > this.dealer) ?? seats[0];
    this.phase = 'playing';
    this.round = 1;
    this.turn = this.nextActive(this.dealer);
    this.system(`第 ${this.handNo} 局开始，底注 ${this.money(this.cfg.ante)}`);
    this.startTurnTimer();
  }

  /** 从 from 往下（不含 from）找下一个还在牌局里的座位 */
  nextActive(from) {
    const act = this.active();
    for (let n = 1; n <= this.maxSeats; n++) {
      const k = (from + n) % this.maxSeats;
      if (act.includes(k)) return k;
    }
    return -1;
  }

  /** 轮到下一家；只剩一家就结束；打满轮数强制比牌 */
  advance() {
    this.clearTimer();
    if (this.active().length <= 1) return this.finish();
    // 从当前位置往后走，经过庄家位（庄家是每轮最后一个行动的）就进入下一轮
    let k = this.turn;
    for (let n = 0; n < this.maxSeats; n++) {
      if (k === this.dealer) this.round++;
      k = (k + 1) % this.maxSeats;
      if (this.active().includes(k)) break;
    }
    if (this.round > this.cfg.maxRounds) return this.showdown();
    this.turn = k;
    this.startTurnTimer();
    this.changed();
    return { ok: true };
  }

  startTurnTimer() {
    const s = this.seats[this.turn];
    const at = this.turn;
    const hand = this.handNo;
    const ms = s.online && !s.left ? this.cfg.turnMs : this.cfg.offlineMs;
    this.setTimer(ms, () => {
      if (this.turn !== at || this.handNo !== hand || this.phase !== 'playing') return;
      this.fold(at, '超时弃牌');
    });
  }

  onOnlineChange(i) {
    if (this.phase === 'playing' && this.turn === i) this.startTurnTimer();
  }

  /** 中途离开：算弃牌 */
  onLeaveMidHand(i) {
    const s = this.seats[i];
    if (s.folded || s.lost) { this.system(`${s.name} 离开`); return; }
    this.fold(i, '离开');
  }

  /**
   * 玩家操作：
   *   {type:'look'}                 看牌（随时）
   *   {type:'call'}                 跟注
   *   {type:'raise', level}         加注到某一档
   *   {type:'compare', target}      和某座位比牌
   *   {type:'fold'}                 弃牌（随时）
   */
  act(userId, action) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '你不在本桌' };
    if (this.phase !== 'playing' || !this.players.includes(i)) return { error: '你没有参加这一局' };
    const s = this.seats[i];
    if (s.folded || s.lost) return { error: '你已经出局了' };
    if (action.type === 'look') {
      if (s.seen) return { error: '已经看过牌了' };
      s.seen = true;
      s.lastAction = { type: 'look', text: '看牌' };
      this.changed();
      return { ok: true };
    }
    if (action.type === 'fold') return this.fold(i, '弃牌');
    if (this.turn !== i) return { error: '还没轮到你' };
    if (action.type === 'call') {
      const cost = this.costFor(i);
      if (this.available(i) < cost) return { error: `${this.currency}不够跟注，只能比牌或弃牌` };
      this.put(i, cost);
      s.lastAction = { type: 'call', amount: cost, text: `跟 ${cost}` };
      return this.advance();
    }
    if (action.type === 'raise') {
      const level = Number(action.level);
      if (!Number.isInteger(level) || level <= this.level || level >= this.cfg.levels.length) return { error: '加注档位不对' };
      const cost = this.costFor(i, level);
      if (this.available(i) < cost) return { error: `${this.currency}不够加注` };
      this.level = level;
      this.put(i, cost);
      s.lastAction = { type: 'raise', amount: cost, text: `加 ${cost}` };
      return this.advance();
    }
    if (action.type === 'compare') return this.compare(i, Number(action.target));
    return { error: '未知操作' };
  }

  /** 弃牌（可以不是自己的回合） */
  fold(i, text) {
    const s = this.seats[i];
    s.folded = true;
    s.lastAction = { type: 'fold', text };
    this.system(`${s.name} ${text}`);
    if (this.active().length <= 1) return this.finish();
    if (this.turn === i) return this.advance();
    this.changed();
    return { ok: true };
  }

  /** 这一家现在能不能比牌：第 compareFrom 轮起；余额不够跟注时随时可以全下比牌 */
  canCompare(i) {
    return this.round >= this.cfg.compareFrom || this.available(i) < this.costFor(i);
  }

  /** 比牌：付一次跟注的钱（不够就全下），小的出局，一样大主动比的输 */
  compare(i, target) {
    if (!this.canCompare(i)) return { error: `第 ${this.cfg.compareFrom} 轮开始才能比牌` };
    if (target === i || !this.active().includes(target)) return { error: '不能和这家比牌' };
    const s = this.seats[i];
    const t = this.seats[target];
    const cost = Math.min(this.costFor(i), this.available(i));
    this.put(i, cost);
    const c = zjhCompare(zjhEvaluate(s.hand), zjhEvaluate(t.hand));
    const loser = c > 0 ? target : i;
    this.seats[loser].lost = true;
    // 比过牌的两家互相看到对方的牌
    if (!s.knows.includes(target)) s.knows.push(target);
    if (!t.knows.includes(i)) t.knows.push(i);
    s.lastAction = { type: 'compare', amount: cost, text: `比牌${loser === i ? '输' : '赢'}` };
    this.seats[loser].lastAction = { type: 'lost', text: '比牌输' };
    this.lastCompare = { from: i, to: target, loser, n: ++this.compareNo };
    this.system(`${s.name} 和 ${t.name} 比牌，${this.seats[loser].name} 输`);
    if (this.active().length <= 1) return this.finish();
    return this.advance();
  }

  /** 打满轮数：剩下的强制比牌，最大的赢（一样大平分） */
  showdown() {
    const act = this.active();
    let best = [act[0]];
    for (const p of act.slice(1)) {
      const c = zjhCompare(zjhEvaluate(this.seats[p].hand), zjhEvaluate(this.seats[best[0]].hand));
      if (c > 0) best = [p];
      else if (c === 0) best.push(p);
    }
    for (const p of act) if (!best.includes(p)) this.seats[p].lost = true;
    this.system(`打满 ${this.cfg.maxRounds} 轮，系统比牌`);
    return this.finish(best, true);
  }

  /**
   * 结束：底池给赢家（多家平分，零头给第一家）。
   * @param {number[]} [winners] 默认是唯一剩下的一家
   * @param {boolean} [showdown]
   */
  finish(winners = this.active(), showdown = false) {
    this.clearTimer();
    this.turn = -1;
    const share = Math.floor(this.pot / winners.length);
    const rest = this.pot - share * winners.length;
    const delta = {};
    for (const p of this.players) delta[p] = -this.seats[p].spent;
    winners.forEach((p, k) => {
      const g = share + (k === 0 ? rest : 0);
      if (g > 0) this.wallet.give(this.seats[p].userId, g);
      delta[p] += g;
    });
    for (const p of this.players) this.wallet.stat(this.seats[p].userId, 'zhajinhua', winners.includes(p));
    // 亮牌：没主动弃牌的（比输的、赢家、系统比牌的）
    const shown = this.players.filter((p) => !this.seats[p].folded);
    this.result = {
      winners, delta, showdown, pot: this.pot,
      hands: Object.fromEntries(shown.map((p) => [p, { cards: this.seats[p].hand, name: zjhEvaluate(this.seats[p].hand).name }])),
    };
    const names = winners.map((p) => this.seats[p].name).join('、');
    this.system(`${names} 赢得底池 ${this.money(this.pot)}`);
    this.finishHand(this.cfg.handEndMs);
    this.changed();
    return { ok: true };
  }

  // ======================================================================
  // 视图
  // ======================================================================

  /** 我现在能做的操作（轮到我时） */
  legalFor(i) {
    if (this.phase !== 'playing' || this.turn !== i) return null;
    const avail = this.available(i);
    const call = this.costFor(i);
    const raises = [];
    for (let l = this.level + 1; l < this.cfg.levels.length; l++) {
      const cost = this.costFor(i, l);
      if (cost <= avail) raises.push({ level: l, cost });
    }
    const canCmp = this.canCompare(i);
    return {
      call, canCall: avail >= call, raises,
      canCompare: canCmp, compareCost: Math.min(call, avail),
      targets: canCmp ? this.active().filter((p) => p !== i) : [],
    };
  }

  /** 玩家视角：自己看过牌（或出局后）才能看到自己的牌；比过牌的对手能看到；结算时亮出没弃牌的 */
  stateFor(userId) {
    const me = this.seatOf(userId);
    const mine = me >= 0 ? this.seats[me] : null;
    const myIn = me >= 0 && this.phase !== 'waiting' && this.players.includes(me);
    const ended = this.phase === 'handEnd' && this.result;
    const cardsOf = (i) => {
      const s = this.seats[i];
      if (!this.players.includes(i) || this.phase === 'waiting') return null;
      if (ended && this.result.hands[i]) return this.result.hands[i];
      // 自己：看过牌，或者已经出局（弃牌、比输）就能看到自己的牌
      if (i === me && (s.seen || s.folded || s.lost)) return { cards: s.hand, name: zjhEvaluate(s.hand).name };
      if (myIn && mine.knows.includes(i)) return { cards: s.hand, name: zjhEvaluate(s.hand).name };
      return null;
    };
    return {
      game: 'zhajinhua',
      id: this.id,
      phase: this.phase,
      handNo: this.handNo,
      mySeat: me,
      turn: this.turn,
      deadline: this.deadline,
      next: this.nextView(),
      config: { ante: this.cfg.ante, levels: this.cfg.levels, maxRounds: this.cfg.maxRounds, compareFrom: this.cfg.compareFrom, minCoins: this.cfg.minCoins },
      dealer: this.phase === 'waiting' ? -1 : this.dealer,
      pot: this.pot,
      level: this.level,
      unit: this.unit,
      round: this.round,
      players: this.phase === 'waiting' ? [] : this.players,
      lastCompare: this.lastCompare,
      seats: this.seats.map((s, i) => s && !s.left ? {
        userId: s.userId, name: s.name, avatar: s.avatar, online: s.online, bot: s.bot, ready: s.ready,
        inHand: this.phase !== 'waiting' && this.players.includes(i),
        seen: s.seen, folded: s.folded, lost: s.lost, spent: s.spent, lastAction: s.lastAction,
        show: cardsOf(i),
      } : null),
      legal: me >= 0 ? this.legalFor(me) : null,
      result: ended ? this.result : null,
    };
  }
}
