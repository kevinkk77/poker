/**
 * @file 升级牌桌（双升 / 拖拉机）
 *
 * 4 人两队：座位 0、2 一队（红队），1、3 一队（蓝队）。两副牌，从 2 打到 A。规则计算见 shared/shengji-rules.js。
 *
 * 阶段 phase：
 *
 *   waiting（等 4 人准备）
 *      │ 四人都准备 → startMatch()
 *      ▼
 *   ┌→ startRound() 发牌（每人 25 张，底牌 8 张）
 *   │     ▼
 *   │  bidding（亮主：亮级牌定主花色，一对王为无主；后亮的要更强；四人都不亮了或时间到就结束；没人亮重新发牌）
 *   │     ▼ 第一局亮主的人坐庄
 *   │  burying（庄家拿起底牌，再扣 8 张）
 *   │     ▼
 *   │  playing（庄家先出；每轮 4 人各出一手，最大的拿走这轮的分并先出下一轮）
 *   │     │ 牌出完 → endRound()：闲家得分决定谁升级
 *   │     ▼
 *   └── roundEnd（显示结果，稍后自动开下一局；庄家守住由对家坐庄，闲家上台由原庄家的下家坐庄）
 *            │ 庄家打 A 守住
 *            ▼
 *        matchEnd → 都点了“再来一场”或倒计时结束开新的一场；有人离开则回到 waiting
 */
import { BaseTable } from './base-table.js';
import { makeDecks, shuffle, cardLabel } from '../../../shared/cards.js';
import {
  HAND_SIZE, KITTY_SIZE, sortHand, analyzeLead, checkThrow, validateFollow, trickWinner, sumPoints,
  kittyMultiplier, scoreResult, legalFollow, suggestLead, suggestBury, availableDeclarations,
  declarationLabel, levelLabel, trumpLabel,
} from '../../../shared/shengji-rules.js';

/** 默认配置，可通过构造参数 opts.config 覆盖 */
export const SHENGJI_CONFIG = {
  bidMs: 15000, // 亮主时间
  bidAfterMs: 8000, // 有人亮主后，留给别人反主的时间
  buryMs: 45000, // 扣底时限
  turnMs: 30000, // 出牌时限
  offlineTurnMs: 2000, // 掉线托管时的出牌时限
  trickShowMs: 1500, // 一轮出完后停留展示的时间
  roundEndMs: 5000, // 每局结算画面上“进入下一局”的倒计时（所有真人都点了就提前开）
  matchEndMs: 5000, // 整场结束后“进入下一局”（开新的一场）的倒计时
  coinPerStep: 50, // 每升一级，胜方每人赢、负方每人输的趣豆（闲家刚好上台按 1 级算）
  matchBonus: 500, // 整场比赛的额外输赢：输方每人再付给赢方（余额不足有多少付多少）
  escapePenalty: 300, // 比赛中途离开的罚款
};

/** 座位所属队伍：0=红队（座位 0、2），1=蓝队（座位 1、3） */
const team = (seat) => seat % 2;
const TEAM_NAME = ['红队', '蓝队'];

export class ShengjiTable extends BaseTable {
  /**
   * @param {object} opts 见 BaseTable；另外支持 opts.config（覆盖配置）、opts.rand（随机函数）
   */
  constructor(opts) {
    super({ ...opts, game: 'shengji', maxSeats: 4 });
    this.cfg = { ...SHENGJI_CONFIG, ...(opts.config || {}) };
    this.rand = opts.rand || Math.random;
    this.resetMatchState();
  }

  /** 重置整场比赛的状态 */
  resetMatchState() {
    this.phase = 'waiting'; // waiting | bidding | burying | playing | roundEnd | matchEnd
    this.teamLevels = [2, 2]; // 两队各自打到几
    this.dealer = null; // 庄家座位；第一局由亮主的人坐庄
    this.roundNo = 0;
    this.trump = null; // 主花色，null = 无主（亮主结束后才有意义）
    this.declaration = null; // 当前亮主 { seat, suit, count, strength, cards }
    this.bidPassed = new Set(); // 当前亮主之后表示“不亮”的座位
    this.kitty = []; // 底牌（发牌时留下的 8 张；扣底后为庄家扣下的 8 张）
    this.turn = -1;
    this.trick = null; // 本轮 { lead: analyzeLead 结果, plays: [{seat, cards}] }
    this.lastTrick = null; // 上一轮 { plays, winner, points }
    this.trickDone = false; // 本轮 4 人已出完，正在展示
    this.defenderPoints = 0; // 闲家得分
    this.roundResult = null;
    this.matchWinner = null;
  }

