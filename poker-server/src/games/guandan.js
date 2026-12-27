/**
 * @file 掼蛋牌桌
 *
 * 4 人两队：座位 0、2 为红队，座位 1、3 为蓝队（对家坐对面）。两副牌，从 2 打到 A。
 *
 * 阶段 phase：
 *
 *   waiting（等 4 人准备）
 *      │ 四人都准备 → startMatch()
 *      ▼
 *   ┌→ startRound() 发牌 ──（第 2 局起）→ tribute（进贡/还贡）──┐
 *   │        │（第 1 局或抗贡）                                   │
 *   │        ▼                                                    ▼
 *   │     playing（轮流出牌）←─────────────────────────────────────┘
 *   │        │ 名次已能确定胜负 → endRound()
 *   │        ▼
 *   └── roundEnd（结算画面：离开牌局 / 进入下一局，都点了或倒计时结束开下一局）
 *            │ 过 A 成功
 *            ▼
 *        matchEnd（整场比赛结束）→ 都点了“再来一场”或倒计时结束开新的一场；有人离开则回到 waiting
 *
 * 出牌规则的计算全部来自 shared/guandan-rules.js，本文件只管流程与状态。
 */
import { BaseTable } from './base-table.js';
import { makeDecks, shuffle, cardLabel } from '../../../shared/cards.js';
import {
  chooseInterpretation, findPlays, sortHand, tributeCard, canReturn, isWild,
  upgradeFor, describePlay, levelLabel, power,
} from '../../../shared/guandan-rules.js';

/** 默认配置，可通过构造参数 opts.config 覆盖 */
export const GUANDAN_CONFIG = {
  turnMs: 30000, // 出牌时限
  offlineTurnMs: 2000, // 掉线玩家托管时的出牌时限
  tributeMs: 20000, // 还贡时限
  roundEndMs: 5000, // 每局结算画面上“进入下一局”的倒计时（所有真人都点了就提前开）
  matchEndMs: 5000, // 整场结束后“进入下一局”（开新的一场）的倒计时
  coinPerStep: 50, // 每升一级，胜方每人赢、负方每人输的趣豆
  matchBonus: 500, // 整场比赛的额外输赢：输方每人再付给赢方（余额不足有多少付多少）
  escapePenalty: 300, // 比赛中途离开的罚款
};

/** 座位所属队伍：0=红队（座位 0、2），1=蓝队（座位 1、3） */
const team = (seat) => seat % 2;

export class GuandanTable extends BaseTable {
  /**
   * @param {object} opts 见 BaseTable；另外支持 opts.config（覆盖配置）、opts.rand（随机函数）
   */
  constructor(opts) {
    super({ ...opts, game: 'guandan', maxSeats: 4 });
    this.cfg = { ...GUANDAN_CONFIG, ...(opts.config || {}) };
    this.rand = opts.rand || Math.random;
    this.resetMatchState();
  }

  /** 重置整场比赛的状态（新比赛开始或比赛中止时调用） */
  resetMatchState() {
    this.phase = 'waiting'; // waiting | tribute | playing | roundEnd | matchEnd
    this.teamLevels = [2, 2]; // 两队各自打到几（2..14）
    this.levelTeam = null; // 本局打的是哪一队的级（上一局的胜方）；第一局为 null，打 2
    this.prevFinish = null; // 上一局的名次（座位号数组），用于决定进贡
    this.roundNo = 0; // 第几局
    this.finishOrder = []; // 本局出完牌的先后顺序（座位号）
    this.turn = -1; // 当前该谁出牌
    this.lastPlay = null; // 本轮最近一次出牌 { seat, cards, play, desc }；为 null 表示当前玩家首出
    this.passCount = 0; // 自最近一次出牌以来连续“不出”的人数
    this.tribute = null; // 进贡信息 { anti, gives:[{from,to,card}], returns:[{from,to,card}], leader }
    this.roundResult = null; // 上一局结算信息（显示用）
    this.matchWinner = null; // 整场比赛的获胜队
  }

  /** 当前打的级牌点数 */
  get level() {
    return this.levelTeam == null ? 2 : this.teamLevels[this.levelTeam];
  }

  isPlaying() {
    return this.phase !== 'waiting';
  }

  // ======================================================================
  // 座位
  // ======================================================================

