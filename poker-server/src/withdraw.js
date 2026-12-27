/**
 * @file USDT 提现（通过 gwallet 转到用户自己的链上地址，支持 ETH / BSC / TRON）
 *
 * 规则：
 *   - 从用户的 USDT 余额（用户字段 usdt，0.001 USDT 单位）里扣；趣豆不能提现
 *   - 手续费按 VIP 段位（后台可改，meta withdrawFees，默认 WITHDRAW_FEE_DEFAULT：普通~钻石 5%，星钻 4%、星耀 3%、王者 2%、传奇 1%），
 *     从提现数额里扣：提现 100 USDT、费率 5%，扣余额 100，到账 95；记录里的 fee / net 按提交时的费率算
 *   - 单笔 WITHDRAW_MIN_USDT ~ 上限（普通 WITHDRAW_MAX_USDT，VIP 星钻起 5 万、王者起 10 万；按扣除的余额算），要输入登录密码
 *
 * 平台审核（后台可配，meta withdrawAudit，默认见 AUDIT_DEFAULT）：命中任一条规则的提现扣完余额后停在 status = audit，
 * 不调 gwallet；管理员 approve() 通过后才提交，reject() 拒绝则退回余额（status = rejected）。规则见 auditReasons()。
 *
 * 流程（按 docs/gwallet-api.md 第 6、7 节）：
 *   1. request()：校验 → 扣余额 → 生成唯一的 requestId 写提现记录（status = submitting，要审核的是 audit）→ 等写库完成
 *   2. 调 gwallet POST /v1/withdrawals：
 *        201/200 → 已受理，记下 withdrawalId 和状态（review / pending / sending …）
 *        400     → 没有建单（地址不对、超出限额等）→ status = refused，退回余额
 *        超时 / 5xx / 网络错误 → 结果不确定，保持 submitting，**不退余额**，交给 sync() 用同一个 requestId 查询 / 重新提交
 *   3. 结果：gwallet 推送 withdrawal.completed / failed / rejected（notify()），或 sync() 每分钟查询未完成的提现：
 *        done → 完成；failed / rejected → 没有转出，退回余额（refunded 标记保证只退一次）
 *
 * 绝不换新的 requestId 重试，避免同一笔提现转出两次。
 */
import crypto from 'node:crypto';
import {
  USDT_UNIT, WITHDRAW_FEE_PCT, WITHDRAW_MIN_USDT, WITHDRAW_MAX_USDT, withdrawFee, unitsToAmount,
} from '../../shared/currency.js';
import { validateAddress } from '../../shared/address.js';
import { CHAINS, chainsOpen } from './recharge.js';
import { logger } from './logger.js';
import { vipPerks, withdrawFeeOf, withdrawFeeTable, normalizeWithdrawFees } from '../../shared/vip.js';

/** 这个用户的提现单笔上限（USDT）：普通 WITHDRAW_MAX_USDT，VIP 星钻起更高 */
const maxFor = (u) => Math.max(WITHDRAW_MAX_USDT, vipPerks(u?.vip || 0).withdrawMax);

/** 当前各段位的提现手续费（百分比，meta withdrawFees，没改过的用默认值） */
export const withdrawFees = (db) => withdrawFeeTable(db.getMeta('withdrawFees'));

/**
 * 后台改各段位的提现手续费。下一笔提现申请、下一笔充值的推荐返佣起按新费率；已经提交的提现按提交时的费率。
 * @returns {{ok:true, fees:object}|{error:string}}
 */
export function setWithdrawFees(db, input) {
  const r = normalizeWithdrawFees(input);
  if (r.error) return r;
  db.setMeta('withdrawFees', r.fees);
  return { ok: true, fees: r.fees };
}

const log = logger('withdraw');

/** 提现审核规则默认值：on 总开关；单笔 ≥ minUsdt；注册不满 newDays 天；当天第 dailyCount + 1 笔起；首次提现 */
export const AUDIT_DEFAULT = { on: true, minUsdt: 500, newDays: 7, dailyCount: 3, first: true };

/** 北京时间的日期 */
const bjDay = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);

/**
 * 校验后台提交的审核规则
 * @returns {{rules:object}|{error:string}}
 */
export function normalizeAudit(input) {
  const int = (v, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : null; };
  const rules = {
    on: !!input?.on, first: !!input?.first,
    minUsdt: int(input?.minUsdt, 0, 10_000_000), newDays: int(input?.newDays, 0, 365), dailyCount: int(input?.dailyCount, 0, 100),
  };
  if (rules.minUsdt == null) return { error: '单笔金额要是 0 ~ 1000 万的整数（0 表示不按金额审核）' };
  if (rules.newDays == null) return { error: '注册天数要是 0 ~ 365 的整数（0 表示不按注册时间审核）' };
  if (rules.dailyCount == null) return { error: '每天笔数要是 0 ~ 100 的整数（0 表示不按笔数审核）' };
  return { rules };
}

