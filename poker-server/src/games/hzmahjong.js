/**
 * @file 杭州麻将牌桌
 *
 * 在大众麻将牌桌（mahjong.js）的基础上，覆盖以下规则：
 *   - 财神：4 张白板都是财神（百搭），能顶任何一张牌；财神不能吃、碰、杠。
 *   - 只能自摸，不能点炮（别人打出的牌只能吃、碰、明杠）；只能吃上家。
 *   - 有财必爆：手里有财神时，只能“爆头”胡——四组凑齐、剩一张财神单吊，摸到任何牌都能胡；
 *     （财神七对也可以胡）。手里没有财神时，正常 4 面子 + 将或七对自摸即可。
 *   - 财飘：打出一张财神叫“飘财”，下一次爆头时倍数翻倍，可以连飘；
 *     有人飘财后，直到他下次摸牌前，其他三家不能吃、碰、杠。
 *   - 杠开：杠后补的牌自摸 ×2。
 *   - 倍数相乘：自摸 1，七对 ×2（豪华七对 ×4），爆头 ×2，每次财飘 ×2，杠开 ×2。
 *   - 结算：其他三家各付 底分 × 倍数，庄家参与的一方再 ×2。
 *   - 三摊承包：胡牌者吃、碰、杠了同一家 3 次及以上，这一家包赔所有人的份额。
 *   - 杠：明杠由打牌者付 3 份，暗杠三家各付 2 份，加杠三家各付 1 份。
 *   - 牌墙剩 20 张时流局；胡牌者当下一局的庄家，流局连庄。
 */
import { MahjongTable } from './mahjong.js';
import {
  tileIndex, toCounts, canHuCounts, isSevenPairsWild, isBaotou, shantenWild, chowOptions, canAllSetsWild, WHITE_INDEX,
} from '../../../shared/mahjong-rules.js';

/** 是否为财神（白板） */
export const isWildTile = (t) => t.suit === 'z' && t.rank === 7;

/** 杭州麻将的默认配置（在大众麻将配置基础上修改） */
export const HZ_CONFIG = {
  unit: 30, // 底分（趣豆）
  reserve: 20, // 牌墙留几张不摸（剩这么多就流局）
};

/**
 * 把手牌拆成“非财神计数 + 财神张数”。
 */
function splitWild(tiles) {
  const nat = tiles.filter((t) => !isWildTile(t));
  return { c: toCounts(nat), w: tiles.length - nat.length };
}

/**
 * 分析一手自摸的牌能不能胡、属于什么牌型。
 * @param {object[]} hand 手牌（含刚摸的牌）
 * @param {number} meldCount 副露组数
 * @param {object|null} drawn 刚摸到的牌（吃碰后没有摸牌则为 null，不能胡）
 * @returns {{ok:boolean, baotou:boolean, sevenPairs:boolean, haohua:boolean}}
 */
export function hzWinInfo(hand, meldCount, drawn) {
  const no = { ok: false, baotou: false, sevenPairs: false, haohua: false };
  if (!drawn) return no;
  const { c, w } = splitWild(hand);
  // 七对（可以用财神配对）
  if (meldCount === 0 && isSevenPairsWild(c, w)) {
    return { ok: true, baotou: false, sevenPairs: true, haohua: c.some((n) => n === 4) };
  }
  if (w === 0) return { ...no, ok: canHuCounts(c, meldCount) };
  // 有财神：只能爆头
  const baotou = isBaotou(c.slice(), w, meldCount, isWildTile(drawn), tileIndex(drawn));
  return { ...no, ok: baotou, baotou };
}

export class HangzhouMahjongTable extends MahjongTable {
  constructor(opts) {
    super({ ...opts, game: 'hzmahjong', config: { ...HZ_CONFIG, ...(opts.config || {}) } });
  }

  resetState() {
    super.resetState();
    this.piaoSeat = -1; // 刚飘财、限制其他人吃碰的座位
    for (const s of this.seats || []) if (s) s.piao = 0; // 每人连续飘财次数
  }

  wallExhausted() {
    return this.wall.length <= this.cfg.reserve;
  }

  /** 财神（白板）不能杠 */
  canKongIndex(idx) {
    return idx !== WHITE_INDEX;
  }

  canSelfWin(seat) {
    const s = this.seats[seat];
    return hzWinInfo(s.hand, s.melds.length, this.turn === seat ? this.drawn : null).ok;
  }

  /** 摸牌：飘财的人再次摸牌时，解除对其他人吃碰的限制 */
  draw(seat, afterKong = false) {
    if (seat === this.piaoSeat) this.piaoSeat = -1;
    return super.draw(seat, afterKong);
  }

