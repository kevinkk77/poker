/**
 * @file 麻将牌桌（大众麻将 / 推倒胡）
 *
 * 4 人，136 张牌。庄家先拿 14 张，其余 13 张。
 *
 * 阶段 phase：waiting（等 4 人准备）→ playing → handEnd（结算，稍后自动下一局）
 *
 * playing 中又分两个子阶段 step：
 *   - 'discard'：轮到 turn 的玩家（已摸牌或刚吃碰）。可以：打一张、自摸胡、暗杠/加杠。
 *   - 'claim'  ：有人打出一张牌后，其他玩家可以“抢”这张牌：胡 > 碰/杠 > 吃（只有下家能吃）。
 *               有资格的人都表态（或超时视为“过”）后，按优先级处理；没人要则下家摸牌。
 *
 * 摸完牌墙仍无人胡为流局。庄家胡牌或流局则连庄，否则下家坐庄。
 * 番数与结算规则见 shared/mahjong-rules.js 文件开头。
 */
import { BaseTable } from './base-table.js';
import { shuffle } from '../../../shared/cards.js';
import {
  makeTiles, tileIndex, tileName, sortTiles, toCounts, canHu, chowOptions, scoreHand, shanten,
} from '../../../shared/mahjong-rules.js';

/** 默认配置 */
export const MAHJONG_CONFIG = {
  discardMs: 20000, // 出牌时限
  claimMs: 10000, // 吃碰杠胡的表态时限
  offlineMs: 1500, // 掉线托管时限
  handEndMs: 5000, // 结算画面上“进入下一局”的倒计时（所有真人都点了就提前开）
  unit: 20, // 每番趣豆
  escapePenalty: 300, // 中途离开的罚款（同桌有其他真人时）
};

export class MahjongTable extends BaseTable {
  constructor(opts) {
    super({ ...opts, game: opts.game || 'mahjong', maxSeats: 4 });
    this.cfg = { ...MAHJONG_CONFIG, ...(opts.config || {}) };
    this.rand = opts.rand || Math.random;
    this.dealer = -1; // 庄家座位
    this.resetState();
  }

  /** 重置单局状态 */
  resetState() {
    this.phase = 'waiting'; // waiting | playing | handEnd
    this.step = null; // discard | claim
    this.handNo = this.handNo || 0;
    this.wall = []; // 牌墙（从末尾摸牌）
    this.turn = -1;
    this.drawn = null; // 当前玩家刚摸到的牌（界面上单独放在右边）
    this.afterKong = false; // 刚杠完补的牌（杠上开花）
    this.lastDiscard = null; // 最近打出的牌 { seat, tile }
    this.claims = null; // 抢牌表态：Map 座位 → { options, choice }
    this.kongPay = [0, 0, 0, 0]; // 本局杠的输赢（单位：unit）
    this.result = null;
  }

  isPlaying() {
    return this.phase === 'playing';
  }

  // ======================================================================
  // 座位
  // ======================================================================

  sit(user, seatIdx) {
    if (this.seatOf(user.id) >= 0) return { error: '你已在本桌' };
    if (this.isPlaying()) return { error: '本桌牌局进行中' };
    if (seatIdx == null) seatIdx = this.seats.findIndex((s) => !s);
    if (seatIdx < 0 || seatIdx >= 4 || this.seats[seatIdx]) return { error: '座位已被占用' };
    this.seats[seatIdx] = {
      userId: user.id, name: user.nickname, avatar: user.avatar, online: true, bot: !!user.bot,
      ready: false,
      hand: [], // 暗牌
      melds: [], // 副露：{ type: 'chow'|'pung'|'kong'|'ankong', tiles, from }
      discards: [], // 打出的牌（被吃碰杠拿走的会标记 taken）
      lastAction: null, // 最近动作文字：'吃' '碰' '杠' '胡' '自摸'
    };
    if (this.phase === 'handEnd') this.backToWaiting();
    this.system(`${user.nickname} 入座`);
    this.changed();
    return { ok: true, seat: seatIdx };
  }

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

