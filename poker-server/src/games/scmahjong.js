/**
 * @file 四川麻将（血战到底 + 换三张）
 *
 * 在大众麻将牌桌（mahjong.js）的基础上：
 *   - 108 张牌：只有万、筒、条，没有字牌；只能碰、杠，不能吃。
 *   - 换三张：发完牌后每人选同一花色的 3 张，随机按 顺时针 / 逆时针 / 对家 方向交换。
 *   - 定缺：换完后每人选一门不要的花色（缺门）。手里还有缺门的牌时必须先打缺门，不能胡；缺门的牌不能碰杠。
 *   - 血战到底：有人胡了之后他就退出本局（不再摸打），其余人接着打，直到三家胡牌或牌墙摸完。
 *     一炮多响：同一张牌几家都能胡，都可以胡，放炮者分别赔付。
 *   - 刮风下雨（杠）立即结算：直杠（杠别人打的牌）放杠者付 2 份；加杠（弯杠）其他未胡的人每人付 1 份；
 *     暗杠其他未胡的人每人付 2 份。
 *   - 胡牌立即结算：倍数 = 2^番数（封顶 maxFan 番），点炮由放炮者一人付，自摸由其他未胡的人每人付（自摸加底 +1 份）。
 *     番型：平胡 0、对对胡 1、清一色 2、七对 2、龙七对 3、根（4 张一样的）每个 1、
 *     杠上开花 1、杠上炮 1、海底 1。
 *   - 流局（牌墙摸完还有两家以上没胡）：
 *     查花猪：手里还有缺门牌的“花猪”赔给其他没胡、不是花猪的人每人封顶的份额；
 *     查大叫：没听牌的人赔给听牌的人（按听牌者能胡的最大番数）；
 *     退税：没听牌的人（含花猪）退还本局杠来的钱。
 *   - 下一局：第一个胡的人坐庄（一炮多响由放炮者坐庄），流局连庄。
 *   - 不支持抢杠胡。
 */
import { MahjongTable } from './mahjong.js';
import { shuffle } from '../../../shared/cards.js';
import {
  makeTiles, tileIndex, toCounts, canHu, sortTiles, waitingTiles, indexToKind,
} from '../../../shared/mahjong-rules.js';

/** 四川麻将的默认配置 */
export const SC_CONFIG = {
  unit: 10, // 底分（趣豆）
  maxFan: 5, // 封顶番数（32 倍）
  swapMs: 20000, // 换三张的时限
  queMs: 15000, // 定缺的时限
};

export const SC_SUITS = ['m', 'p', 's'];
export const SC_SUIT_NAME = { m: '万', p: '筒', s: '条' };
/** 换三张的方向：给第几家（1 下家 / 3 上家 / 2 对家） */
export const SWAP_DIR_NAME = { 1: '顺时针', 3: '逆时针', 2: '对家' };

/** 108 张（不含字牌） */
export const makeScTiles = () => makeTiles().filter((t) => t.suit !== 'z');

/**
 * 计算四川麻将胡牌的番型。
 * @param {object[]} concealed 胡牌时的暗牌（含胡的那张）
 * @param {object[]} melds 副露
 * @param {{afterKong?:boolean, gangPao?:boolean, haidi?:boolean, selfDraw?:boolean}} info
 * @returns {{fans:{key:string,name:string,fan:number}[], fan:number}}
 */
export function scScore(concealed, melds, info = {}) {
  const fans = [];
  const add = (key, name, fan) => fans.push({ key, name, fan });
  const c = toCounts(concealed);
  const all = [...concealed, ...melds.flatMap((m) => m.tiles)];
  const allC = toCounts(all);
  const suits = new Set(all.map((t) => t.suit));
  let gen = allC.filter((n) => n === 4).length; // 根
  const sevenPairs = melds.length === 0 && concealed.length === 14 && c.every((n) => n % 2 === 0);
  if (sevenPairs) {
    if (c.some((n) => n === 4)) { add('longqidui', '龙七对', 3); gen--; } else add('qidui', '七对', 2);
  } else {
    const pengpeng = melds.every((m) => m.type !== 'chow') && c.filter((n) => n === 2).length === 1 && !c.some((n) => n === 1 || n === 4);
    if (pengpeng) add('duidui', '对对胡', 1);
  }
  if (suits.size === 1) add('qingyise', '清一色', 2);
  if (gen > 0) add('gen', gen > 1 ? `根×${gen}` : '根', gen);
  if (info.afterKong && info.selfDraw) add('gangkai', '杠上开花', 1);
  if (info.gangPao) add('gangpao', '杠上炮', 1);
  if (info.haidi) add('haidi', info.selfDraw ? '海底捞月' : '海底炮', 1);
  if (!fans.length) add('pinghu', '平胡', 0);
  if (info.selfDraw) add('zimo', '自摸（加底）', 0);
  return { fans, fan: fans.reduce((s, f) => s + f.fan, 0) };
}

