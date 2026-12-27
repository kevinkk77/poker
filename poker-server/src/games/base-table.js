/**
 * @file 牌桌基类
 *
 * 所有游戏的牌桌（德州、掼蛋，以后的斗地主等）都继承它。基类负责与具体玩法无关的部分：
 *   - 座位数组与按用户查找座位
 *   - 单个“当前计时器”（行动倒计时、开局延时等），并记录截止时间 deadline 供前端显示倒计时
 *   - 状态变化与系统消息的回调钩子（由大厅 Lobby 挂上，负责推送给客户端）
 *
 * 子类需要实现的接口（大厅会调用）：
 *   sit(user, seat)          入座，返回 { ok, seat } 或 { error }
 *   leave(userId)            离座
 *   setOnline(userId, flag)  上线/掉线；返回 false 表示玩家已被移出牌桌
 *   act(userId, action)      玩家操作
 *   stateFor(userId)         给某个玩家看的牌桌状态（需隐藏别人的手牌）
 *   ready(userId)            （可选）准备
 *
 * 人机对战（practice）：桌上有机器人时，this.wallet 的 take/give 不生效，输赢不结算趣豆；
 * 需要真实扣/退钱的地方（如德州离桌退回带入）用 this.bank。
 * 开局钩子：每局开始时子类调用 this.started(userIds)（通知大厅开局；入座费已取消，现在大厅不用它收费）。
 * 服务费：每局记战绩（this.wallet.stat）时，赢家按净盈利 × 费率（this.rakeFor(uid)，大厅按场次、VIP 设置）扣，
 * 见 shared/rake.js；德州的输赢在筹码里，自己从筹码扣好再把扣了多少传进来。
 *
 * 一局结束后（斗地主、麻将、掼蛋、升级）：子类调用 this.waitNext(start)，结算画面上显示
 * “离开牌局 / 进入下一局”两个按钮。真人点“进入下一局”走 ready() → voteNext()；
 * 所有真人都点了（机器人默认同意）立即开下一局，否则 NEXT_ROUND_MS 倒计时结束时自动开。
 */
import { money, CURRENCY } from '../../../shared/currency.js';
import { rakeOf } from '../../../shared/rake.js';

/** 上一个局号（全局递增，见 nextRoundId） */
let lastRoundId = 0;
/** 新局号：毫秒 × 1000 + 序号，跨重启也递增（不用注入的假时钟，测试里也不会重复） */
export function nextRoundId() {
  lastRoundId = Math.max(Date.now() * 1000, lastRoundId + 1);
  return lastRoundId;
}

/** 一局结束后，“进入下一局”按钮的倒计时 */
export const NEXT_ROUND_MS = 5000;

export class BaseTable {
  /**
   * @param {object} opts
   * @param {string} opts.game     游戏类型标识，如 'holdem'、'guandan'
   * @param {number} opts.id       桌号（同一游戏内唯一）
   * @param {number} opts.maxSeats 座位数
   * @param {object} opts.wallet   趣豆钱包接口：
   *                               { balance(uid), take(uid, n), give(uid, n), stat(uid, game, won) }
   * @param {object} [opts.clock]  可注入的计时器 { setTimeout, clearTimeout, now }，
   *                               测试时传入假时钟，可以瞬间“快进”而不用真的等待
   */
  constructor({ game, id, maxSeats, wallet, clock }) {
    this.game = game;
    this.id = id;
    this.maxSeats = maxSeats;
    /** 真实钱包（不受人机对战影响） */
    this.bank = wallet;
    /** 本局里每个玩家通过 this.wallet 实际进出的趣豆（记战绩时作为输赢数额，记完清零） */
    this.flow = new Map();
    /** 实际改余额并记到 flow（余额不足时钱包会扣到 0 为止，所以按前后余额差记） */
    const move = (uid, fn) => {
      const before = wallet.balance(uid);
      fn();
      this.flow.set(uid, (this.flow.get(uid) || 0) + wallet.balance(uid) - before);
    };
    /** 牌局结算用的钱包：人机对战时 take/give 不生效 */
    this.wallet = {
      balance: (uid) => wallet.balance(uid),
      take: (uid, n) => { if (!this.practice) move(uid, () => wallet.take(uid, n)); },
      give: (uid, n) => { if (!this.practice) move(uid, () => wallet.give(uid, n)); },
      /**
       * 记录战绩。delta 不传时用本局通过 this.wallet 进出的趣豆；德州的输赢在筹码里，要自己传。
       * 人机对战记为不结算（delta 0）。turnover：VIP 流水，和平台对赌的游戏传本局下注额；不传按 |delta| 算。
       * 服务费：赢了的从钱包里扣 rakeOf(净盈利, 费率)（刚赢进钱包，一定够扣）；raked 传了表示已经自己扣过（德州，
       * 这时 delta 是扣完后的）。传给大厅的 delta 是扣完服务费后的净输赢，rake 是服务费。
       */
      stat: (uid, g, won, delta, turnover, raked) => {
        const d = this.practice ? 0 : (delta ?? this.flow.get(uid) ?? 0);
        this.flow.delete(uid);
        let rake = this.practice ? 0 : raked || 0;
        if (raked == null && d > 0) {
          rake = this.rakeOf(uid, d);
          if (rake > 0) wallet.take(uid, rake);
        }
        const net = raked == null ? d - rake : d;
        this.round ??= { id: nextRoundId(), at: this.clock.now() }; // 没调 started 的局也给个局号
        wallet.stat(uid, g, won, {
          delta: net, rake, practice: this.practice, table: this.id, tier: this.tier, turnover, round: this.round.id, roundAt: this.round.at,
        });
      },
    };
    /** 座位数组，空位为 null，有人时为该游戏自定义的座位对象（至少包含 userId、name、avatar） */
    this.seats = Array(maxSeats).fill(null);
    this.clock = clock || { setTimeout, clearTimeout, now: () => Date.now() };
    /** 当前计时器句柄；同一时刻每张桌子只有一个计时器 */
    this.timer = null;
    /** 当前计时器的截止时间戳（毫秒），前端据此显示倒计时；无计时器时为 null */
    this.deadline = null;
    /** 状态变化回调，由大厅设置：牌桌状态有变化时调用，大厅据此推送给玩家 */
    this.onChange = () => {};
    /** 系统消息回调，由大厅设置：显示在牌桌聊天区的系统提示 */
    this.onMessage = () => {};
    /** 开局回调，由大厅设置：(table, userIds) => void */
    this.onStarted = () => {};
    /** 服务费率（百分比），由大厅按场次和 VIP 设置：(uid) => pct；单独测试牌桌时为 0 */
    this.rakeFor = () => 0;
    /** 押在桌上的趣豆变了（见 heldMap）：(uid, amount, table) => void，由大厅设置，存到用户记录里防崩溃丢钱 */
    this.onHeld = () => {};
    /** 上次报给大厅的押桌数额：uid → amount */
    this.heldSent = new Map();
  }