  /** 别人打出的牌：不能胡（只能自摸）；财神不能要；有人飘财时其他人不能吃碰杠 */
  claimOptions(i, tile, k) {
    const none = { hu: false, pung: false, kong: false, chows: [] };
    if (isWildTile(tile)) return none;
    if (this.piaoSeat >= 0 && this.piaoSeat !== i) return none;
    const o = this.seats[i];
    const same = o.hand.filter((t) => tileIndex(t) === tileIndex(tile)).length;
    return {
      hu: false,
      pung: same >= 2,
      kong: same >= 3 && !this.wallExhausted(),
      chows: k === 1 ? chowOptions(o.hand, tile).map((pair) => pair.map((t) => t.id)) : [],
    };
  }

  /** 打出财神 = 飘财；打别的牌则连飘中断 */
  onDiscard(seat, tile) {
    const s = this.seats[seat];
    if (isWildTile(tile)) {
      s.piao = (s.piao || 0) + 1;
      this.piaoSeat = seat;
      s.lastAction = s.piao > 1 ? `${s.piao}飘` : '飘财';
      this.system(`${s.name} 飘财${s.piao > 1 ? `（连飘 ${s.piao} 次）` : ''}！这一轮其他人不能吃碰`);
    } else {
      s.piao = 0;
    }
  }

  /** 明杠：打牌者一人付 3 份 */
  payMeldKong(seat, from) {
    this.kongPay[from] -= 3;
    this.kongPay[seat] += 3;
  }

  /** 托管：能胡就胡；否则打出让（含财神的）向听数最小的牌，不打财神 */
  autoDiscard(seat) {
    if (this.canSelfWin(seat)) return this.huSelf(seat);
    const s = this.seats[seat];
    let best = null;
    for (const t of [this.drawn, ...s.hand].filter((x) => x && !isWildTile(x))) {
      const rest = s.hand.filter((x) => x !== t);
      const { c, w } = splitWild(rest);
      const v = shantenWild(c, w, s.melds.length);
      if (!best || v < best.v) best = { t, v };
    }
    return this.discard(seat, (best ? best.t : s.hand[0]).id);
  }

  /** 计算倍数和输赢（只有自摸） */
  computeWin(winner, info, delta) {
    const s = this.seats[winner];
    const winInfo = hzWinInfo(s.hand, s.melds.length, this.drawn);
    const fans = [{ key: 'zimo', name: '自摸', fan: 1 }];
    let mult = 1;
    const add = (key, name, x) => { fans.push({ key, name, fan: x }); mult *= x; };
    if (winInfo.sevenPairs) add('qidui', winInfo.haohua ? '豪华七对' : '七对', winInfo.haohua ? 4 : 2);
    if (winInfo.baotou) {
      add('baotou', '爆头', 2);
      if (s.piao > 0) add('piao', s.piao > 1 ? `财飘×${s.piao}` : '财飘', 2 ** s.piao);
    }
    if (this.afterKong) add('gangkai', '杠开', 2);
    if (!splitWild(s.hand).w && !winInfo.sevenPairs) fans[0].name = '清自摸'; // 没有财神的自摸

    // 三摊承包：胡牌者吃碰杠了同一家 3 次及以上
    const takenFrom = [0, 0, 0, 0];
    for (const m of s.melds) if (m.from !== winner && m.type !== 'ankong') takenFrom[m.from]++;
    const chengbao = takenFrom.findIndex((n) => n >= 3);

    const u = this.cfg.unit;
    for (let i = 0; i < 4; i++) {
      if (i === winner) continue;
      const dealerX = i === this.dealer || winner === this.dealer ? 2 : 1;
      const amount = u * mult * dealerX;
      const payer = chengbao >= 0 ? chengbao : i;
      delta[payer] -= amount;
      delta[winner] += amount;
    }
    if (chengbao >= 0) this.system(`三摊承包：${this.seats[chengbao].name} 包赔`);
    return { fans, total: mult, unitText: '倍', chengbao: chengbao >= 0 ? chengbao : null };
  }

  /** 胡牌者坐庄，流局连庄 */
  nextDealer(winner) {
    return winner === null ? this.dealer : winner;
  }

  stateFor(userId) {
    const st = super.stateFor(userId);
    const me = st.mySeat;
    st.variant = 'hangzhou';
    st.wildIndex = WHITE_INDEX;
    st.piaoSeat = this.piaoSeat;
    st.seats = st.seats.map((x, i) => x && { ...x, piao: this.seats[i].piao });
    // 可以飘财：四组已经凑齐（不靠多余的财神），手里还有两张以上财神——
    // 打出一张，剩下一张单吊，下次摸到任何牌都是爆头，倍数翻倍
    st.canPiao = false;
    if (st.options?.discard && st.options.hu) {
      const { c, w } = splitWild(this.seats[me].hand);
      st.canPiao = w >= 2 && canAllSetsWild(c, w - 2);
    }
    st.wallReserve = this.cfg.reserve;
    return st;
  }
}