/** 最终状态（不会再变） */
/** 一笔提现的“指纹”：网络 + 地址 + 数量。提现验证码绑定它，换了任何一项都要重新获取 */
export const withdrawScope = ({ chain, to, units }) => `${chain}|${String(to || '').trim()}|${units}`;

export const FINAL = new Set(['done', 'failed', 'rejected', 'refused']);

/** 发给用户看的一条提现记录 */
function view(w) {
  return {
    requestId: w.requestId, chain: w.chain, token: w.token, to: w.to, units: w.units, fee: w.fee, net: w.net,
    status: w.status, reason: w.reason, txHash: w.txHash, refunded: !!w.refunded, at: w.createdAt,
  };
}

/** 失败、被拒、未受理（余额已退回）的 */
const isFailed = (w) => ['failed', 'rejected', 'refused'].includes(w.status);

export class WithdrawService {
  /**
   * @param {object} deps
   * @param {import('./mysql-db.js').MySqlDB} deps.db
   * @param {import('./lobby.js').Lobby} deps.lobby 用来推送余额变化
   * @param {ReturnType<import('./gwallet.js').createGwallet>|null} deps.gw 没配置 gwallet 时为 null（提现关闭）
   * @param {import('./notify.js').Notifier} [deps.notifier] 提现提交、到账、失败退回时发通知邮件
   * @param {() => number} [deps.now]
   */
  constructor({ db, lobby, gw, notifier = null, now = Date.now }) {
    this.db = db;
    this.lobby = lobby;
    this.gw = gw;
    /** 通知邮件（Notifier）：提现提交、到账、失败退回，可以不传 */
    this.notifier = notifier;
    this.now = now;
    this.syncing = false;
  }

  get enabled() {
    return !!this.gw;
  }

  /** 当前的审核规则 */
  auditRules() {
    return { ...AUDIT_DEFAULT, ...(this.db.getMeta('withdrawAudit') || {}) };
  }

  /** 后台修改审核规则 */
  setAuditRules(input) {
    const r = normalizeAudit(input);
    if (r.error) return r;
    this.db.setMeta('withdrawAudit', r.rules);
    log.info('修改提现审核规则', r.rules);
    return { ok: true, rules: r.rules };
  }

  /**
   * 这笔提现要不要人工审核，返回命中的规则（空数组 = 不用审核）
   * @param {object} u 用户
   * @param {number} units 提现数额（0.001 USDT）
   */
  auditReasons(u, units) {
    const a = this.auditRules();
    if (!a.on) return [];
    const out = [];
    const now = this.now();
    if (a.minUsdt > 0 && units >= a.minUsdt * USDT_UNIT) out.push(`单笔 ≥ ${a.minUsdt} USDT`);
    if (a.newDays > 0 && u.createdAt && now - u.createdAt < a.newDays * 86400e3) out.push(`注册不满 ${a.newDays} 天`);
    const mine = this.db.withdrawalsOf(u.id).filter((w) => !isFailed(w));
    if (a.first && !mine.length) out.push('首次提现');
    const today = bjDay(now);
    if (a.dailyCount > 0 && mine.filter((w) => bjDay(w.createdAt) === today).length >= a.dailyCount) out.push(`当天第 ${a.dailyCount + 1} 笔起`);
    if (u.withdrawAudit) out.push('后台标记该玩家提现要审核');
    return out;
  }

  /** 前端显示用的规则（手续费、单笔上限按 VIP 等级） */
  /** 这个用户的提现手续费（百分比） */
  feeFor(u) {
    return withdrawFeeOf(u?.vip || 0, this.db.getMeta('withdrawFees')) ?? WITHDRAW_FEE_PCT;
  }

  config(uid) {
    const u = this.db.getUser(uid);
    return {
      enabled: this.enabled, feePct: this.feeFor(u), min: WITHDRAW_MIN_USDT, max: maxFor(u),
      chains: CHAINS.filter((c) => chainsOpen(this.db).includes(c.chain)).map(({ chain, name }) => ({ chain, name })),
    };
  }

  /** 某个用户最近的提现记录（新的在前） */
  history(uid, limit = 20) {
    return this.db.withdrawalsOf(uid)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map(view);
  }

