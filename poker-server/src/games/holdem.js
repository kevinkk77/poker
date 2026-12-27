/**
 * @file 德州扑克（无限注）牌桌
 *
 * 一张牌桌就是一个状态机，阶段 phase 依次为：
 *
 *   waiting（等人）→ preflop（翻牌前）→ flop（翻牌）→ turn（转牌）→ river（河牌）→ showdown（摊牌/结算）
 *        ↑                                                                                │
 *        └──────────────────────── cleanup()：清理座位，满 2 人自动开下一手 ←───────────┘
 *
 * 任何阶段只剩一名未弃牌玩家时，直接把底池给他（awardUncontested），跳到结算。
 *
 * 筹码说明：
 *   - 入座时从趣豆钱包“带入”筹码（stack），离桌时把剩余 stack 退回钱包；
 *   - 每个玩家记录 bet（本轮下注额）与 total（本手累计投入），底池 = 所有人 total 之和；
 *   - 结算时用 total 计算主池与边池（buildPots），保证全下玩家只能赢自己能匹配的部分。
 *   - 人机对战（桌上有机器人）不结算：机器人入座时记下真人当时的筹码 practiceBase，
 *     离桌时按 practiceBase 退回；输光了自动补回；机器人都走了之后筹码恢复成 practiceBase。
 *
 * 下注轮的核心数据：
 *   - currentBet：本轮最高下注额
 *   - minRaise  ：最小加注幅度（上一次完整加注的幅度，至少一个大盲）
 *   - needAction：本轮还需要表态的座位集合；有人加注时，其余未全下玩家重新加入集合；
 *                 集合为空即本轮结束。
 */
import { BaseTable } from './base-table.js';
import { makeDecks, shuffle } from '../../../shared/cards.js';
import { bestHand, compareScore } from '../../../shared/holdem-eval.js';

/** 默认配置，可通过构造参数 opts.config 覆盖 */
export const HOLDEM_CONFIG = {
  maxSeats: 6, // 每桌座位数
  smallBlind: 10, // 小盲
  bigBlind: 20, // 大盲
  maxBuyIn: 2000, // 最大带入
  minBuyIn: 400, // 最少需要多少趣豆才能入座（20 个大盲）
  turnMs: 20000, // 每次行动的时限
  offlineTurnMs: 4000, // 掉线玩家的行动时限（超时自动过牌/弃牌，缩短等待）
  startDelayMs: 2500, // 满足开局条件后延迟多久发牌
  showdownMs: 5000, // 结算画面停留时间
};

export class HoldemTable extends BaseTable {
  /**
   * @param {object} opts 见 BaseTable；另外支持：
   * @param {object} [opts.config] 覆盖默认配置
   * @param {() => number} [opts.rand] 随机函数（测试时用固定种子）
   */
  constructor(opts) {
    const cfg = { ...HOLDEM_CONFIG, ...(opts.config || {}) };
    super({ ...opts, game: 'holdem', maxSeats: cfg.maxSeats });
    this.cfg = cfg;
    this.rand = opts.rand || Math.random;
    this.phase = 'waiting'; // 当前阶段：waiting | preflop | flop | turn | river | showdown
    this.button = -1; // 庄家按钮所在座位（-1 表示还没开过局）
    this.board = []; // 公共牌
    this.deck = []; // 剩余牌堆（从末尾 pop 发牌）
    this.turn = -1; // 当前该谁行动（座位下标），-1 表示无人需要行动
    this.currentBet = 0; // 本轮最高下注额
    this.minRaise = cfg.bigBlind; // 最小加注幅度
    this.needAction = new Set(); // 本轮还需要表态的座位
    this.result = null; // 本手结算结果 { winners: [{seat, amount, hand, rake?}], showCards: [座位...] }；rake：从这手净赢的筹码里扣的服务费
    this.handNo = 0; // 手数编号，用于让过期的计时器回调失效
    this.startPending = false; // 是否已安排了“延迟开局”
  }

  /** 除 waiting 外都算游戏中 */
  isPlaying() {
    return this.phase !== 'waiting';
  }

  /**
   * 查找用户座位。与基类不同：已离开（left=true）但本手尚未结束的“幽灵座位”不算。
   */
  seatOf(userId) {
    return this.seats.findIndex((s) => s && s.userId === userId && !s.left);
  }