export class SichuanMahjongTable extends MahjongTable {
  constructor(opts) {
    super({ ...opts, game: 'scmahjong', config: { ...SC_CONFIG, ...(opts.config || {}) } });
  }

  resetState() {
    super.resetState();
    this.swapDir = null; // 换三张的方向（换完才公布）
    this.winOrder = []; // 胡牌顺序（座位）
    this.events = []; // 本局的结算明细 { type, seat, from?, amount, text }
    this.discardAfterKong = false; // 打出的牌是不是杠后补牌后打的（杠上炮）
    this.firstWinner = null; // 下一局的庄家
    for (const s of this.seats || []) if (s) Object.assign(s, { swapOut: null, swapIn: null, que: null, won: null, net: 0 });
  }

  /** 金额：底分 × 2^番（封顶） */
  amountOf(fan) {
    return this.cfg.unit * 2 ** Math.min(fan, this.cfg.maxFan);
  }

  /** 没胡的座位 */
  activeSeats() {
    return [0, 1, 2, 3].filter((i) => this.seats[i] && !this.seats[i].won);
  }

  /** 从 seat 开始（含）的第一个没胡的座位 */
  activeFrom(seat) {
    for (let k = 0; k < 4; k++) {
      const i = (seat + k) % 4;
      if (this.seats[i] && !this.seats[i].won) return i;
    }
    return -1;
  }

  /** 座位手里有没有缺门的牌 */
  hasQue(seat) {
    const s = this.seats[seat];
    return !!s.que && s.hand.some((t) => t.suit === s.que);
  }

  /**
   * 立即结算一笔钱：from 付给 to（余额不足时有多少付多少）。
   * @returns {number} 实际付的数额
   */
  pay(from, to, amount, type, text) {
    const a = this.seats[from], b = this.seats[to];
    const n = Math.min(amount, this.wallet.balance(a.userId));
    if (n > 0) {
      this.wallet.take(a.userId, n);
      this.wallet.give(b.userId, n);
    }
    const real = this.practice ? amount : n; // 人机对战不动钱，但照样显示应付多少
    a.net -= real;
    b.net += real;
    this.events.push({ type, from, to, amount: real, text });
    return real;
  }

  // ======================================================================
  // 开局：发牌 → 换三张 → 定缺 → 庄家出牌
  // ======================================================================

  startHand() {
    this.started(this.seats.filter(Boolean).map((s) => s.userId));
    this.clearTimer();
    this.resetState();
    this.handNo++;
    if (this.dealer < 0) this.dealer = Math.floor(this.rand() * 4);
    this.wall = shuffle(makeScTiles(), this.rand);
    for (const s of this.seats) {
      Object.assign(s, { ready: true, hand: this.wall.splice(-13), melds: [], discards: [], lastAction: null });
    }
    this.seats[this.dealer].hand.push(this.wall.pop()); // 庄家 14 张
    this.phase = 'playing';
    this.step = 'swap';
    this.turn = -1;
    this.system(`第 ${this.handNo} 局，${this.seats[this.dealer].name} 坐庄。请选 3 张同花色的牌换出`);
    this.restartTimer();
    this.changed();
  }

  restartTimer() {
    if (this.phase !== 'playing') return;
    if (this.step === 'swap' || this.step === 'que') {
      const step = this.step;
      const handNo = this.handNo;
      const waiting = this.seats.filter((s) => (step === 'swap' ? !s.swapOut : !s.que));
      const ms = waiting.every((s) => !s.online) ? this.cfg.offlineMs : (step === 'swap' ? this.cfg.swapMs : this.cfg.queMs);
      this.setTimer(ms, () => {
        if (this.handNo !== handNo || this.step !== step) return;
        this.seats.forEach((s, i) => {
          if (step === 'swap' && !s.swapOut) this.chooseSwap(i, this.autoSwapIds(i));
          if (step === 'que' && !s.que) this.chooseQue(i, this.autoQue(i));
        });
      });
      return;
    }
    super.restartTimer();
  }