  /**
   * 检查一笔提现能不能发起（网络、地址、数量、上下限、余额），不改任何数据。
   * 发提现验证码前、真正提现时都用它。
   * @param {number} uid
   * @param {{chain:string, to:string, units:number}} p
   * @returns {{error:string}|{chain:string, chainName:string, to:string, units:number, fee:number, net:number, scope:string}}
   *   scope：这笔提现的“指纹”（网络 + 地址 + 数量），验证码只对同一个 scope 有效
   */
  check(uid, { chain, to, units }) {
    if (!this.gw) return { error: '提现功能暂未开放' };
    const u = this.db.getUser(uid);
    if (!u || u.bot) return { error: '用户不存在' };
    const c = CHAINS.find((x) => x.chain === chain);
    if (!c) return { error: '请选择提现网络' };
    if (!chainsOpen(this.db).includes(chain)) return { error: `${c.name} 网络暂不支持提现，请换一个网络` };
    to = String(to || '').trim();
    // 格式 + 校验位（TRON Base58Check、EVM 大小写混合时的 EIP-55），拦住抄错的地址
    const bad = validateAddress(chain, to);
    if (bad) return { error: bad };
    if (!Number.isSafeInteger(units) || units <= 0) return { error: '请输入提现数量' };
    if (units < WITHDRAW_MIN_USDT * USDT_UNIT) return { error: `单笔最少提现 ${WITHDRAW_MIN_USDT} USDT` };
    const max = maxFor(u);
    if (units > max * USDT_UNIT) return { error: `单笔最多提现 ${max} USDT` };
    if (units > (u.usdt || 0)) return { error: 'USDT 余额不足' };
    const { fee, net } = withdrawFee(units, this.feeFor(u));
    return { chain, chainName: c.name, to, units, fee, net, scope: withdrawScope({ chain, to, units }) };
  }