  /**
   * 现在关服（或崩溃）时，每个真人应该退回钱包的趣豆：uid → 数额（负数表示要扣回）。
   * 默认把本局通过 this.wallet 进出的趣豆原样退回（本局作废）；德州另外加上桌上的筹码（覆盖）。
   * @returns {Map<number, number>}
   */
  heldMap() {
    const m = new Map();
    if (this.practice) return m;
    for (const [uid, f] of this.flow) if (f) m.set(uid, -f);
    return m;
  }

  /** 押桌数额有变化的报给大厅（每次 changed 时检查） */
  syncHeld() {
    const now = this.heldMap();
    for (const [uid, n] of now) {
      if (this.heldSent.get(uid) !== n) this.onHeld(uid, n, this);
    }
    for (const uid of this.heldSent.keys()) {
      if (!now.has(uid)) this.onHeld(uid, 0, this);
    }
    this.heldSent = now;
  }

  /**
   * 某个玩家这一局赢了 profit 要收的服务费（人机对战、没赢不收）。
   * before：本局开始前的趣豆（免服务费门槛按它判断）；不传时按“现在钱包里的 − profit”算
   * （记战绩时赢的已经进了钱包）。德州的输赢在筹码里，要自己传。
   */
  rakeOf(uid, profit, before = this.wallet.balance(uid) - profit) {
    return this.practice ? 0 : rakeOf(profit, this.rakeFor(uid, before));
  }

  /** 是否人机对战：桌上有机器人（含本局中途离开、座位还没清空的机器人）时为 true，不结算趣豆 */
  get practice() {
    return this.seats.some((s) => s && s.bot);
  }

  /**
   * 一局结束：等真人点“进入下一局”，都点了或倒计时到了就执行 start。
   * 只在当前阶段有效：阶段变了（有人离开回到等待等）自动作废。
   * @param {Function} start 开下一局（里面自己判断人还齐不齐）
   * @param {number} [ms]
   */
  waitNext(start, ms = NEXT_ROUND_MS) {
    this.next = { phase: this.phase, start, ms, votes: new Set() };
    this.setTimer(ms, () => this.runNext());
    this.changed(); // 推送给前端，显示“进入下一局”按钮和倒计时
  }

  /** 当前是否在等大家进入下一局 */
  get nextOpen() {
    return !!this.next && this.next.phase === this.phase;
  }

  /** 真人点了“进入下一局” */
  voteNext(userId) {
    const i = this.seatOf(userId);
    if (i < 0 || !this.nextOpen) return { error: '当前不能进入下一局' };
    this.next.votes.add(i);
    if (this.seats.every((s, k) => !s || s.bot || this.next.votes.has(k))) this.runNext();
    else this.changed();
    return { ok: true };
  }

  /** 开下一局（倒计时到了，或所有真人都点了） */
  runNext() {
    const n = this.nextOpen ? this.next : null;
    this.next = null;
    if (!n) return;
    this.clearTimer();
    n.start();
    this.changed();
  }

  /** 给前端的“进入下一局”状态：{ ms 倒计时总长, votes 已点的座位 }；不在等待时为 null */
  nextView() {
    return this.nextOpen ? { ms: this.next.ms, votes: [...this.next.votes] } : null;
  }