  /** 托管换三张：张数最少（但至少 3 张）的花色里，最孤立的 3 张 */
  autoSwapIds(seat) {
    const hand = this.seats[seat].hand;
    const bySuit = SC_SUITS.map((su) => hand.filter((t) => t.suit === su)).filter((a) => a.length >= 3);
    bySuit.sort((a, b) => a.length - b.length);
    return bySuit[0].slice(0, 3).map((t) => t.id);
  }

  /** 托管定缺：手里张数最少的花色 */
  autoQue(seat) {
    const hand = this.seats[seat].hand;
    return SC_SUITS.slice().sort((a, b) => hand.filter((t) => t.suit === a).length - hand.filter((t) => t.suit === b).length)[0];
  }

  /** 选择换出的 3 张；四家都选好后交换 */
  chooseSwap(seat, ids) {
    const s = this.seats[seat];
    if (s.swapOut) return { error: '已经选好了' };
    const tiles = [...new Set(ids || [])].map((id) => s.hand.find((t) => t.id === id));
    if (tiles.length !== 3 || tiles.some((t) => !t)) return { error: '请选 3 张牌' };
    if (new Set(tiles.map((t) => t.suit)).size !== 1) return { error: '换三张必须是同一花色' };
    s.swapOut = tiles;
    if (this.seats.every((x) => x.swapOut)) this.doSwap();
    else this.changed();
    return { ok: true };
  }

  doSwap() {
    this.clearTimer();
    const dir = [1, 3, 2][Math.floor(this.rand() * 3)];
    this.swapDir = dir;
    for (const s of this.seats) s.hand = s.hand.filter((t) => !s.swapOut.includes(t));
    for (let i = 0; i < 4; i++) {
      const to = this.seats[(i + dir) % 4];
      to.swapIn = this.seats[i].swapOut;
      to.hand.push(...this.seats[i].swapOut);
    }
    this.step = 'que';
    this.system(`换三张：${SWAP_DIR_NAME[dir]}交换。请定缺`);
    this.restartTimer();
    this.changed();
  }

  /** 定缺；四家都定好后庄家出牌 */
  chooseQue(seat, suit) {
    const s = this.seats[seat];
    if (s.que) return { error: '已经定缺了' };
    if (!SC_SUITS.includes(suit)) return { error: '请选万、筒或条' };
    s.que = suit;
    if (this.seats.every((x) => x.que)) {
      this.clearTimer();
      this.system(`定缺：${this.seats.map((x) => `${x.name} 缺${SC_SUIT_NAME[x.que]}`).join('，')}`);
      this.step = 'discard';
      this.turn = this.dealer;
      this.drawn = null;
      this.restartTimer();
    }
    this.changed();
    return { ok: true };
  }

  // ======================================================================
  // 打牌、碰杠、胡
  // ======================================================================

  act(userId, action) {
    const i = this.seatOf(userId);
    if (i < 0) return { error: '你不在本桌' };
    if (this.phase !== 'playing') return { error: '当前不能操作' };
    if (this.step === 'swap') return action?.type === 'swap' ? this.chooseSwap(i, action.tileIds) : { error: '请先换三张' };
    if (this.step === 'que') return action?.type === 'que' ? this.chooseQue(i, action.suit) : { error: '请先定缺' };
    if (this.seats[i].won) return { error: '你已经胡了，等其他人打完' };
    return super.act(userId, action);
  }

  /** 打牌：手里有缺门的牌必须先打缺门 */
  discard(seat, tileId) {
    const s = this.seats[seat];
    const tile = s.hand.find((t) => t.id === tileId);
    if (!tile) return { error: '你没有这张牌' };
    if (this.hasQue(seat) && tile.suit !== s.que) return { error: `请先打缺门（${SC_SUIT_NAME[s.que]}）` };
    this.discardAfterKong = this.afterKong;
    return super.discard(seat, tileId);
  }

  /** 托管出牌：能胡就胡；有缺门先打缺门；否则打向听数最小的 */
  autoDiscard(seat) {
    if (this.canSelfWin(seat)) return this.huSelf(seat);
    const s = this.seats[seat];
    if (this.hasQue(seat)) {
      const q = (this.drawn && this.drawn.suit === s.que) ? this.drawn : s.hand.find((t) => t.suit === s.que);
      return this.discard(seat, q.id);
    }
    return super.autoDiscard(seat);
  }

  /** 摸牌：跳过已经胡了的人 */
  draw(seat, afterKong = false) {
    const i = this.activeFrom(seat);
    if (i < 0) return this.endHand(null);
    return super.draw(i, afterKong);
  }

  canSelfWin(seat) {
    const s = this.seats[seat];
    return !s.won && !this.hasQue(seat) && canHu(s.hand, s.melds.length);
  }