  /**
   * 发起提现。
   * @param {number} uid
   * @param {{chain:string, to:string, units:number}} p units：要从余额扣的数额（0.001 USDT 单位，含手续费）
   * @param {{verify?: (info:object) => string|null}} [opt] verify：其他条件都通过、扣余额之前调用（校验邮箱验证码，
   *   info 是 check() 的结果，带 scope），返回错误信息就不提现
   * @returns {Promise<{ok:true, withdrawal:object}|{error:string}>}
   */
  async request(uid, p, { verify } = {}) {
    const info = this.check(uid, p);
    if (info.error) return info;
    const { chain, to, units, fee, net } = info;
    const u = this.db.getUser(uid);
    const have = u.usdt || 0;
    const vErr = verify?.(info);
    if (vErr) return { error: vErr };
    const audit = this.auditReasons(u, units);

    // 先扣余额、记单（同步完成），写进数据库后才调 gwallet
    const rec = {
      requestId: `wd_${uid}_${this.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
      uid, chain, token: 'USDT', to, units, fee, net, amount: unitsToAmount(net),
      status: audit.length ? 'audit' : 'submitting', withdrawalId: null, txHash: null, reason: null, refunded: false,
      auditReason: audit.length ? audit.join('；').slice(0, 255) : null, auditBy: null, auditAt: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.db.updateUser(uid, { usdt: have - units });
    this.db.putWithdrawal(rec);
    this.lobby.markDirty(uid);
    await this.db.flush();
    log.info('提现申请', { uid, requestId: rec.requestId, chain, to, units, fee, net, usdtAfter: have - units, audit: rec.auditReason });
    if (rec.status === 'audit') {
      this.notifier?.withdrawSubmitted(rec);
      return { ok: true, withdrawal: view(rec) };
    }
    await this.submit(rec);
    // 已经结束的（当场被拒、退回）由 finish() 发结果邮件，这里只发“已提交”
    if (!FINAL.has(rec.status)) this.notifier?.withdrawSubmitted(rec);
    return { ok: true, withdrawal: view(rec) };
  }

  /**
   * 后台审核通过：提交给 gwallet
   * @returns {Promise<{ok:true, withdrawal:object}|{error:string, status?:number}>}
   */
  async approve(requestId, admin) {
    const rec = this.db.getWithdrawal(String(requestId || ''));
    if (!rec) return { error: '提现记录不存在', status: 404 };
    if (rec.status !== 'audit') return { error: '这笔提现不在待审核状态' };
    if (!this.gw) return { error: '提现功能未开启（gwallet 未配置），不能出款' };
    rec.status = 'submitting';
    rec.auditBy = String(admin || '').slice(0, 32) || null;
    rec.auditAt = this.now();
    rec.updatedAt = this.now();
    this.db.putWithdrawal(rec);
    await this.db.flush(); // 先落盘再调 gwallet，和新提现一样
    log.info('提现审核通过', { requestId: rec.requestId, uid: rec.uid, admin: rec.auditBy });
    this.lobby.emitToUser(rec.uid, 'withdraw', view(rec));
    await this.submit(rec);
    return { ok: true, withdrawal: view(rec) };
  }

  /**
   * 后台审核拒绝：退回余额，通知玩家
   * @returns {Promise<{ok:true, withdrawal:object}|{error:string, status?:number}>}
   */
  async reject(requestId, admin, reason) {
    const rec = this.db.getWithdrawal(String(requestId || ''));
    if (!rec) return { error: '提现记录不存在', status: 404 };
    if (rec.status !== 'audit') return { error: '这笔提现不在待审核状态' };
    reason = String(reason || '').trim().slice(0, 100);
    if (!reason) return { error: '请填写拒绝原因（会告诉玩家）' };
    rec.auditBy = String(admin || '').slice(0, 32) || null;
    rec.auditAt = this.now();
    log.info('提现审核拒绝', { requestId: rec.requestId, uid: rec.uid, admin: rec.auditBy, reason });
    await this.finish(rec, 'rejected', `审核未通过：${reason}`);
    return { ok: true, withdrawal: view(rec) };
  }

  /** 把提现单提交给 gwallet（新单或结果不确定的单都用同一个 requestId） */
  async submit(rec) {
    try {
      const data = await this.gw.withdraw({
        requestId: rec.requestId, userId: String(rec.uid), chain: rec.chain, token: rec.token, to: rec.to, amount: rec.amount,
      });
      await this.apply(rec, data);
    } catch (e) {
      if (e.status === 400) {
        // 明确没有建单：退回余额
        await this.finish(rec, 'refused', e.gwMessage || '提现申请未通过');
      } else if (e.status === 409) {
        log.error('提现单号冲突（409），需要人工核对', { requestId: rec.requestId, uid: rec.uid, err: e });
      } else {
        log.warn('提现提交结果不确定，稍后对账', { requestId: rec.requestId, uid: rec.uid, err: e });
      }
    }
  }

  /**
   * 用 gwallet 返回 / 推送的提现记录更新本地记录。
   * @param {object} rec 本地记录
   * @param {object} data gwallet 的提现记录
   */
  async apply(rec, data) {
    if (!data || data.requestId !== rec.requestId || FINAL.has(rec.status)) return;
    rec.withdrawalId = data.withdrawalId ?? rec.withdrawalId;
    rec.txHash = data.txHash || rec.txHash;
    if (data.status === 'done' || data.status === 'failed' || data.status === 'rejected') {
      await this.finish(rec, data.status, data.reason || null);
      return;
    }
    if (data.status && data.status !== rec.status) {
      rec.status = data.status;
      rec.updatedAt = this.now();
      this.db.putWithdrawal(rec);
      this.lobby.emitToUser(rec.uid, 'withdraw', view(rec));
    }
  }

  /** 到达最终状态；没有转出的（failed / rejected / refused）退回余额，只退一次 */
  async finish(rec, status, reason) {
    if (FINAL.has(rec.status)) return;
    rec.status = status;
    rec.reason = reason;
    rec.updatedAt = this.now();
    log.info('提现结束', { requestId: rec.requestId, uid: rec.uid, status, reason, txHash: rec.txHash, refund: status !== 'done' && !rec.refunded ? rec.units : 0 });
    if (status !== 'done' && !rec.refunded) {
      rec.refunded = true;
      const u = this.db.getUser(rec.uid);
      if (u) this.db.updateUser(rec.uid, { usdt: (u.usdt || 0) + rec.units });
      this.lobby.markDirty(rec.uid);
    }
    this.db.putWithdrawal(rec);
    this.lobby.emitToUser(rec.uid, 'withdraw', view(rec));
    await this.db.flush();
    this.notifier?.withdrawFinished(rec);
  }

  /**
   * gwallet 推送的提现结果（withdrawal.completed / failed / rejected）。重复推送没有副作用。
   * @param {object} e
   */
  async notify(e) {
    const rec = this.db.getWithdrawal(String(e?.requestId || ''));
    if (!rec || String(e.userId) !== String(rec.uid)) {
      log.warn('收到未知的提现推送', { requestId: e?.requestId, withdrawalId: e?.withdrawalId });
      return;
    }
    await this.apply(rec, e);
  }

  /**
   * 对账：查询所有还没结束的提现。提交结果不确定、gwallet 上查不到的，用同一个 requestId 再提交一次。
   * @returns {Promise<number>} 本次变成最终状态的笔数
   */
  async sync() {
    if (!this.gw || this.syncing) return 0;
    this.syncing = true;
    let n = 0;
    try {
      for (const rec of this.db.allWithdrawals().filter((w) => !FINAL.has(w.status) && w.status !== 'audit')) { // 待审核的还没提交
        try {
          const data = await this.gw.withdrawalByRequestId(rec.requestId);
          if (!data) {
            if (rec.status === 'submitting') await this.submit(rec);
          } else {
            await this.apply(rec, data);
          }
          if (FINAL.has(rec.status)) n++;
        } catch (e) {
          log.warn('提现对账失败', { requestId: rec.requestId, err: e });
        }
      }
    } finally {
      this.syncing = false;
    }
    return n;
  }
}
