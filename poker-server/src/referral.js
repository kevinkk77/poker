/**
 * @file 推荐与两级返佣
 *
 * 推荐关系：
 *   - 每个用户有一个专属推荐码（用户字段 refCode，第一次打开“推荐”页时生成，8 位大写字母 + 数字，去掉易混的 0/O/1/I），
 *     推荐链接是 /login?ref=推荐码；
 *   - 注册时填推荐码（或打开推荐链接自动带上），注册成功即绑定直接上级（用户字段 referrer = 上级 id），之后不能修改。
 *
 * 返佣（只在 USDT 充值到账时发生，由 RechargeService.credit 调用 commission）：
 *   - 按充值人（入账、按这笔充值升级之后）的提现手续费率（withdrawFeeOf，后台可改，默认 5% ~ 1%）分成 6 : 2 : 2：
 *     直接上级 REF_SPLIT[0]%（60%）、上级的上级 REF_SPLIT[1]%（20%），剩下 20% 留给平台。
 *     费率 5% 时是 3% / 1%（平台 1%），1% 时是 0.6% / 0.2%。返佣总额总比充值人提现要交的手续费少，
 *     拿小号当上级、充值后马上提现，每一圈都要亏平台留的那部分，刷返佣、刷 VIP 累计充值都不划算；
 *   - 返佣加到上级的 USDT 余额（0.001 USDT 单位，零头舍去），上级可以自己兑换成趣豆；
 *   - 每个上级记一条返佣流水（用户字段 refLog，最近 REF_LOG_MAX 条），并累计 refEarned（总返佣）、
 *     refContrib（每个直属伙伴累计为我贡献的返佣）。
 *
 * 隐私：用户只能看到自己的直接上级，看不到上级的上级；能看到自己的直属伙伴（下级），二级伙伴只能看到脱敏昵称。
 */
import { formatUsdt, refFromText, maskName, WITHDRAW_FEE_PCT } from '../../shared/currency.js';
import { withdrawFeeOf, VIP_MAX } from '../../shared/vip.js';

/** 充值人的提现手续费怎么分（百分比）：[直接上级, 上级的上级]，剩下的留给平台 */
export const REF_SPLIT = [60, 20];
/** 某个提现费率下两级的返佣比例（充值金额的百分比） */
export const refRates = (feePct = WITHDRAW_FEE_PCT) => REF_SPLIT.map((s) => Math.round(feePct * s) / 100);
/** 早期（流水还没记 rate、提现费率 10% 时）的返佣比例，只用来显示没有 rate 的旧流水 */
export const REF_RATES_OLD = [6, 2];
/** 每个用户保留的返佣流水条数 */
export const REF_LOG_MAX = 200;

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LEN = 8;

/** 返佣流水的说明（后台 USDT 记录用）：e 是 refLog 的一条 */
export function commissionNote(e) {
  return `${refFromText(e, true)}充值 ${formatUsdt(e.deposit)} USDT，返佣 ${e.rate ?? REF_RATES_OLD[e.level - 1] ?? '?'}%`;
}


/**
 * 给上级看的返佣记录：二级返佣的充值人（二级伙伴）昵称脱敏、去掉 ID，
 * 免得上级绕过直属伙伴、私信联系二级伙伴。refLog 里存的是完整的（后台用）。
 */
export const publicEntry = (e) => (e.level === 1 ? e : (({ fromId, ...x }) => ({ ...x, fromName: maskName(x.fromName) }))(e));

/** 推荐码格式（大小写不敏感，统一转大写） */
export const normalizeCode = (code) => String(code ?? '').trim().toUpperCase();

export class ReferralService {
  /**
   * @param {object} deps
   * @param {import('./mysql-db.js').MySqlDB} deps.db
   * @param {import('./lobby.js').Lobby} deps.lobby 推送余额变化和返佣通知
   * @param {() => number} [deps.rand]
   * @param {() => number} [deps.now]
   */
  constructor({ db, lobby, notifier = null, rand = Math.random, now = Date.now }) {
    this.db = db;
    /** 返佣到账发站内系统消息（Notifier），可以不传 */
    this.notifier = notifier;
    this.lobby = lobby;
    this.rand = rand;
    this.now = now;
  }

  /** 按推荐码找用户（机器人没有推荐码） */
  findByCode(code) {
    const c = normalizeCode(code);
    if (!c) return null;
    const u = this.db.findByRefCode(c);
    return u && !u.bot ? u : null;
  }