  /** 入座：只有在等待阶段才能入座（比赛中途不能换人） */
  sit(user, seatIdx) {
    if (this.seatOf(user.id) >= 0) return { error: '你已在本桌' };
    if (this.phase !== 'waiting') return { error: '本桌牌局进行中' };
    if (seatIdx == null) seatIdx = this.seats.findIndex((s) => !s);
    if (seatIdx < 0 || seatIdx >= 4 || this.seats[seatIdx]) return { error: '座位已被占用' };
    this.seats[seatIdx] = {
      userId: user.id, name: user.nickname, avatar: user.avatar, online: true,
      bot: !!user.bot, // 是否为机器人
      ready: false, // 是否已准备
      hand: [], // 手牌
      finished: 0, // 本局名次：0=还没出完，1=头游 2=二游 3=三游 4=末游
      lastAction: null, // 本轮最近一次操作 { type:'play', cards, desc } 或 { type:'pass' }
    };
    this.system(`${user.nickname} 加入${seatIdx % 2 === 0 ? '红' : '蓝'}队`);
    this.changed();
    return { ok: true, seat: seatIdx };
  }

  /**
   * 离开。比赛进行中离开视为逃跑：扣罚趣豆，并中止整场比赛。
   * 如果同桌其他人都是机器人（人机对战），离开不扣豆。
   */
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

  /**
   * 中止/结束比赛，回到等待阶段：掉线的玩家被移出，其余玩家取消准备、清空手牌。
   */
  abortMatch() {
    this.clearTimer();
    this.resetMatchState();
    for (let i = 0; i < 4; i++) {
      const s = this.seats[i];
      if (!s) continue;
      if (!s.online) { this.seats[i] = null; this.onRemoved?.(s.userId, this); continue; }
      Object.assign(s, { ready: false, hand: [], finished: 0, lastAction: null });
    }
  }