  /** 缺门的牌不能杠 */
  selfKongOptions(seat) {
    const s = this.seats[seat];
    return super.selfKongOptions(seat).filter((id) => s.hand.find((t) => t.id === id)?.suit !== s.que);
  }

  selfKong(seat, tileId) {
    if (!this.selfKongOptions(seat).includes(tileId)) {
      const t = this.seats[seat].hand.find((x) => x.id === tileId);
      if (t) return { error: '这张牌不能杠' };
    }
    return super.selfKong(seat, tileId);
  }

  /** 别人打的牌：只能碰、杠、胡（没胡的人，且不是自己的缺门） */
  claimOptions(i, tile) {
    const none = { hu: false, pung: false, kong: false, chows: [] };
    const o = this.seats[i];
    if (o.won || tile.suit === o.que) return none;
    const same = o.hand.filter((t) => tileIndex(t) === tileIndex(tile)).length;
    return {
      hu: !this.hasQue(i) && canHu([...o.hand, tile], o.melds.length),
      pung: same >= 2,
      kong: same >= 3 && !this.wallExhausted(),
      chows: [],
    };
  }

  /** 杠（自己回合）：暗杠 units=2 → 下雨，加杠 units=1 → 刮风；其他没胡的人每人付 */
  payKong(seat, units) {
    const amount = this.cfg.unit * units;
    const type = units === 2 ? '下雨' : '刮风';
    for (const i of this.activeSeats()) if (i !== seat) this.pay(i, seat, amount, type, units === 2 ? '暗杠' : '加杠');
    this.system(`${this.seats[seat].name} ${type}（${units === 2 ? '暗杠' : '加杠'}）`);
  }

  /** 直杠（杠别人打的牌）：放杠的人付 2 份 */
  payMeldKong(seat, from) {
    this.pay(from, seat, this.cfg.unit * 2, '刮风', '直杠');
    this.system(`${this.seats[seat].name} 刮风（直杠 ${this.seats[from].name}）`);
  }

  /** 记一次胡牌并立即结算 */
  recordWin(seat, { selfDraw, from, tile }) {
    const s = this.seats[seat];
    const sc = scScore(s.hand, s.melds, {
      selfDraw, afterKong: selfDraw && this.afterKong, gangPao: !selfDraw && this.discardAfterKong, haidi: this.wall.length === 0,
    });
    const amount = this.amountOf(sc.fan);
    let got = 0;
    if (selfDraw) {
      for (const i of this.activeSeats()) if (i !== seat) got += this.pay(i, seat, amount + this.cfg.unit, '自摸', sc.fans.map((f) => f.name).join('、'));
    } else {
      got += this.pay(from, seat, amount, '胡', sc.fans.map((f) => f.name).join('、'));
    }
    this.winOrder.push(seat);
    s.won = { order: this.winOrder.length, selfDraw, from: from ?? null, tile, fans: sc.fans, fan: Math.min(sc.fan, this.cfg.maxFan), amount: got };
    s.lastAction = selfDraw ? '自摸' : '胡';
    this.system(`${s.name} ${selfDraw ? '自摸' : `胡了 ${this.seats[from].name} 的牌`}（${sc.fans.map((f) => f.name).join('、')}，${2 ** Math.min(sc.fan, this.cfg.maxFan)} 倍）`);
    if (this.firstWinner === null) this.firstWinner = seat;
  }

  /** 自摸：记下胡牌，其余人继续 */
  huSelf(seat) {
    if (!this.canSelfWin(seat)) return { error: '还不能胡' };
    this.clearTimer();
    this.recordWin(seat, { selfDraw: true, tile: this.drawn });
    this.drawn = null;
    this.afterKong = false;
    if (this.activeSeats().length <= 1) return this.endHand(null);
    return this.draw((seat + 1) % 4);
  }

  /** 处理抢牌：可以一炮多响；没人胡则按大众麻将处理碰杠 */
  resolveClaims() {
    const from = this.lastDiscard.seat;
    const tile = this.lastDiscard.tile;
    const order = [1, 2, 3].map((k) => (from + k) % 4).filter((i) => this.claims.has(i));
    const huSeats = order.filter((i) => this.claims.get(i).choice?.type === 'hu');
    if (!huSeats.length) return super.resolveClaims();
    this.clearTimer();
    for (const i of huSeats) {
      this.seats[i].hand.push(tile);
      this.recordWin(i, { selfDraw: false, from, tile });
    }
    if (huSeats.length > 1) {
      this.system('一炮多响！');
      if (this.winOrder.length === huSeats.length) this.firstWinner = from; // 第一次胡就是一炮多响：放炮者坐庄
    }
    this.takeDiscard(from);
    this.claims = null;
    if (this.activeSeats().length <= 1) return this.endHand(null);
    return this.draw((huSeats[huSeats.length - 1] + 1) % 4);
  }