  /** 用户的推荐码，没有就生成一个（保证不重复） */
  codeOf(uid) {
    const u = this.db.getUser(uid);
    if (!u) return null;
    if (u.refCode) return u.refCode;
    let code;
    do {
      code = Array.from({ length: CODE_LEN }, () => CODE_CHARS[Math.floor(this.rand() * CODE_CHARS.length)]).join('');
    } while (this.db.findByRefCode(code));
    this.db.updateUser(uid, { refCode: code });
    return code;
  }

  /**
   * 注册前检查推荐码：没填返回 null；填了但不存在返回 { error }。
   * @returns {null|{user:object}|{error:string}}
   */
  check(code) {
    if (!normalizeCode(code)) return null;
    const u = this.findByCode(code);
    return u ? { user: u } : { error: '推荐码不存在，请检查后重新填写（也可以不填）' };
  }

  /**
   * 充值到账后发两级返佣。
   * @param {number} uid 充值的用户
   * @param {number} units 到账金额（0.001 USDT 单位）
   * @param {number} depositId
   * @returns {Array<{uid:number, level:number, amount:number}>} 实际发出的返佣
   */
  commission(uid, units, depositId) {
    const payer = this.db.getUser(uid);
    if (!payer || !(units > 0)) return [];
    const out = [];
    const rates = refRates(withdrawFeeOf(payer.vip || 0, this.db.getMeta('withdrawFees'))); // 按充值人的提现费率
    let up = payer.referrer;
    let via = null; // 这一级和充值的人之间的那个人（二级返佣时是上级的直属伙伴）
    const seen = new Set([uid]); // 防御：关系里万一出现环，不重复发
    for (let level = 1; level <= rates.length && up != null && !seen.has(up); level++) {
      seen.add(up);
      const r = this.db.getUser(up);
      if (!r || r.bot) break;
      const rate = rates[level - 1];
      const amount = Math.floor((units * rate * 100) / 10000);
      if (amount > 0) {
        const entry = { at: this.now(), level, rate, fromId: uid, fromName: payer.nickname, deposit: units, amount, depositId };
        if (via) Object.assign(entry, { viaId: via.id, viaName: via.nickname });
        const patch = {
          usdt: (r.usdt || 0) + amount,
          refEarned: (r.refEarned || 0) + amount,
          refLog: [entry, ...(r.refLog || [])].slice(0, REF_LOG_MAX),
        };
        // 每个伙伴为我贡献了多少：直属伙伴记 refContrib，二级伙伴记 refContrib2
        const key = level === 1 ? 'refContrib' : 'refContrib2';
        patch[key] = { ...(r[key] || {}), [uid]: ((r[key] || {})[uid] || 0) + amount };
        this.db.updateUser(up, patch);
        this.lobby.logUsdt(up, 'commission', amount, commissionNote(entry), entry.at);
        this.lobby.markDirty(up);
        this.lobby.emitToUser(up, 'referral', publicEntry(entry));
        this.notifier?.commission(up, publicEntry(entry));
        out.push({ uid: up, level, amount });
      }
      via = r;
      up = r.referrer;
    }
    return out;
  }

  /**
   * “推荐”页的数据：我的推荐码、直接上级（不含上级的上级）、我的团队（直属伙伴，每人带 team = 他邀请的二级伙伴）、返佣流水。
   * 二级伙伴只给脱敏昵称、头像、注册时间、贡献，不给 ID（防止上级私信联系他们）。
   * @param {number} uid
   */
  view(uid) {
    const code = this.codeOf(uid);
    const u = this.db.getUser(uid);
    const up = u.referrer != null ? this.db.getUser(u.referrer) : null;
    const contrib = u.refContrib || {};
    const contrib2 = u.refContrib2 || {};
    const fees = this.db.getMeta('withdrawFees');
    const downs = (id) => this.db.downlinesOf(id).filter((x) => !x.bot).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const downlines = downs(uid).map((x) => ({
      id: x.id, nickname: x.nickname, avatar: x.avatar, createdAt: x.createdAt, contributed: contrib[x.id] || 0,
      team: downs(x.id).map((c) => ({ nickname: maskName(c.nickname), avatar: c.avatar, createdAt: c.createdAt, contributed: contrib2[c.id] || 0 })),
    }));
    return {
      code,
      // rates：普通玩家（基础提现费率）充值时的返佣比例；low：费率最低的段位的例子；实际比例按充值人的提现费率，每条流水带 rate
      rates: refRates(withdrawFeeOf(0, fees)), split: REF_SPLIT,
      low: { fee: withdrawFeeOf(VIP_MAX, fees), rates: refRates(withdrawFeeOf(VIP_MAX, fees)) },
      upline: up ? { id: up.id, nickname: up.nickname, avatar: up.avatar } : null,
      downlines,
      earned: u.refEarned || 0,
      log: (u.refLog || []).map(({ depositId, ...e }) => publicEntry(e)),
    };
  }
}