  /** 当前打的级：庄家一方的级（第一局还没庄家时两队都是 2） */
  get level() {
    return this.dealer == null ? this.teamLevels[0] : this.teamLevels[team(this.dealer)];
  }

  /** 规则计算用的上下文 */
  get ctx() {
    return { level: this.level, trump: this.trump };
  }

  isPlaying() {
    return this.phase !== 'waiting';
  }

  // ======================================================================
  // 座位（和掼蛋一样：等待阶段入座，比赛中离开算逃跑）
  // ======================================================================

  sit(user, seatIdx) {
    if (this.seatOf(user.id) >= 0) return { error: '你已在本桌' };
    if (this.phase !== 'waiting') return { error: '本桌牌局进行中' };
    if (seatIdx == null) seatIdx = this.seats.findIndex((s) => !s);
    if (seatIdx < 0 || seatIdx >= 4 || this.seats[seatIdx]) return { error: '座位已被占用' };
    this.seats[seatIdx] = {
      userId: user.id, name: user.nickname, avatar: user.avatar, online: true,
      bot: !!user.bot, ready: false, hand: [],
    };
    this.system(`${user.nickname} 加入${TEAM_NAME[team(seatIdx)]}`);
    this.changed();
    return { ok: true, seat: seatIdx };
  }