  /** 听牌时能胡的最大番数；没听牌返回 -1 */
  maxWaitFan(seat) {
    const s = this.seats[seat];
    if (this.hasQue(seat)) return -1;
    const c = toCounts(s.hand);
    let best = -1;
    for (const k of waitingTiles(c, s.melds.length)) {
      const kind = indexToKind(k);
      if (kind.suit === 'z' || kind.suit === s.que) continue;
      const sc = scScore([...s.hand, { id: -1, ...kind }], s.melds, {});
      best = Math.max(best, sc.fan);
    }
    return best;
  }

  /**
   * 一局结束（三家胡了，或牌墙摸完）。流局时查花猪、查大叫、退税。
   * 胡牌和杠的钱已经立即结算过，这里只做流局的部分和战绩。
   */
  endHand() {
    if (this.phase !== 'playing') return { ok: true };
    this.clearTimer();
    const active = this.activeSeats();
    const draw = this.wallExhausted() && active.length >= 2;
    if (draw) {
      const pig = active.filter((i) => this.hasQue(i));
      const fanOf = new Map(active.filter((i) => !pig.includes(i)).map((i) => [i, this.maxWaitFan(i)]));
      const top = this.amountOf(this.cfg.maxFan);
      // 查花猪
      for (const p of pig) for (const i of active) if (!pig.includes(i)) this.pay(p, i, top, '花猪', '查花猪');
      // 查大叫
      for (const [i, f] of fanOf) {
        if (f >= 0) continue;
        for (const [j, g] of fanOf) if (g >= 0) this.pay(i, j, this.amountOf(g), '查叫', '没听牌');
      }
      // 退税：没听牌（含花猪）的人把杠来的钱退回去
      const noTing = active.filter((i) => pig.includes(i) || fanOf.get(i) < 0);
      for (const i of noTing) {
        for (const e of this.events.slice()) {
          if (e.to === i && (e.type === '刮风' || e.type === '下雨')) this.pay(i, e.from, e.amount, '退税', '退税');
        }
      }
      this.system(this.winOrder.length ? '牌墙摸完，本局结束' : '流局');
    }
    for (const s of this.seats) this.wallet.stat(s.userId, this.game, s.net > 0);
    this.result = {
      sichuan: true,
      winner: this.winOrder[0] ?? null,
      wins: this.seats.map((s) => s.won),
      winOrder: this.winOrder,
      events: this.events,
      delta: this.seats.map((s) => s.net),
      draw,
      hands: this.seats.map((s) => ({ hand: sortTiles(s.hand), melds: s.melds })),
    };
    this.dealer = this.firstWinner ?? this.dealer;
    this.phase = 'handEnd';
    this.step = null;
    this.turn = -1;
    this.claims = null;
    this.changed();
    this.waitNext(() => {
      if (this.seats.every((s) => s && s.online)) this.startHand();
      else this.backToWaiting();
    }, this.cfg.handEndMs);
    return { ok: true };
  }

  stateFor(userId) {
    const st = super.stateFor(userId);
    const me = st.mySeat;
    const mine = me >= 0 ? this.seats[me] : null;
    st.variant = 'sichuan';
    st.swapDir = this.swapDir;
    const queOpen = this.phase !== 'playing' || (this.step !== 'swap' && this.step !== 'que');
    st.seats = st.seats.map((x, i) => x && {
      ...x,
      swapped: !!this.seats[i].swapOut,
      queChosen: !!this.seats[i].que,
      que: queOpen || i === me ? this.seats[i].que : null,
      won: this.seats[i].won,
      net: this.seats[i].net,
    });
    if (this.phase === 'playing' && mine && !mine.won) {
      if (this.step === 'swap') st.options = mine.swapOut ? null : { swap: true, suggest: this.autoSwapIds(me) };
      if (this.step === 'que') st.options = mine.que ? null : { que: true, suggest: this.autoQue(me) };
    }
    st.mySwapIn = mine?.swapIn?.map((t) => t.id) || [];
    st.myQue = mine?.que || null;
    st.mustQue = mine && this.step === 'discard' && this.hasQue(me) ? mine.que : null;
    st.events = this.events.slice(-12);
    return st;
  }
}