  /** 回到等待：清空牌局，所有人取消准备，掉线的人离桌 */
  backToWaiting() {
    this.clearTimer();
    this.resetState();
    for (let i = 0; i < 4; i++) {
      const s = this.seats[i];
      if (!s) continue;
      if (!s.online) { this.seats[i] = null; this.onRemoved?.(s.userId, this); continue; }
      Object.assign(s, { ready: false, hand: [], melds: [], discards: [], lastAction: null });
    }
  }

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
    if (this.isPlaying()) this.restartTimer();
    this.changed();
    return true;
  }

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

  /** 开始一局：洗牌、发牌，庄家摸第 14 张 */
  startHand() {
    this.started(this.seats.filter(Boolean).map((s) => s.userId)); // 通知大厅开局
    this.clearTimer();
    this.resetState();
    this.handNo++;
    if (this.dealer < 0) this.dealer = Math.floor(this.rand() * 4);
    this.wall = shuffle(makeTiles(), this.rand);
    for (let i = 0; i < 4; i++) {
      const s = this.seats[i];
      Object.assign(s, { ready: true, hand: this.wall.splice(-13), melds: [], discards: [], lastAction: null });
    }
    this.phase = 'playing';
    this.system(`第 ${this.handNo} 局，${this.seats[this.dealer].name} 坐庄`);
    this.draw(this.dealer);
  }

  /** 摸牌；牌墙摸完则流局 */
  draw(seat, afterKong = false) {
    if (this.wallExhausted()) return this.endHand(null);
    const tile = this.wall.pop();
    this.seats[seat].hand.push(tile);
    this.drawn = tile;
    this.afterKong = afterKong;
    this.turn = seat;
    this.step = 'discard';
    this.claims = null;
    this.restartTimer();
    this.changed();
    return { ok: true };
  }

  /** 根据当前子阶段重新开始计时 */
  restartTimer() {
    if (this.phase !== 'playing') return;
    const handNo = this.handNo;
    if (this.step === 'discard') {
      const s = this.seats[this.turn];
      const seat = this.turn;
      const drawn = this.drawn;
      this.setTimer(s.online ? this.cfg.discardMs : this.cfg.offlineMs, () => {
        if (this.handNo !== handNo || this.step !== 'discard' || this.turn !== seat || this.drawn !== drawn) return;
        this.autoDiscard(seat);
      });
    } else if (this.step === 'claim') {
      // 有掉线玩家需要表态时缩短等待
      const pendingOffline = [...this.claims.entries()].some(([i, c]) => !c.choice && !this.seats[i].online);
      const allOffline = [...this.claims.entries()].every(([i, c]) => c.choice || !this.seats[i].online);
      const ms = allOffline && pendingOffline ? this.cfg.offlineMs : this.cfg.claimMs;
      const ld = this.lastDiscard;
      this.setTimer(ms, () => {
        if (this.handNo !== handNo || this.step !== 'claim' || this.lastDiscard !== ld) return;
        // 超时：没表态的人，能胡的托管自动胡，否则视为“过”
        for (const [i, c] of this.claims) if (!c.choice) c.choice = c.options.hu && !this.seats[i].online ? { type: 'hu' } : { type: 'pass' };
        this.resolveClaims();
      });
    }
  }

  /** 托管出牌：能自摸就胡，否则打出让向听数最小的牌（优先打刚摸的） */
  autoDiscard(seat) {
    const s = this.seats[seat];
    if (this.canSelfWin(seat)) return this.huSelf(seat);
    let best = null;
    for (const t of [this.drawn, ...s.hand].filter(Boolean)) {
      const rest = s.hand.filter((x) => x !== t);
      const v = shanten(toCounts(rest), s.melds.length);
      if (!best || v < best.v) best = { t, v };
    }
    return this.discard(seat, best.t.id);
  }

  /**
   * 玩家操作入口。
   * 出牌阶段：{type:'discard', tileId} | {type:'hu'}（自摸）| {type:'kong', tileId}（暗杠/加杠）
   * 抢牌阶段：{type:'hu'} | {type:'pung'} | {type:'kong'} | {type:'chow', tileIds:[a,b]} | {type:'pass'}
   */
  act(userId, action) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '你不在本桌' };
    if (this.phase !== 'playing') return { error: '当前不能操作' };
    if (this.step === 'claim') return this.claim(i, action);
    if (this.turn !== i) return { error: '还没轮到你' };
    if (action.type === 'discard') return this.discard(i, action.tileId);
    if (action.type === 'hu') return this.huSelf(i);
    if (action.type === 'kong') return this.selfKong(i, action.tileId);
    return { error: '未知操作' };
  }

  /** 打出一张牌，然后看其他人要不要 */
  discard(seat, tileId) {
    const s = this.seats[seat];
    const tile = s.hand.find((t) => t.id === tileId);
    if (!tile) return { error: '你没有这张牌' };
    this.clearTimer();
    s.hand = s.hand.filter((t) => t !== tile);
    s.discards.push(tile);
    s.lastAction = null;
    this.drawn = null;
    this.afterKong = false;
    this.lastDiscard = { seat, tile };
    this.onDiscard(seat, tile);

    // 统计其他人能做什么
    const claims = new Map();
    for (let k = 1; k <= 3; k++) {
      const i = (seat + k) % 4;
      const o = this.seats[i];
      const options = this.claimOptions(i, tile, k);
      if (options.hu || options.pung || options.kong || options.chows.length) claims.set(i, { options, choice: null });
    }
    if (!claims.size) return this.draw((seat + 1) % 4);
    this.step = 'claim';
    this.turn = -1;
    this.claims = claims;
    this.restartTimer();
    this.changed();
    return { ok: true };
  }

  /** 抢牌表态；所有有资格的人都表态后统一处理 */
  claim(seat, action) {
    const c = this.claims?.get(seat);
    if (!c) return { error: '这张牌你不能吃碰杠胡' };
    if (c.choice) return { error: '你已经表态了' };
    const o = c.options;
    if (action.type === 'hu' && !o.hu) return { error: '不能胡这张牌' };
    if (action.type === 'pung' && !o.pung) return { error: '不能碰' };
    if (action.type === 'kong' && !o.kong) return { error: '不能杠' };
    if (action.type === 'chow') {
      const key = [...(action.tileIds || [])].sort().join();
      if (!o.chows.some((p) => [...p].sort().join() === key)) return { error: '不能这样吃' };
    }
    if (!['hu', 'pung', 'kong', 'chow', 'pass'].includes(action.type)) return { error: '未知操作' };
    c.choice = action;
    if ([...this.claims.values()].every((x) => x.choice)) this.resolveClaims();
    else this.changed();
    return { ok: true };
  }

  /** 按优先级处理抢牌：胡（离打牌者最近的优先）> 碰/杠 > 吃；都不要则下家摸牌 */
  resolveClaims() {
    this.clearTimer();
    const from = this.lastDiscard.seat;
    const tile = this.lastDiscard.tile;
    const order = [1, 2, 3].map((k) => (from + k) % 4).filter((i) => this.claims.has(i));
    const pick = (types) => order.find((i) => types.includes(this.claims.get(i).choice.type));

    const huSeat = pick(['hu']);
    if (huSeat !== undefined) {
      this.seats[huSeat].hand.push(tile);
      this.takeDiscard(from);
      return this.endHand(huSeat, { from, tile, selfDraw: false });
    }
    const pk = pick(['pung', 'kong']);
    if (pk !== undefined) {
      const isKong = this.claims.get(pk).choice.type === 'kong';
      const s = this.seats[pk];
      const mine = s.hand.filter((t) => tileIndex(t) === tileIndex(tile)).slice(0, isKong ? 3 : 2);
      s.hand = s.hand.filter((t) => !mine.includes(t));
      s.melds.push({ type: isKong ? 'kong' : 'pung', tiles: [...mine, tile], from });
      s.lastAction = isKong ? '杠' : '碰';
      this.takeDiscard(from);
      this.claims = null;
      if (isKong) {
        this.payMeldKong(pk, from);
        return this.draw(pk, true); // 杠后补一张
      }
      return this.afterClaim(pk);
    }
    const cs = pick(['chow']);
    if (cs !== undefined) {
      const s = this.seats[cs];
      const ids = this.claims.get(cs).choice.tileIds;
      const mine = ids.map((id) => s.hand.find((t) => t.id === id));
      s.hand = s.hand.filter((t) => !mine.includes(t));
      s.melds.push({ type: 'chow', tiles: sortTiles([...mine, tile]), from });
      s.lastAction = '吃';
      this.takeDiscard(from);
      this.claims = null;
      return this.afterClaim(cs);
    }
    // 都不要：下家摸牌
    this.claims = null;
    return this.draw((from + 1) % 4);
  }

  /** 吃碰之后：该玩家直接出牌（不摸牌） */
  afterClaim(seat) {
    this.turn = seat;
    this.step = 'discard';
    this.drawn = null;
    this.restartTimer();
    this.changed();
    return { ok: true };
  }

  /** 被吃碰杠胡拿走的那张牌，从打牌者的牌河里标记为已拿走 */
  takeDiscard(from) {
    const d = this.seats[from].discards;
    if (d.length) d[d.length - 1] = { ...d[d.length - 1], taken: true };
  }

  /**
   * 杠的输赢：其他三家每家付 units 个单位给杠的人。
   * @param {number} seat 杠的人
   * @param {number} units 明杠/加杠 1，暗杠 2
   */
  payKong(seat, units) {
    for (let i = 0; i < 4; i++) {
      if (i === seat) continue;
      this.kongPay[i] -= units;
      this.kongPay[seat] += units;
    }
  }

  /** 自摸胡 */
  huSelf(seat) {
    const s = this.seats[seat];
    if (!this.canSelfWin(seat)) return { error: '还不能胡' };
    return this.endHand(seat, { selfDraw: true, tile: this.drawn });
  }

  /**
   * 自己回合的杠：手里 4 张一样 → 暗杠；手里 1 张 + 已碰的刻子 → 加杠。杠后补一张。
   * @param {number} tileId 要杠的牌中的任意一张
   */
  selfKong(seat, tileId) {
    if (this.wallExhausted()) return { error: '牌墙已空，不能杠' };
    const s = this.seats[seat];
    const tile = s.hand.find((t) => t.id === tileId);
    if (!tile) return { error: '你没有这张牌' };
    const idx = tileIndex(tile);
    if (!this.canKongIndex(idx)) return { error: '这张牌不能杠' };
    const same = s.hand.filter((t) => tileIndex(t) === idx);
    this.clearTimer();
    if (same.length === 4) {
      s.hand = s.hand.filter((t) => tileIndex(t) !== idx);
      s.melds.push({ type: 'ankong', tiles: same, from: seat });
      this.payKong(seat, 2);
    } else {
      const pung = s.melds.find((m) => m.type === 'pung' && tileIndex(m.tiles[0]) === idx);
      if (!pung) return { error: '不能杠这张牌' };
      s.hand = s.hand.filter((t) => t !== tile);
      pung.type = 'kong';
      pung.tiles.push(tile);
      this.payKong(seat, 1);
    }
    s.lastAction = '杠';
    return this.draw(seat, true);
  }

  /** 自己回合可以杠的牌（每种取一张的 id） */
  selfKongOptions(seat) {
    const s = this.seats[seat];
    if (this.wallExhausted()) return [];
    const c = toCounts(s.hand);
    const res = [];
    for (const t of s.hand) {
      const idx = tileIndex(t);
      if (res.some((r) => tileIndex(r) === idx) || !this.canKongIndex(idx)) continue;
      if (c[idx] === 4 || s.melds.some((m) => m.type === 'pung' && tileIndex(m.tiles[0]) === idx)) res.push(t);
    }
    return res.map((t) => t.id);
  }

  /**
   * 一局结束。winner 为 null 表示流局。
   * @param {number|null} winner 胡牌者
   * @param {{selfDraw:boolean, from?:number, tile?:object}} [info]
   */
  endHand(winner, info = {}) {
    this.clearTimer();
    const u = this.cfg.unit;
    const delta = this.kongPay.map((k) => k * u); // 杠的输赢先算上
    let score = null;
    if (winner !== null) {
      score = this.computeWin(winner, info, delta);
      this.seats[winner].lastAction = info.selfDraw ? '自摸' : '胡';
    }
    // 按输赢实际转移趣豆（输方余额不足时按实际余额）
    const paid = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      if (delta[i] < 0) {
        const pay = Math.min(-delta[i], this.wallet.balance(this.seats[i].userId));
        this.wallet.take(this.seats[i].userId, pay);
        paid[i] = -pay;
      }
    }
    // 赢家按应得比例分配实际收到的总额
    const totalPaid = -paid.reduce((a, b) => a + b, 0);
    const totalWon = delta.filter((d) => d > 0).reduce((a, b) => a + b, 0);
    for (let i = 0; i < 4; i++) {
      if (delta[i] > 0) {
        const get = totalWon ? Math.floor((delta[i] / totalWon) * totalPaid) : 0;
        this.wallet.give(this.seats[i].userId, get);
        paid[i] = get;
      }
    }
    for (let i = 0; i < 4; i++) {
      if (winner !== null) this.wallet.stat(this.seats[i].userId, this.game, i === winner);
    }
    this.result = {
      winner, selfDraw: !!info.selfDraw, from: info.from ?? null, tile: info.tile || null,
      fans: score?.fans || [], total: score?.total || 0, unitText: score?.unitText || '番', chengbao: score?.chengbao ?? null, delta: paid,
      hands: this.seats.map((s) => ({ hand: sortTiles(s.hand), melds: s.melds })),
    };
    const name = winner !== null ? this.seats[winner].name : '';
    this.system(winner === null ? '流局'
      : `${name} ${info.selfDraw ? '自摸' : `胡了 ${this.seats[info.from].name} 的牌`}，${score.unitText === '倍' ? `×${score.total}` : `${score.total} 番`}`
        + `（${score.fans.filter((f) => f.fan).map((f) => f.name).join('、')}）`);
    this.dealer = this.nextDealer(winner);
    this.phase = 'handEnd';
    this.step = null;
    this.turn = -1;
    this.claims = null;
    this.changed();
    // 等大家点“进入下一局”（倒计时 handEndMs）；那时有人掉线 / 离开就回到等待
    this.waitNext(() => {
      if (this.seats.every((s) => s && s.online)) this.startHand();
      else this.backToWaiting();
    }, this.cfg.handEndMs);
    return { ok: true };
  }

  // ======================================================================
  // 可被子类（如杭州麻将）覆盖的规则钩子
  // ======================================================================

  /** 牌墙是否已经摸完（子类可以留几张不摸） */
  wallExhausted() {
    return this.wall.length === 0;
  }

  /** 这种牌能不能杠 */
  canKongIndex() {
    return true;
  }

  /** 自己回合能不能自摸胡 */
  canSelfWin(seat) {
    const s = this.seats[seat];
    return canHu(s.hand, s.melds.length);
  }

  /**
   * 别人打出 tile 后，座位 i 可以做的操作。
   * @param {number} k 座位 i 是打牌者之后的第几家（1 = 下家，只有下家能吃）
   */
  claimOptions(i, tile, k) {
    const o = this.seats[i];
    const same = o.hand.filter((t) => tileIndex(t) === tileIndex(tile)).length;
    return {
      hu: canHu([...o.hand, tile], o.melds.length),
      pung: same >= 2,
      kong: same >= 3 && !this.wallExhausted(),
      chows: k === 1 ? chowOptions(o.hand, tile).map((pair) => pair.map((t) => t.id)) : [],
    };
  }

  /** 有人打出一张牌后的处理（子类用来记录飘财等） */
  onDiscard() {}

  /** 别人打出的牌被明杠时的付钱：默认其他三家各付 1 份 */
  payMeldKong(seat) {
    this.payKong(seat, 1);
  }

  /**
   * 计算胡牌的番数并把输赢写进 delta（单位：趣豆）。
   * 默认：点炮者一人付，自摸三家各付。
   * @returns {{fans:object[], total:number}}
   */
  computeWin(winner, info, delta) {
    const s = this.seats[winner];
    const score = scoreHand(s.hand, s.melds, {
      selfDraw: info.selfDraw, afterKong: info.selfDraw && this.afterKong, lastTile: this.wall.length === 0,
    });
    const amount = score.total * this.cfg.unit;
    if (info.selfDraw) {
      for (let i = 0; i < 4; i++) if (i !== winner) { delta[i] -= amount; delta[winner] += amount; }
    } else {
      delta[info.from] -= amount;
      delta[winner] += amount;
    }
    return score;
  }

  /** 下一局的庄家：庄家胡或流局连庄，否则下家坐庄 */
  nextDealer(winner) {
    return winner !== this.dealer && winner !== null ? (this.dealer + 1) % 4 : this.dealer;
  }

  // ======================================================================
  // 视图
  // ======================================================================

  /** 玩家视角：自己的暗牌可见，别人只给张数；暗杠对别人只显示牌背 */
  stateFor(userId) {
    const me = this.seatOf(userId);
    const mySeat = me >= 0 ? this.seats[me] : null;
    let options = null; // 我现在可以做的操作
    if (this.phase === 'playing' && mySeat) {
      if (this.step === 'discard' && this.turn === me) {
        options = { discard: true, hu: this.canSelfWin(me), kongs: this.selfKongOptions(me) };
      } else if (this.step === 'claim' && this.claims.get(me) && !this.claims.get(me).choice) {
        options = { claim: true, ...this.claims.get(me).options };
      }
    }
    const showAll = this.phase === 'handEnd';
    return {
      game: this.game,
      id: this.id,
      phase: this.phase,
      step: this.step,
      handNo: this.handNo,
      mySeat: me,
      dealer: this.dealer,
      turn: this.turn,
      deadline: this.deadline,
      next: this.nextView(), // 结算画面“进入下一局”：{ ms, votes }，不在等待时为 null
      wallCount: this.wall.length,
      lastDiscard: this.lastDiscard,
      // 正在等待哪些人表态（只告诉“有人在考虑”，不透露他能做什么）
      claimWaiting: this.step === 'claim' ? [...this.claims.entries()].filter(([, c]) => !c.choice).map(([i]) => i) : [],
      seats: this.seats.map((s, i) => s && {
        userId: s.userId, name: s.name, avatar: s.avatar, online: s.online, ready: s.ready, bot: s.bot,
        handCount: s.hand.length,
        melds: s.melds.map((m) => (m.type === 'ankong' && i !== me && !showAll ? { type: 'ankong', tiles: [], hidden: true } : m)),
        discards: s.discards,
        lastAction: s.lastAction,
      }),
      // 我的手牌：刚摸到的牌单独给出，前端放在最右边
      hand: mySeat ? sortTiles(mySeat.hand.filter((t) => t !== this.drawn)) : [],
      drawn: mySeat && this.turn === me ? this.drawn : null,
      options,
      result: this.result,
    };
  }
}