  /** 子类在一局开始时调用：通知大厅这些玩家开始游戏了 */
  started(userIds) {
    /** 本局：局号和开局时间，记战绩时带上（game_history.round_id、rounds 表） */
    this.round = { id: nextRoundId(), at: this.clock.now() };
    this.onStarted(this, userIds);
  }

  /** 货币名称：趣豆 */
  get currency() {
    return CURRENCY.name;
  }

  /** 带单位的金额文字（系统消息用），如“200 趣豆” */
  money(n) {
    return money(n);
  }

  /**
   * 两队结算（掼蛋、升级、双扣）：输方每人付 amount（余额不足有多少付多少），赢方平分实际收到的总额
   * （除不尽的零头给赢方第一人）。赢方拿到的永远不超过输方实际付出的，不会凭空多出趣豆。
   * 人机对战时钱包不动钱，返回值照样按应付数额算（用于显示）。
   * @param {number[]} winUids
   * @param {number[]} loseUids
   * @param {number} amount 输方每人应付
   * @returns {Map<number, number>} 每人实际输赢
   */
  settleTeams(winUids, loseUids, amount) {
    const net = new Map();
    let pot = 0;
    for (const uid of loseUids) {
      const n = this.practice ? amount : Math.min(amount, this.wallet.balance(uid));
      if (n > 0) this.wallet.take(uid, n);
      pot += n;
      net.set(uid, -n);
    }
    const share = Math.floor(pot / winUids.length);
    const rest = pot - share * winUids.length;
    winUids.forEach((uid, i) => {
      const g = share + (i === 0 ? rest : 0);
      if (g > 0) this.wallet.give(uid, g);
      net.set(uid, g);
    });
    return net;
  }

  /**
   * 中途逃跑罚款：从真实钱包扣，最多扣到 0。
   * @returns {number} 实际扣除的数额
   */
  escapeFine(userId, amount) {
    if (this.dismissing) return 0; // 后台解散牌桌，不算逃跑
    const fine = Math.min(amount, this.bank.balance(userId));
    if (fine > 0) this.bank.take(userId, fine);
    return fine;
  }

  /** 全局唯一键，如 'holdem:3' */
  get key() {
    return `${this.game}:${this.id}`;
  }

  /**
   * 查找用户所在座位。
   * @param {number} userId
   * @returns {number} 座位下标，不在本桌返回 -1
   */
  seatOf(userId) {
    return this.seats.findIndex((s) => s && s.userId === userId);
  }

  /** 当前在座人数 */
  playerCount() {
    return this.seats.filter(Boolean).length;
  }

  /**
   * 和平台对赌的游戏（21点）：记下这个座位一局的输赢，给前端显示“本次战绩”（入座以来）和最近 10 局。
   * 记在座位对象上（seat.tally），离座后座位清掉就重新开始；断线重连座位还在，战绩也还在。
   * @param {object} seat 座位
   * @param {number} bet 这局押了多少（21点含加倍、分牌、保险）
   * @param {number} net 这局净输赢（返还 − 押注）
   */
  noteTally(seat, bet, net) {
    const t = seat.tally || (seat.tally = { rounds: 0, bet: 0, net: 0, best: 0, recent: [] });
    t.rounds++;
    t.bet += bet;
    t.net += net;
    t.best = Math.max(t.best, net);
    t.recent.unshift({ round: this.roundNo, bet, net });
    if (t.recent.length > 10) t.recent.pop();
  }

  /** 通知大厅：本桌状态变了，需要推送 */
  changed() {
    this.syncHeld();
    this.onChange(this);
  }

  /** 发送一条系统消息到本桌聊天区 */
  system(text) {
    this.onMessage(this, { system: true, text, at: this.clock.now() });
  }

  /**
   * 设置计时器（会先取消已有的计时器）。
   * @param {number} ms 多少毫秒后触发
   * @param {Function} fn 触发时执行的函数
   */
  setTimer(ms, fn) {
    this.clearTimer();
    this.deadline = this.clock.now() + ms;
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      this.deadline = null;
      fn();
    }, ms);
  }

  /** 取消当前计时器 */
  clearTimer() {
    if (this.timer) this.clock.clearTimeout(this.timer);
    this.timer = null;
    this.deadline = null;
  }

  /**
   * 大厅桌子列表用的简要信息（不含任何牌局细节）。
   * @returns {{game:string,id:number,maxSeats:number,playing:boolean,seats:Array}}
   */
  summary() {
    return {
      game: this.game,
      id: this.id,
      maxSeats: this.maxSeats,
      tier: this.tier || 'normal', // 场次（大厅创建桌子时设置）
      practice: this.practice,
      playing: this.isPlaying(),
      seats: this.seats.map((s) => (s ? { userId: s.userId, name: s.name, avatar: s.avatar, bot: !!s.bot } : null)),
    };
  }

  /** 是否正在游戏中（子类覆盖） */
  isPlaying() {
    return false;
  }
}