  /**
   * 上线/掉线。
   *   - 等待阶段掉线：直接离开
   *   - 比赛中掉线：保留座位并托管（超时很短，自动出牌/不出），重连后恢复
   *   - 真人都掉线了（剩下的都是机器人或离线玩家）：中止比赛
   * @returns {boolean} 玩家是否仍在桌上
   */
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
    // 正轮到他时掉线/重连：按新的在线状态重新计时
    if (this.phase === 'playing' && this.turn === i) this.startTurnTimer();
    this.changed();
    return true;
  }

  /** 切换准备状态；四人都准备好时开始比赛 */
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

  /** 开始一整场比赛（两队都从 2 打起） */
  startMatch() {
    this.resetMatchState();
    this.system('四人到齐，比赛开始！从 2 打起');
    this.startRound();
  }

  /** 开始新的一局：洗牌、每人发 27 张；第一局随机首出，之后先进贡 */
  startRound() {
    this.started(this.seats.filter(Boolean).map((s) => s.userId)); // 通知大厅开局
    this.roundNo++;
    this.roundResult = null;
    this.finishOrder = [];
    this.lastPlay = null;
    this.passCount = 0;
    this.tribute = null;
    const deck = shuffle(makeDecks(2, true), this.rand); // 两副牌含王，共 108 张
    for (let i = 0; i < 4; i++) {
      Object.assign(this.seats[i], { hand: deck.slice(i * 27, i * 27 + 27), finished: 0, lastAction: null });
    }
    this.system(`第 ${this.roundNo} 局，打 ${levelLabel(this.level)}`);
    if (this.prevFinish) this.doTribute();
    else this.beginPlay(Math.floor(this.rand() * 4));
  }

  /**
   * 进贡。根据上一局名次：
   *   - 单贡：末游向头游进贡 1 张；
   *   - 双贡：上一局头游、二游同队（双上）时，输方两人都要进贡，较大的贡牌给头游，较小的给二游；
   *   - 抗贡：进贡方手里合计有两张大王时免贡，由上一局头游首出。
   * 进贡牌自动选择（除逢人配外最大的牌），还贡牌由收贡者选择（见 returnTribute）。
   */
  doTribute() {
    const fo = this.prevFinish;
    const double = team(fo[0]) === team(fo[1]);
    const givers = double ? [fo[2], fo[3]] : [fo[3]];
    const receivers = double ? [fo[0], fo[1]] : [fo[0]];

    // 抗贡判断
    const bigJokers = givers.reduce((n, g) => n + this.seats[g].hand.filter((c) => c.rank === 17).length, 0);
    if (bigJokers >= 2) {
      this.tribute = { anti: true, gives: [], returns: [] };
      this.system('抗贡！手握两张大王，免于进贡');
      this.beginPlay(fo[0]);
      return;
    }

    const L = this.level;
    // 每个进贡者选出贡牌，按贡牌大小排序后依次给到头游、二游
    let gives = givers.map((g) => ({ from: g, card: tributeCard(this.seats[g].hand, L) }));
    gives.sort((a, b) => power(b.card.rank, L) - power(a.card.rank, L));
    gives = gives.map((g, k) => ({ ...g, to: receivers[k] }));
    for (const g of gives) {
      this.removeCards(g.from, [g.card.id]);
      this.seats[g.to].hand.push(g.card);
      this.system(`${this.seats[g.from].name} 向 ${this.seats[g.to].name} 进贡 ${cardLabel(g.card)}`);
    }
    this.tribute = {
      anti: false,
      gives,
      // 每个收贡者都要还一张牌给向自己进贡的人；card 为 null 表示还没还
      returns: gives.map((g) => ({ from: g.to, to: g.from, card: null })),
      // 还贡完成后由进贡最大的人首出
      leader: gives[0].from,
    };
    this.phase = 'tribute';
    this.turn = -1;
    this.setTimer(this.cfg.tributeMs, () => this.autoReturns()); // 超时自动还最小的牌
    this.changed();
  }

  /**
   * 某座位可用于还贡的牌：优先 10 及以下的牌；若一张都没有，则任何非逢人配的牌都可以。
   */
  returnable(seat) {
    const hand = this.seats[seat].hand;
    const ok = hand.filter((c) => canReturn(c, this.level));
    if (ok.length) return ok;
    return hand.filter((c) => !isWild(c, this.level));
  }

  /**
   * 还贡：收贡者选一张牌还给进贡者。所有人都还完后开始出牌。
   * @param {number} seat 收贡者座位
   * @param {number} cardId 要还的牌
   */
  returnTribute(seat, cardId) {
    const r = this.tribute?.returns.find((x) => x.from === seat && !x.card);
    if (!r) return { error: '无需还贡' };
    const card = this.returnable(seat).find((c) => c.id === cardId);
    if (!card) return { error: '还贡需选择 10 及以下的牌' };
    this.removeCards(seat, [card.id]);
    this.seats[r.to].hand.push(card);
    r.card = card;
    this.system(`${this.seats[seat].name} 还贡 ${cardLabel(card)}`);
    if (this.tribute.returns.every((x) => x.card)) {
      this.clearTimer();
      this.beginPlay(this.tribute.leader);
    } else {
      this.changed();
    }
    return { ok: true };
  }

  /** 还贡超时：替还没还贡的人自动还一张牌力最小的牌 */
  autoReturns() {
    for (const r of this.tribute.returns) {
      if (r.card) continue;
      const pool = this.returnable(r.from).sort((a, b) => power(a.rank, this.level) - power(b.rank, this.level));
      this.returnTribute(r.from, pool[0].id);
    }
  }

  /** 进入出牌阶段，lead 为首出的座位 */
  beginPlay(lead) {
    this.phase = 'playing';
    this.turn = lead;
    this.lastPlay = null;
    this.passCount = 0;
    this.startTurnTimer();
    this.changed();
  }

  /** 手里还有牌的座位 */
  activeSeats() {
    return [0, 1, 2, 3].filter((i) => this.seats[i].hand.length > 0);
  }

  /** 从 from 的下一家开始，找下一个还有牌的座位（已出完牌的人跳过） */
  nextActive(from) {
    for (let k = 1; k <= 4; k++) {
      const i = (from + k) % 4;
      if (this.seats[i].hand.length > 0) return i;
    }
    return -1;
  }

  /** 为当前出牌者开始倒计时，超时自动托管出牌 */
  startTurnTimer() {
    const s = this.seats[this.turn];
    const ms = s.online ? this.cfg.turnMs : this.cfg.offlineTurnMs;
    // 记录当时的轮次与局数，回调时若已变化说明计时器已过期
    const at = this.turn;
    const round = this.roundNo;
    this.setTimer(ms, () => {
      if (this.phase !== 'playing' || this.turn !== at || this.roundNo !== round) return;
      this.autoPlay(at);
    });
  }

  /** 托管策略：首出时出最小的一手牌；跟牌时一律不出（简单稳妥，避免乱用炸弹） */
  autoPlay(seat) {
    if (!this.lastPlay) {
      const plays = findPlays(this.seats[seat].hand, this.level, null);
      const pick = plays.length ? plays[0].cards : [this.seats[seat].hand[0]];
      this.playCards(seat, pick.map((c) => c.id));
    } else {
      this.pass(seat);
    }
  }

  /** 从某座位手牌中移除指定 id 的牌 */
  removeCards(seat, ids) {
    const set = new Set(ids);
    this.seats[seat].hand = this.seats[seat].hand.filter((c) => !set.has(c.id));
  }

  /**
   * 玩家操作入口（来自客户端）。
   * @param {number} userId
   * @param {{type:'play', cardIds:number[]}|{type:'pass'}|{type:'return', cardId:number}} action
   */
  act(userId, action) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '你不在本桌' };
    if (action.type === 'return') {
      if (this.phase !== 'tribute') return { error: '当前不是还贡阶段' };
      return this.returnTribute(i, action.cardId);
    }
    if (this.phase !== 'playing') return { error: '当前不能出牌' };
    if (this.turn !== i) return { error: '还没轮到你' };
    if (action.type === 'play') return this.playCards(i, action.cardIds || []);
    if (action.type === 'pass') return this.pass(i);
    return { error: '未知操作' };
  }

  /**
   * 出牌。服务端是权威判定：校验牌确实在手里、牌型合法且能压过上家。
   * 出完最后一张牌时记录名次，并检查本局是否已经分出胜负。
   */
  playCards(seat, cardIds) {
    const s = this.seats[seat];
    const ids = [...new Set(cardIds)]; // 去重，防止客户端重复提交同一张牌
    const cards = ids.map((id) => s.hand.find((c) => c.id === id));
    if (!cards.length || cards.some((c) => !c)) return { error: '请选择要出的牌' };
    const play = chooseInterpretation(cards, this.level, this.lastPlay?.play || null);
    if (!play) return { error: this.lastPlay ? '牌型不对或压不过上家' : '牌型不合法' };
    this.clearTimer();
    // 新一轮首出时，清空桌面上大家上一轮的出牌显示
    if (!this.lastPlay) for (const x of this.seats) x.lastAction = null;
    this.removeCards(seat, ids);
    this.lastPlay = { seat, cards: sortHand(cards, this.level), play, desc: describePlay(play, this.level) };
    s.lastAction = { type: 'play', cards: this.lastPlay.cards, desc: this.lastPlay.desc };
    this.passCount = 0;
    if (s.hand.length === 0) {
      this.finishOrder.push(seat);
      s.finished = this.finishOrder.length;
      const names = ['头游', '二游', '三游', '末游'];
      this.system(`${s.name} 出完了牌，${names[s.finished - 1]}！`);
      if (this.checkRoundOver()) return { ok: true };
    }
    this.turn = this.nextActive(seat);
    this.startTurnTimer();
    this.changed();
    return { ok: true };
  }

  /**
   * 不出。判断这一轮是否结束：
   *   - 出牌者还有牌：其余所有还有牌的人都不出 → 出牌者继续首出；
   *   - 出牌者已经出完：所有还有牌的人都不出 → 由出牌者的对家“接风”首出
   *     （对家也出完了，则由出牌者下家首出）。
   */
  pass(seat) {
    if (!this.lastPlay) return { error: '你是首家，必须出牌' };
    this.clearTimer();
    this.seats[seat].lastAction = { type: 'pass' };
    this.passCount++;
    const lp = this.lastPlay.seat;
    const lastActive = this.seats[lp].hand.length > 0;
    // 需要多少人不出才算一轮结束
    const need = this.activeSeats().length - (lastActive ? 1 : 0);
    if (this.passCount >= need) {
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
   * 检查本局是否结束：
   *   - 头游、二游同队（双上）→ 立即结束；
   *   - 否则三人出完后结束（剩下一人是末游）。
   * 结束时把还没出完的人按剩余张数补进名次。
   * @returns {boolean} 是否已结束
   */
  checkRoundOver() {
    const fo = this.finishOrder;
    const done = (fo.length >= 2 && team(fo[0]) === team(fo[1])) || fo.length >= 3;
    if (!done) return false;
    const rest = [0, 1, 2, 3].filter((i) => !fo.includes(i))
      .sort((a, b) => this.seats[a].hand.length - this.seats[b].hand.length);
    for (const i of rest) {
      fo.push(i);
      this.seats[i].finished = fo.length;
    }
    this.endRound();
    return true;
  }

  /**
   * 一局结算：
   *   - 根据名次计算胜方和升级数（双上 3 级、头游+三游 2 级、头游+末游 1 级）；
   *   - 打 A 规则：胜方正在打自己的 A，且对家不是末游 → 过 A，赢得整场比赛；
   *     对家是末游则不算过 A，级数保持在 A；
   *   - 胜方每人赢、负方每人输 steps × coinPerStep 趣豆。
   */
  endRound() {
    this.clearTimer();
    this.turn = -1;
    const fo = this.finishOrder.slice();
    const { team: win, steps, partnerPos } = upgradeFor(fo);
    const before = this.teamLevels[win];
    const playingOwnA = this.levelTeam === win && this.level === 14;
    const matchWon = playingOwnA && partnerPos !== 3;
    if (!playingOwnA) this.teamLevels[win] = Math.min(14, before + steps); // 最多升到 A
    this.levelTeam = win; // 下一局打胜方的级
    this.prevFinish = fo; // 下一局据此进贡

    // 趣豆结算：输方每人付 delta（余额不足时扣到 0 为止），赢方平分实际收到的
    const delta = this.cfg.coinPerStep * steps;
    const uids = (t) => [0, 1, 2, 3].filter((i) => team(i) === t).map((i) => this.seats[i].userId);
    this.settleTeams(uids(win), uids(1 - win), delta);
    for (let i = 0; i < 4; i++) this.wallet.stat(this.seats[i].userId, 'guandan', team(i) === win);
    this.roundResult = {
      finishOrder: fo, team: win, steps, coins: delta,
      levelFrom: before, levelTo: this.teamLevels[win], matchWon,
      hands: this.seats.map((s) => sortHand(s.hand, this.level)), // 结束时各人剩余的牌
    };
    const teamName = win === 0 ? '红队' : '蓝队';
    if (matchWon) {
      this.phase = 'matchEnd';
      this.matchWinner = win;
      if (this.cfg.matchBonus > 0 && !this.practice) {
        // 整场输赢：输方每人再付 matchBonus 给赢方（不是系统发的，避免刷豆）
        this.settleTeams(uids(win), uids(1 - win), this.cfg.matchBonus);
        this.system(`🎉 ${teamName} 过 A，赢得整场比赛！输方每人再付 ${this.money(this.cfg.matchBonus)} 给赢方`);
      } else {
        this.system(`🎉 ${teamName} 过 A，赢得整场比赛！`);
      }
      this.changed();
      // 等大家点“进入下一局”（倒计时 matchEndMs）开新的一场；那时有人掉线 / 离开就回到等待
      this.waitNext(() => {
        if (this.seats.every((s) => s && s.online)) this.startMatch();
        else this.abortMatch();
      }, this.cfg.matchEndMs);
      return;
    }
    this.system(playingOwnA
      ? `${teamName} 本局获胜，但对家末游，未能过 A`
      : `${teamName} 获胜，升 ${steps} 级，打到 ${levelLabel(this.teamLevels[win])}`);
    this.phase = 'roundEnd';
    this.changed();
    this.waitNext(() => this.startRound(), this.cfg.roundEndMs); // 等大家点“进入下一局”
  }

  // ======================================================================
  // 视图
  // ======================================================================

  /**
   * 生成某个玩家视角的牌桌状态（发送给客户端）。
   * 安全要点：只包含自己的手牌（hand）；其他人只给出剩余张数 cardCount。
   */
  stateFor(userId) {
    const me = this.seatOf(userId);
    const L = this.level;
    const myReturn = me >= 0 && this.tribute?.returns.find((r) => r.from === me && !r.card);
    return {
      game: 'guandan',
      id: this.id,
      phase: this.phase,
      roundNo: this.roundNo,
      mySeat: me,
      level: L,
      teamLevels: this.teamLevels,
      levelTeam: this.levelTeam,
      turn: this.turn,
      deadline: this.deadline,
      next: this.nextView(), // 结算画面“进入下一局”：{ ms, votes }，不在等待时为 null
      lastPlay: this.lastPlay && { seat: this.lastPlay.seat, cards: this.lastPlay.cards, desc: this.lastPlay.desc, play: this.lastPlay.play },
      seats: this.seats.map((s, i) => s && {
        userId: s.userId, name: s.name, avatar: s.avatar, online: s.online, ready: s.ready, bot: s.bot,
        team: team(i), cardCount: s.hand.length, finished: s.finished, lastAction: s.lastAction,
      }),
      hand: me >= 0 && this.seats[me] ? sortHand(this.seats[me].hand, L) : [],
      tribute: this.tribute && {
        anti: this.tribute.anti,
        gives: this.tribute.gives, // 进贡牌对所有人公开
        returns: this.tribute.returns,
      },
      // 我需要还贡时：还给谁、哪些牌可以还
      mustReturn: myReturn ? { to: myReturn.to, allowed: this.returnable(me).map((c) => c.id) } : null,
      roundResult: this.roundResult,
      matchWinner: this.matchWinner,
    };
  }
}