  // ======================================================================
  // 座位
  // ======================================================================

  /**
   * 入座：从钱包扣除带入筹码，满 2 人后自动开局。德州允许在牌局进行中入座，下一手开始参与。
   *
   * @param {{id:number,nickname:string,avatar:number}} user 用户
   * @param {number|null} seatIdx 指定座位；null 表示坐第一个空位
   */
  sit(user, seatIdx) {
    if (this.seatOf(user.id) >= 0) return { error: '你已在本桌' };
    if (seatIdx == null) seatIdx = this.seats.findIndex((s) => !s);
    if (seatIdx < 0 || seatIdx >= this.maxSeats || this.seats[seatIdx]) return { error: '座位已被占用' };
    const balance = this.wallet.balance(user.id);
    if (balance < this.cfg.minBuyIn) return { error: `${this.currency}不足，至少需要 ${this.money(this.cfg.minBuyIn)}` };
    const buyIn = Math.min(balance, this.cfg.maxBuyIn); // 有多少带多少，最多 maxBuyIn
    this.wallet.take(user.id, buyIn);
    this.seats[seatIdx] = {
      userId: user.id, name: user.nickname, avatar: user.avatar, online: true,
      bot: !!user.bot, // 是否为机器人
      stack: buyIn, // 桌上剩余筹码
      inHand: false, // 是否参与当前这一手
      folded: false, // 是否已弃牌
      allIn: false, // 是否已全下
      bet: 0, // 本轮（当前这条街）下注额
      total: 0, // 本手累计投入
      hole: [], // 两张底牌
      lastAction: null, // 最近一次操作的文字，用于界面显示
      left: false, // 本手中途离开的标记（座位保留到本手结束，用于正确计算底池）
    };
    this.system(`${user.nickname} 坐下，带入 ${this.money(buyIn)}`);
    this.syncPractice();
    this.maybeStart();
    this.changed();
    return { ok: true, seat: seatIdx };
  }