  leave(userId) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '不在本桌' };
    const s = this.seats[i];
    if (this.phase !== 'waiting') {
      // 整场已经结束（matchEnd）时离开不算逃跑
      const othersHuman = this.seats.some((x) => x && !x.bot && x.userId !== userId);
      const fine = s.bot || !othersHuman || this.phase === 'matchEnd' ? 0 : this.escapeFine(userId, this.cfg.escapePenalty);
      this.system(fine ? `${s.name} 中途离开，扣除 ${this.money(fine)}，本局结束` : `${s.name} 离开${this.phase === 'matchEnd' ? '' : '，本局结束'}`);
      this.seats[i] = null;
      this.abortMatch();
    } else {
      this.seats[i] = null;
      this.system(`${s.name} 离开`);
    }
    this.changed();
    return { ok: true };
  }

  /** 中止 / 结束比赛，回到等待阶段：掉线的玩家被移出，其余玩家取消准备 */
  abortMatch() {
    this.clearTimer();
    this.resetMatchState();
    for (let i = 0; i < 4; i++) {
      const s = this.seats[i];
      if (!s) continue;
      if (!s.online) { this.seats[i] = null; this.onRemoved?.(s.userId, this); continue; }
      Object.assign(s, { ready: false, hand: [] });
    }
  }

  setOnline(userId, online) {
    const i = this.seatOf(userId);
    if (i < 0) return false;
    const s = this.seats[i];
    s.online = online;
    if (!online && this.phase === 'waiting') {
      this.leave(userId);
      return false;
    }
    if (!online && this.seats.every((x) => !x || !x.online || x.bot)) {
      this.system('所有玩家已离线，牌局结束');
      this.abortMatch();
      this.changed();
      return false;
    }
    if (this.phase === 'playing' && this.turn === i && !this.trickDone) this.startTurnTimer();
    if (this.phase === 'burying' && this.dealer === i) this.startBuryTimer();
    if (this.phase === 'bidding' && !online) this.passBid(i);
    this.changed();
    return true;
  }

  ready(userId) {
    if (this.nextOpen) return this.voteNext(userId); // 结算画面上点“进入下一局”
    const i = this.seatOf(userId);
    if (i < 0 || this.phase !== 'waiting') return { error: '当前不能准备' };
    this.seats[i].ready = !this.seats[i].ready;
    if (this.seats.every((s) => s && s.ready)) this.startMatch();
    this.changed();
    return { ok: true };
  }

  // ======================================================================
  // 流程
  // ======================================================================

  startMatch() {
    this.resetMatchState();
    this.system('四人到齐，比赛开始！从 2 打起');
    this.startRound();
  }

  /** 新的一局：通知大厅开局，然后发牌 */
  startRound() {
    this.started(this.seats.map((s) => s.userId));
    this.roundNo++;
    this.roundResult = null;
    this.system(`第 ${this.roundNo} 局，打 ${levelLabel(this.level)}${this.dealer == null ? '，亮主的人坐庄' : `，${this.seats[this.dealer].name} 坐庄`}`);
    this.deal();
  }

  /** 发牌并进入亮主阶段（没人亮主时也从这里重新发） */
  deal() {
    const deck = shuffle(makeDecks(2, true), this.rand);
    for (let i = 0; i < 4; i++) this.seats[i].hand = deck.slice(i * HAND_SIZE, (i + 1) * HAND_SIZE);
    this.kitty = deck.slice(4 * HAND_SIZE);
    this.trump = null;
    this.declaration = null;
    this.bidPassed = new Set();
    this.trick = null;
    this.lastTrick = null;
    this.trickDone = false;
    this.defenderPoints = 0;
    this.turn = -1;
    this.phase = 'bidding';
    // 掉线的人直接视为不亮
    this.seats.forEach((s, i) => { if (!s.online) this.bidPassed.add(i); });
    this.setTimer(this.cfg.bidMs, () => this.endBidding());
    this.changed();
  }

  /**
   * 亮主 / 反主 / 加固。
   * @param {number} seat
   * @param {{suit:string, count:number}} want 要亮的花色（'NT' 为无主）与张数
   */
  declare(seat, want) {
    const opts = availableDeclarations(this.seats[seat].hand, this.level, seat, this.declaration);
    const o = opts.find((x) => x.suit === want.suit && x.count === Number(want.count))
      || (want.suit === 'NT' && opts.filter((x) => x.suit === 'NT').sort((a, b) => b.strength - a.strength)[0]);
    if (!o) return { error: '不能这样亮主' };
    const prev = this.declaration;
    this.declaration = { seat, suit: o.suit, count: o.count, strength: o.strength, cards: o.cards };
    this.bidPassed = new Set([seat]);
    this.seats.forEach((s, i) => { if (!s.online) this.bidPassed.add(i); });
    const label = declarationLabel(o, this.level);
    const s = this.seats[seat];
    this.system(prev && prev.seat === seat ? `${s.name} 加固：${label}` : `${s.name} ${prev ? '反主' : '亮主'}：${label}`);
    if (this.bidPassed.size >= 4) { this.endBidding(); return { ok: true }; }
    this.setTimer(this.cfg.bidAfterMs, () => this.endBidding());
    this.changed();
    return { ok: true };
  }

  /** 不亮（或不再反主）；四人都表态后立即结束亮主 */
  passBid(seat) {
    this.bidPassed.add(seat);
    if (this.bidPassed.size >= 4) this.endBidding();
    else this.changed();
    return { ok: true };
  }

  /** 亮主结束：定主、定庄，庄家拿底牌 */
  endBidding() {
    if (this.phase !== 'bidding') return;
    this.clearTimer();
    const d = this.declaration;
    if (!d) {
      this.system('没有人亮主，重新发牌');
      this.deal();
      return;
    }
    this.trump = d.suit === 'NT' ? null : d.suit;
    if (this.dealer == null) this.dealer = d.seat;
    this.system(`主牌：${trumpLabel(this.trump)}，${this.seats[this.dealer].name} 坐庄，打 ${levelLabel(this.level)}`);
    const s = this.seats[this.dealer];
    this.kittyIds = this.kitty.map((c) => c.id); // 只给庄家看哪些是底牌
    s.hand = s.hand.concat(this.kitty);
    this.kitty = [];
    this.phase = 'burying';
    this.turn = this.dealer;
    this.startBuryTimer();
    this.changed();
  }

  startBuryTimer() {
    const s = this.seats[this.dealer];
    const round = this.roundNo;
    this.setTimer(s.online ? this.cfg.buryMs : this.cfg.offlineTurnMs, () => {
      if (this.phase === 'burying' && this.roundNo === round) this.bury(this.dealer, suggestBury(s.hand, this.ctx).map((c) => c.id));
    });
  }

  /** 扣底：庄家扣下 8 张，然后庄家先出 */
  bury(seat, cardIds) {
    if (seat !== this.dealer) return { error: '只有庄家扣底' };
    const s = this.seats[seat];
    const ids = [...new Set(cardIds)];
    const cards = ids.map((id) => s.hand.find((c) => c.id === id));
    if (cards.length !== KITTY_SIZE || cards.some((c) => !c)) return { error: `请选择 ${KITTY_SIZE} 张牌扣底` };
    this.removeCards(seat, ids);
    this.kitty = cards;
    this.kittyIds = null;
    this.system(`${s.name} 扣好了底牌`);
    this.phase = 'playing';
    this.newTrick(this.dealer);
    return { ok: true };
  }

  /** 开始新一轮，leader 先出 */
  newTrick(leader) {
    this.trick = { lead: null, plays: [] };
    this.trickDone = false;
    this.turn = leader;
    this.startTurnTimer();
    this.changed();
  }

  startTurnTimer() {
    const s = this.seats[this.turn];
    const at = this.turn;
    const round = this.roundNo;
    const n = this.trick.plays.length;
    this.setTimer(s.online ? this.cfg.turnMs : this.cfg.offlineTurnMs, () => {
      if (this.phase !== 'playing' || this.turn !== at || this.roundNo !== round || this.trick.plays.length !== n) return;
      this.autoAct(at);
    });
  }

  /** 托管：亮主阶段不亮、扣底按建议扣、出牌出最小的合法牌 */
  autoAct(seat) {
    if (this.phase === 'bidding') return this.passBid(seat);
    if (this.phase === 'burying') return this.bury(seat, suggestBury(this.seats[seat].hand, this.ctx).map((c) => c.id));
    if (this.phase !== 'playing' || this.turn !== seat) return { error: '还没轮到你' };
    const hand = this.seats[seat].hand;
    const cards = this.trick.lead ? legalFollow(hand, this.trick.lead, this.ctx) : suggestLead(hand, this.ctx);
    return this.play(seat, cards.map((c) => c.id));
  }

  removeCards(seat, ids) {
    const set = new Set(ids);
    this.seats[seat].hand = this.seats[seat].hand.filter((c) => !set.has(c.id));
  }

  /**
   * 玩家操作入口。
   * @param {number} userId
   * @param {{type:'declare',suit:string,count:number}|{type:'passBid'}|{type:'bury',cardIds:number[]}|{type:'play',cardIds:number[]}} action
   */
  act(userId, action) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '你不在本桌' };
    switch (action.type) {
      case 'declare':
        if (this.phase !== 'bidding') return { error: '现在不能亮主' };
        return this.declare(i, action);
      case 'passBid':
        if (this.phase !== 'bidding') return { error: '现在不是亮主阶段' };
        return this.passBid(i);
      case 'bury':
        if (this.phase !== 'burying') return { error: '现在不能扣底' };
        return this.bury(i, action.cardIds || []);
      case 'play':
        if (this.phase !== 'playing' || this.trickDone) return { error: '现在不能出牌' };
        if (this.turn !== i) return { error: '还没轮到你' };
        return this.play(i, action.cardIds || []);
      default:
        return { error: '未知操作' };
    }
  }

  /**
   * 出牌。首家：同一门，甩牌要检查其他人管不管得住（失败则改出最小的那一手）；跟牌：按跟牌规则校验。
   */
  play(seat, cardIds) {
    const s = this.seats[seat];
    const ids = [...new Set(cardIds)];
    let cards = ids.map((id) => s.hand.find((c) => c.id === id));
    if (!cards.length || cards.some((c) => !c)) return { error: '请选择要出的牌' };
    const ctx = this.ctx;
    if (!this.trick.lead) {
      let lead = analyzeLead(cards, ctx);
      if (lead.error) return lead;
      const fail = checkThrow(lead, this.seats.filter((_, i) => i !== seat).map((x) => x.hand), ctx);
      if (fail) {
        this.system(`${s.name} 甩牌失败，改出 ${fail.cards.map(cardLabel).join(' ')}`);
        cards = fail.cards;
        lead = analyzeLead(cards, ctx);
      }
      this.trick.lead = lead;
    } else {
      const err = validateFollow(s.hand, cards, this.trick.lead, ctx);
      if (err) return { error: err };
    }
    this.clearTimer();
    this.removeCards(seat, cards.map((c) => c.id));
    this.trick.plays.push({ seat, cards: sortHand(cards, ctx) });
    if (this.trick.plays.length < 4) {
      this.turn = (seat + 1) % 4;
      this.startTurnTimer();
      this.changed();
      return { ok: true };
    }
    this.finishTrick();
    return { ok: true };
  }

  /** 4 人出完：判赢家、算分；展示一会儿后开始下一轮或结算 */
  finishTrick() {
    const { plays, lead } = this.trick;
    const ctx = this.ctx;
    const winner = plays[trickWinner(plays, lead, ctx)].seat;
    const pts = sumPoints(plays.flatMap((p) => p.cards));
    const defender = team(winner) !== team(this.dealer);
    if (defender) this.defenderPoints += pts;
    this.trick.winner = winner;
    this.trick.points = pts;
    this.trickDone = true;
    this.turn = -1;
    const last = this.seats.every((x) => x.hand.length === 0);
    let kittyBonus = 0;
    if (last && defender) {
      kittyBonus = sumPoints(this.kitty) * kittyMultiplier(lead);
      this.defenderPoints += kittyBonus;
    }
    if (defender && pts) this.system(`${this.seats[winner].name} 拿下 ${pts} 分`);
    if (kittyBonus) this.system(`闲家抠底！底牌 ${sumPoints(this.kitty)} 分 ×${kittyMultiplier(lead)}，加 ${kittyBonus} 分`);
    this.changed();
    const round = this.roundNo;
    this.setTimer(this.cfg.trickShowMs, () => {
      if (this.phase !== 'playing' || this.roundNo !== round) return;
      this.lastTrick = { plays: this.trick.plays, winner, points: pts };
      if (last) this.endRound(kittyBonus);
      else this.newTrick(winner);
    });
  }

  /**
   * 一局结算：闲家得分 < 80 庄家升级，否则闲家上台（120 分起升级）。
   * 庄家打 A 守住即赢得整场比赛。
   */
  endRound(kittyBonus) {
    this.clearTimer();
    this.turn = -1;
    this.trick = null; // 桌面上清空，显示结算
    const pts = this.defenderPoints;
    const { winner, steps } = scoreResult(pts);
    const dealerTeam = team(this.dealer);
    const winTeam = winner === 'dealer' ? dealerTeam : 1 - dealerTeam;
    const before = this.teamLevels[winTeam];
    const matchWon = winner === 'dealer' && this.level === 14;
    this.teamLevels[winTeam] = Math.min(14, before + steps);
    // 趣豆结算：输方每人付 coins（余额不足时扣到 0 为止），赢方平分实际收到的
    const coins = this.cfg.coinPerStep * Math.max(1, steps);
    const uids = (t) => [0, 1, 2, 3].filter((i) => team(i) === t).map((i) => this.seats[i].userId);
    this.settleTeams(uids(winTeam), uids(1 - winTeam), coins);
    for (let i = 0; i < 4; i++) this.wallet.stat(this.seats[i].userId, 'shengji', team(i) === winTeam);
    this.roundResult = {
      dealer: this.dealer, dealerTeam, winTeam, defenderPoints: pts, kittyBonus,
      kitty: sortHand(this.kitty, this.ctx), kittyPoints: sumPoints(this.kitty),
      steps, levelFrom: before, levelTo: this.teamLevels[winTeam], coins, matchWon,
    };
    const name = TEAM_NAME[winTeam];
    // 下一局的庄家：庄家守住 → 庄家的对家；闲家上台 → 原庄家的下家
    this.dealer = winner === 'dealer' ? (this.dealer + 2) % 4 : (this.dealer + 1) % 4;
    if (matchWon) {
      this.phase = 'matchEnd';
      this.matchWinner = winTeam;
      if (this.cfg.matchBonus > 0 && !this.practice) {
        // 整场输赢：输方每人再付 matchBonus 给赢方（不是系统发的，避免刷豆）
        this.settleTeams(uids(winTeam), uids(1 - winTeam), this.cfg.matchBonus);
        this.system(`🎉 ${name} 打过 A，赢得整场比赛！输方每人再付 ${this.money(this.cfg.matchBonus)} 给赢方`);
      } else {
        this.system(`🎉 ${name} 打过 A，赢得整场比赛！`);
      }
      this.changed();
      // 等大家点“进入下一局”（倒计时 matchEndMs）开新的一场；那时有人掉线 / 离开就回到等待
      this.waitNext(() => {
        if (this.seats.every((s) => s && s.online)) this.startMatch();
        else this.abortMatch();
      }, this.cfg.matchEndMs);
      return;
    }
    this.system(winner === 'dealer'
      ? `闲家 ${pts} 分，庄家${name}守住，升 ${steps} 级，打到 ${levelLabel(this.teamLevels[winTeam])}`
      : `闲家 ${pts} 分，${name}上台${steps ? `并升 ${steps} 级，打到 ${levelLabel(this.teamLevels[winTeam])}` : ''}`);
    this.phase = 'roundEnd';
    this.changed();
    this.waitNext(() => this.startRound(), this.cfg.roundEndMs); // 等大家点“进入下一局”
  }

  // ======================================================================
  // 视图
  // ======================================================================

  /**
   * 某个玩家视角的状态。只包含自己的手牌；底牌只有庄家扣底时能看到哪几张是底牌，结算时公开。
   */
  stateFor(userId) {
    const me = this.seatOf(userId);
    const mine = me >= 0 ? this.seats[me] : null;
    const ctx = this.ctx;
    const bidding = this.phase === 'bidding';
    return {
      game: 'shengji',
      id: this.id,
      phase: this.phase,
      roundNo: this.roundNo,
      mySeat: me,
      level: this.level,
      trump: bidding ? undefined : this.trump, // 亮主阶段还没定主
      teamLevels: this.teamLevels,
      dealer: this.dealer,
      turn: this.turn,
      deadline: this.deadline,
      next: this.nextView(), // 结算画面“进入下一局”：{ ms, votes }，不在等待时为 null
      declaration: this.declaration && {
        seat: this.declaration.seat, suit: this.declaration.suit, count: this.declaration.count,
        strength: this.declaration.strength, cards: this.declaration.cards,
      },
      bidPassed: [...this.bidPassed],
      // 我现在能怎么亮主
      declareOptions: bidding && mine && !this.bidPassed.has(me)
        ? availableDeclarations(mine.hand, this.level, me, this.declaration).map(({ suit, count, strength }) => ({ suit, count, strength }))
        : [],
      kittyIds: this.phase === 'burying' && me === this.dealer ? this.kittyIds : null,
      // 庄家出牌时能看到自己扣的底牌
      myKitty: me === this.dealer && this.phase === 'playing' ? sortHand(this.kitty, ctx) : null,
      trick: this.trick && {
        plays: this.trick.plays, lead: this.trick.lead && { suit: this.trick.lead.suit, desc: this.trick.lead.desc },
        winner: this.trickDone ? this.trick.winner : null, points: this.trickDone ? this.trick.points : null,
      },
      lastTrick: this.lastTrick,
      defenderPoints: this.defenderPoints,
      seats: this.seats.map((s, i) => s && {
        userId: s.userId, name: s.name, avatar: s.avatar, online: s.online, ready: s.ready, bot: s.bot,
        team: team(i), cardCount: s.hand.length,
      }),
      hand: mine ? sortHand(mine.hand, bidding ? { level: this.level, trump: this.declaration?.suit === 'NT' ? null : this.declaration?.suit ?? null } : ctx) : [],
      roundResult: this.roundResult,
      matchWinner: this.matchWinner,
    };
  }
}