  /**
   * 离桌：如果正在本手中则先自动弃牌；剩余筹码立即退回钱包。
   * 本手进行中时座位标记为 left，等本手结束后再真正清空（因为他已投入的筹码仍在底池里）。
   */
  leave(userId) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '不在本桌' };
    const s = this.seats[i];
    const inLiveHand = this.isPlaying() && this.phase !== 'showdown' && s.inHand && !s.folded;
    if (inLiveHand) this.fold(i, '离开');
    const out = this.cashOut(s);
    this.system(`${s.name} 离开，带走 ${this.money(out)}`);
    if (this.isPlaying() && s.inHand) s.left = true; // 本手结束后再移除
    else this.seats[i] = null;
    this.syncPractice();
    this.changed();
    return { ok: true };
  }

  /**
   * 上线/掉线。
   * 掉线时：不在牌局中就直接离桌；在牌局中则保留座位（轮到他时超时自动处理），本手结束后离桌。
   *
   * @returns {boolean} 玩家是否仍在桌上
   */
  setOnline(userId, online) {
    const i = this.seatOf(userId);
    if (i < 0) return false;
    const s = this.seats[i];
    s.online = online;
    if (!online && !(this.isPlaying() && s.inHand)) {
      this.leave(userId);
      return false;
    }
    // 正轮到他时掉线：用更短的掉线时限重新计时，不让其他人干等
    if (!online && this.turn === i) this.startTurnTimer();
    this.changed();
    return true;
  }

  // ======================================================================
  // 牌局流程
  // ======================================================================

  /**
   * 把座位上的筹码退回钱包，返回退回的数额。
   * 人机对战中的真人按 practiceBase 退（不结算输赢）；机器人走结算钱包（人机对战时不生效）。
   */
  cashOut(s) {
    const out = s.practiceBase ?? s.stack;
    (s.bot ? this.wallet : this.bank).give(s.userId, out);
    s.stack = 0;
    delete s.practiceBase;
    return out;
  }

  /**
   * 同步人机对战状态：
   *   - 桌上有机器人：给还没记录的真人记下当前筹码 practiceBase；
   *   - 机器人都走了且不在一手牌中：真人筹码恢复成 practiceBase。
   */
  syncPractice() {
    const practice = this.practice;
    for (const s of this.seats) {
      if (!s || s.bot || s.left) continue;
      if (practice) s.practiceBase ??= s.stack;
      else if (s.practiceBase != null && this.phase === 'waiting') {
        s.stack = s.practiceBase;
        delete s.practiceBase;
      }
    }
  }

  /**
   * 关服 / 崩溃时每个真人应退的趣豆：桌上筹码；一手牌还没结算时这手作废，加回本手投进底池的（total）。
   * 中途离开的座位筹码已经退了，只剩投进底池的那部分。人机对战按 practiceBase（带入时的筹码）退。
   */
  heldMap() {
    const m = new Map();
    const live = !['waiting', 'showdown'].includes(this.phase);
    const practice = this.practice;
    for (const s of this.seats) {
      if (!s || s.bot) continue;
      const n = practice ? (s.left ? 0 : s.practiceBase ?? s.stack) : s.stack + (live && s.inHand ? s.total : 0);
      if (n) m.set(s.userId, n);
    }
    return m;
  }

  /** 可以参加下一手的座位（在座、未离开、还有筹码） */
  readyPlayers() {
    return this.seats
      .map((s, i) => (s && !s.left && s.stack > 0 ? i : -1))
      .filter((i) => i >= 0);
  }

  /** 若处于等待阶段且至少 2 人可玩，延迟一会儿后开局（给后来的人留入座时间） */
  maybeStart() {
    if (this.phase !== 'waiting' || this.startPending) return;
    if (this.readyPlayers().length < 2) return;
    this.startPending = true;
    this.setTimer(this.cfg.startDelayMs, () => {
      this.startPending = false;
      this.startHand();
    });
  }

  /**
   * 从 from 的下一个座位开始，顺时针找第一个满足条件的座位。
   * @param {number} from 起始座位（不含自身）
   * @param {(seat:object, i:number) => boolean} pred 条件
   * @returns {number} 座位下标，找不到返回 -1
   */
  nextSeat(from, pred) {
    for (let k = 1; k <= this.maxSeats; k++) {
      const i = (from + k) % this.maxSeats;
      if (this.seats[i] && pred(this.seats[i], i)) return i;
    }
    return -1;
  }

  /** 开始新的一手：移动按钮、下盲注、发底牌、确定第一个行动者 */
  startHand() {
    const players = this.readyPlayers();
    if (players.length < 2) { this.phase = 'waiting'; this.changed(); return; }
    this.started(players.map((i) => this.seats[i].userId)); // 通知大厅开局
    this.handNo++;
    this.result = null;
    this.board = [];
    this.deck = shuffle(makeDecks(1), this.rand);
    // 重置所有座位的单手状态
    for (const s of this.seats) {
      if (!s) continue;
      Object.assign(s, { inHand: false, folded: false, allIn: false, bet: 0, total: 0, hole: [], lastAction: null, best: null });
    }
    for (const i of players) Object.assign(this.seats[i], { inHand: true, handStart: this.seats[i].stack }); // handStart：本手开始时的筹码，记战绩用
    const inHand = (s) => s.inHand;

    // 按钮顺时针移到下一个参与者；第一手随机选一个起点
    this.button = this.nextSeat(this.button < 0 ? Math.floor(this.rand() * this.maxSeats) : this.button, inHand);

    // 确定大小盲：两人单挑时按钮位是小盲；多人时按钮后第一位小盲、第二位大盲
    let sb, bb;
    if (players.length === 2) {
      sb = this.button;
      bb = this.nextSeat(sb, inHand);
    } else {
      sb = this.nextSeat(this.button, inHand);
      bb = this.nextSeat(sb, inHand);
    }
    this.sbSeat = sb;
    this.bbSeat = bb;

    // 发底牌：每人一张，发两圈（和真实发牌顺序一致）
    for (let r = 0; r < 2; r++) {
      for (const i of players) this.seats[i].hole.push(this.deck.pop());
    }

    // 下盲注（筹码不够时会自动全下）
    this.phase = 'preflop';
    this.putChips(sb, this.cfg.smallBlind);
    this.seats[sb].lastAction = '小盲';
    this.putChips(bb, this.cfg.bigBlind);
    this.seats[bb].lastAction = '大盲';
    this.currentBet = Math.max(this.seats[sb].bet, this.seats[bb].bet, this.cfg.bigBlind);
    this.minRaise = this.cfg.bigBlind;

    // 翻牌前所有未全下的参与者都需要表态（包括大盲，他有“过牌或加注”的权利）
    this.needAction = new Set(players.filter((i) => !this.seats[i].allIn));
    this.turn = -1;
    // 翻牌前从大盲的下一位开始行动（单挑时即按钮/小盲先行动）
    this.advanceFrom(bb);
  }

  /**
   * 让座位 i 投入筹码（不超过其剩余 stack），筹码用光则标记全下。
   * @returns {number} 实际投入的数量
   */
  putChips(i, amount) {
    const s = this.seats[i];
    const n = Math.min(amount, s.stack);
    s.stack -= n;
    s.bet += n;
    s.total += n;
    if (s.stack === 0) s.allIn = true;
    return n;
  }

  /** 本手中尚未弃牌的座位 */
  activeSeats() {
    return this.seats.map((s, i) => (s && s.inHand && !s.folded ? i : -1)).filter((i) => i >= 0);
  }

  /**
   * 推进流程：从 from 之后找下一个需要行动的人。
   *   - 只剩一人未弃牌 → 直接赢得底池
   *   - 本轮没人需要再表态 → 进入下一条街
   *   - 否则轮到下一个需要表态的人，并开始计时
   */
  advanceFrom(from) {
    const active = this.activeSeats();
    if (active.length === 1) return this.awardUncontested(active[0]);
    if (this.needAction.size === 0) return this.nextStreet();
    this.turn = this.nextSeat(from, (s, i) => this.needAction.has(i));
    this.startTurnTimer();
    this.changed();
  }

  /** 为当前行动者开始倒计时，超时自动过牌（能过就过）或弃牌 */
  startTurnTimer() {
    const s = this.seats[this.turn];
    const ms = s && s.online && !s.left ? this.cfg.turnMs : this.cfg.offlineTurnMs;
    // 记录设置计时器时的“轮次”和“手数”，回调时若已变化说明计时器已过期
    const turnAt = this.turn;
    const hand = this.handNo;
    this.setTimer(ms, () => {
      if (this.turn !== turnAt || this.handNo !== hand) return;
      const seat = this.seats[turnAt];
      if (seat.bet >= this.currentBet) this.applyAction(turnAt, { type: 'check' });
      else this.applyAction(turnAt, { type: 'fold' });
    });
  }

  /**
   * 弃牌。可能是玩家主动弃牌、超时，或中途离开导致的自动弃牌（此时可能并没轮到他）。
   * @param {number} i 座位
   * @param {string} [why='弃牌'] 显示的文字
   */
  fold(i, why = '弃牌') {
    const s = this.seats[i];
    s.folded = true;
    s.lastAction = why;
    this.needAction.delete(i);
    if (this.turn === i) {
      // 正轮到他：流程继续往下走
      this.clearTimer();
      this.advanceFrom(i);
    } else if (this.activeSeats().length === 1) {
      // 不是他的回合，但他弃牌后只剩一人：直接结算
      this.clearTimer();
      this.awardUncontested(this.activeSeats()[0]);
    }
  }

  /**
   * 玩家操作入口（来自客户端），做基本校验后交给 applyAction。
   * @param {number} userId
   * @param {{type:'fold'|'check'|'call'|'raise'|'allin', amount?:number}} action
   *        raise 的 amount 表示“加注到”的总额（本轮下注总数），不是增加的数量
   */
  act(userId, action) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '你不在本桌' };
    if (!['preflop', 'flop', 'turn', 'river'].includes(this.phase)) return { error: '当前不能操作' };
    if (this.turn !== i) return { error: '还没轮到你' };
    return this.applyAction(i, action);
  }

  /**
   * 当前行动者可以做的操作，供前端显示按钮。
   * @returns {{canCheck:boolean,toCall:number,canRaise:boolean,minRaiseTo:number,maxRaiseTo:number}|null}
   */
  legalActions(i) {
    const s = this.seats[i];
    if (!s || this.turn !== i) return null;
    const toCall = Math.max(0, this.currentBet - s.bet); // 跟注还需要投入多少
    const maxTo = s.bet + s.stack; // 全下时本轮总下注额
    // 最小“加注到”：无人下注时为一个大盲，否则为 当前最高注 + 最小加注幅度
    const minTo = Math.min(maxTo, this.currentBet === 0 ? this.cfg.bigBlind : this.currentBet + this.minRaise);
    return {
      canCheck: toCall === 0,
      toCall: Math.min(toCall, s.stack),
      canRaise: maxTo > this.currentBet,
      minRaiseTo: minTo,
      maxRaiseTo: maxTo,
    };
  }

  /**
   * 执行一个操作（玩家操作与超时自动操作都走这里）。
   * @returns {{ok:true}|{error:string}}
   */
  applyAction(i, action) {
    const s = this.seats[i];
    const toCall = this.currentBet - s.bet;
    switch (action.type) {
      case 'fold':
        this.clearTimer();
        this.fold(i);
        return { ok: true };
      case 'check':
        if (toCall > 0) return { error: '需要跟注，不能过牌' };
        s.lastAction = '过牌';
        break;
      case 'call': {
        if (toCall <= 0) { s.lastAction = '过牌'; break; } // 无需跟注时“跟注”等同过牌
        this.putChips(i, toCall); // 筹码不够时自动全下
        s.lastAction = s.allIn ? '全下' : '跟注';
        break;
      }
      case 'raise':
      case 'allin': {
        const maxTo = s.bet + s.stack;
        let to = action.type === 'allin' ? maxTo : Math.floor(Number(action.amount));
        if (!Number.isFinite(to)) return { error: '金额无效' };
        if (to > maxTo) to = maxTo;
        if (to <= this.currentBet) {
          // 全下但金额还不够跟注：只算跟注全下，不构成加注
          if (to === maxTo) {
            this.putChips(i, to - s.bet);
            s.lastAction = '全下';
            break;
          }
          return { error: '加注金额太小' };
        }
        const minTo = this.currentBet === 0 ? this.cfg.bigBlind : this.currentBet + this.minRaise;
        // 加注不足最小额度是不允许的，除非是全下
        if (to < minTo && to < maxTo) return { error: `最少加注到 ${minTo}` };
        const raiseBy = to - this.currentBet; // 本次加注幅度
        this.putChips(i, to - s.bet);
        if (raiseBy >= this.minRaise) this.minRaise = raiseBy; // 完整加注才更新最小加注幅度
        this.currentBet = to;
        // 有人加注后，其他未全下、未弃牌的玩家都需要重新表态
        for (const j of this.activeSeats()) {
          if (j !== i && !this.seats[j].allIn) this.needAction.add(j);
        }
        // raiseBy === to 说明加注前本轮无人下注，显示为“下注”
        s.lastAction = s.allIn ? '全下' : this.currentBet === to && raiseBy === to ? '下注' : '加注';
        break;
      }
      default:
        return { error: '未知操作' };
    }
    this.clearTimer();
    this.needAction.delete(i); // 他已表态
    this.advanceFrom(i);
    return { ok: true };
  }

  /** 一条街结束：清空每人本轮下注额（筹码已计入 total，即进入底池），重置下注轮数据 */
  collectBets() {
    for (const s of this.seats) if (s) s.bet = 0;
    this.currentBet = 0;
    this.minRaise = this.cfg.bigBlind;
  }

  /**
   * 进入下一条街：翻牌发 3 张、转牌和河牌各 1 张（每次先烧一张），河牌之后进入摊牌。
   * 若可继续下注的人少于 2 个（其余都全下了），不再下注，每隔一会儿自动发下一张直到摊牌。
   */
  nextStreet() {
    this.collectBets();
    const order = ['preflop', 'flop', 'turn', 'river'];
    const idx = order.indexOf(this.phase);
    if (idx === 3) return this.showdown();
    this.phase = order[idx + 1];
    this.deck.pop(); // 烧牌
    const n = this.phase === 'flop' ? 3 : 1;
    for (let k = 0; k < n; k++) this.board.push(this.deck.pop());
    // 新的一条街，清掉还能行动的玩家上一条街的操作文字
    for (const s of this.seats) if (s && s.inHand && !s.folded && !s.allIn) s.lastAction = null;
    const canAct = this.activeSeats().filter((i) => !this.seats[i].allIn);
    if (canAct.length < 2) {
      // 无人可再下注，直接发完公共牌（间隔 1.2 秒，便于玩家看清）
      this.needAction = new Set();
      this.turn = -1;
      this.changed();
      this.setTimer(1200, () => this.nextStreet());
      return;
    }
    this.needAction = new Set(canAct);
    this.turn = -1;
    // 翻牌后从按钮的下一位开始行动
    this.advanceFrom(this.button);
  }

  /**
   * 计算主池与边池。
   *
   * 做法：取所有未弃牌玩家的累计投入额 total 作为“档位”，从低到高切分：
   * 每一档的金额 = 所有人（包括已弃牌者）在该档区间内的投入之和，
   * 有资格争夺该档的是投入额 ≥ 该档位的未弃牌玩家。
   *
   * 例：A 全下 500，B 全下 1000，C 投入 2000
   *   → 主池 1500（ABC 争）、边池 1000（BC 争）、最后 1000 只有 C 有资格（相当于退回）。
   *
   * @returns {Array<{amount:number, eligible:number[]}>}
   */
  buildPots() {
    const contributors = this.seats
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => s && s.total > 0);
    const levels = [...new Set(contributors.filter(({ s }) => s.inHand && !s.folded).map(({ s }) => s.total))]
      .sort((a, b) => a - b);
    const pots = [];
    let prev = 0; // 上一档位
    for (const lvl of levels) {
      let amount = 0;
      for (const { s } of contributors) amount += Math.max(0, Math.min(s.total, lvl) - prev);
      const eligible = contributors.filter(({ s }) => s.inHand && !s.folded && s.total >= lvl).map(({ i }) => i);
      if (amount > 0) pots.push({ amount, eligible });
      prev = lvl;
    }
    // 弃牌者投入超过所有在局者最高档位的部分（理论上不会出现），并入最后一个池，避免筹码丢失
    let extra = 0;
    for (const { s } of contributors) extra += Math.max(0, s.total - prev);
    if (extra && pots.length) pots[pots.length - 1].amount += extra;
    return pots;
  }

  /** 底池总额 = 所有人本手累计投入之和 */
  potTotal() {
    return this.seats.reduce((n, s) => n + (s ? s.total : 0), 0);
  }

  /** 其他人都弃牌，最后一人无需亮牌直接赢得整个底池 */
  awardUncontested(winner) {
    this.clearTimer();
    this.collectBets();
    const amount = this.potTotal();
    this.seats[winner].stack += amount;
    this.result = { winners: [{ seat: winner, amount, hand: null }], showCards: [] };
    this.system(`${this.seats[winner].name} 赢得底池 ${this.money(amount)}`);
    this.finishHand([winner]);
  }

  /** 摊牌：计算每人最佳牌型，按主池/边池分别比牌、分配筹码 */
  showdown() {
    this.clearTimer();
    this.phase = 'showdown';
    this.turn = -1;
    const active = this.activeSeats();
    for (const i of active) this.seats[i].best = bestHand([...this.seats[i].hole, ...this.board]);
    const pots = this.buildPots();
    const won = {}; // 座位 → 本手赢得的总额
    for (const pot of pots) {
      // 找出该池有资格者中牌最大的（可能多人平手）
      let best = null;
      let winners = [];
      for (const i of pot.eligible) {
        const sc = this.seats[i].best.score;
        const cmp = best ? compareScore(sc, best) : 1;
        if (cmp > 0) { best = sc; winners = [i]; } else if (cmp === 0) winners.push(i);
      }
      // 平分；除不尽的零头按“按钮之后的座位顺序”逐个多给 1
      const share = Math.floor(pot.amount / winners.length);
      let rem = pot.amount - share * winners.length;
      const ordered = winners.slice().sort((a, b) =>
        ((a - this.button + this.maxSeats) % this.maxSeats) - ((b - this.button + this.maxSeats) % this.maxSeats));
      for (const w of ordered) {
        const amt = share + (rem > 0 ? 1 : 0);
        if (rem > 0) rem--;
        this.seats[w].stack += amt;
        won[w] = (won[w] || 0) + amt;
      }
    }
    const winners = Object.keys(won).map(Number);
    this.result = {
      winners: winners.map((w) => ({ seat: w, amount: won[w], hand: this.seats[w].best.name })),
      showCards: active, // 摊牌时所有未弃牌者亮牌
    };
    for (const w of winners) {
      this.system(`${this.seats[w].name} 以【${this.seats[w].best.name}】赢得 ${this.money(won[w])}`);
    }
    this.finishHand(winners);
  }

  /**
   * 一手结束：赢家按这手的净赢筹码扣服务费（直接从筹码里扣），记录战绩，停留在结算画面，稍后清理并开始下一手
   */
  finishHand(winners) {
    for (const [i, s] of this.seats.entries()) {
      if (!s || !s.inHand) continue;
      const profit = s.stack - (s.handStart ?? s.stack);
      // 本手开始前的趣豆 = 钱包 + 这手开始时的筹码（免服务费门槛按它判断）
      const rake = s.bot ? 0 : this.rakeOf(s.userId, profit, this.wallet.balance(s.userId) + (s.handStart ?? s.stack));
      if (rake > 0) {
        s.stack -= rake;
        const w = this.result?.winners.find((x) => x.seat === i);
        if (w) w.rake = rake;
      }
      this.wallet.stat(s.userId, 'holdem', winners.some((w) => this.seats[w] === s), profit - rake, undefined, rake);
    }
    this.phase = 'showdown';
    this.turn = -1;
    this.needAction = new Set();
    this.changed();
    this.setTimer(this.cfg.showdownMs, () => this.cleanup());
  }

  /**
   * 结算画面结束后清理：
   *   - 中途离开的“幽灵座位”清空
   *   - 掉线玩家退回筹码并离桌
   *   - 筹码输光的玩家离桌
   * 然后回到等待阶段，人数够就自动开下一手。
   * onRemoved 回调由大厅设置，用于同步“用户在哪张桌”的记录并通知客户端。
   */
  cleanup() {
    this.phase = 'waiting';
    for (let i = 0; i < this.maxSeats; i++) {
      const s = this.seats[i];
      if (!s) continue;
      if (s.left) { this.seats[i] = null; continue; }
      if (!s.online) {
        this.cashOut(s);
        this.seats[i] = null;
        this.onRemoved?.(s.userId, this);
        continue;
      }
      if (s.stack <= 0 && s.practiceBase != null && this.practice) {
        s.stack = s.practiceBase; // 人机对战不结算：输光了直接补回
        this.system(`${s.name} 筹码输光，人机对战自动补回 ${this.money(s.stack)}`);
      }
      if (s.stack <= 0) {
        this.system(`${s.name} 筹码输光，自动离桌`);
        this.seats[i] = null;
        this.onRemoved?.(s.userId, this);
        continue;
      }
      Object.assign(s, { inHand: false, folded: false, allIn: false, bet: 0, total: 0, hole: [], lastAction: null, best: null });
    }
    this.board = [];
    this.result = null;
    this.turn = -1;
    this.syncPractice();
    this.changed();
    this.maybeStart();
  }

  // ======================================================================
  // 视图
  // ======================================================================

  /**
   * 生成某个玩家视角的牌桌状态（发送给客户端）。
   * 安全要点：只有自己的底牌、以及摊牌时亮出的底牌会被包含；其他人的底牌一律为 null。
   */
  stateFor(userId) {
    const me = this.seatOf(userId);
    const reveal = new Set(this.result ? this.result.showCards : []);
    return {
      game: 'holdem',
      id: this.id,
      phase: this.phase,
      handNo: this.handNo,
      config: { smallBlind: this.cfg.smallBlind, bigBlind: this.cfg.bigBlind },
      mySeat: me,
      button: this.button,
      sbSeat: this.sbSeat,
      bbSeat: this.bbSeat,
      turn: this.turn,
      deadline: this.deadline,
      board: this.board,
      pot: this.potTotal(),
      currentBet: this.currentBet,
      seats: this.seats.map((s, i) => s && {
        userId: s.userId, name: s.name, avatar: s.avatar, online: s.online, left: s.left, bot: s.bot,
        stack: s.stack, bet: s.bet, inHand: s.inHand, folded: s.folded, allIn: s.allIn,
        lastAction: s.lastAction,
        cardCount: s.hole.length,
        hole: i === me || reveal.has(i) ? s.hole : null,
        handName: reveal.has(i) && s.best ? s.best.name : null,
      }),
      legal: me >= 0 ? this.legalActions(me) : null, // 轮到我时可做的操作
      result: this.result,
    };
  }
}
