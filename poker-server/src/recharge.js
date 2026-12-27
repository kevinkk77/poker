/**
 * @file USDT 充值（通过 gwallet，支持 ETH / BSC / TRON 三条链）
 *
 * 流程：
 *   1. 用户打开充值面板 → address(uid) 向 gwallet 要充值地址（每个用户固定一个，缓存在用户记录里）
 *   2. 用户往地址转 USDT → gwallet 等链上确认后推送 deposit.confirmed → credit(event) 入账
 *   3. 每分钟 sync() 用 GET /v1/deposits?afterId= 拉一遍，补上漏掉的推送
 *
 * 入账规则：
 *   - 只认 USDT，到账后加到用户的 USDT 余额（用户字段 usdt，0.001 USDT 单位，零头舍去），
 *     不直接变成趣豆；玩家自己用 exchange() 兑换，1 USDT = BEANS_PER_USDT 趣豆
 *   - 充值记录的 beans 字段（历史列名）存到账的 0.001 USDT 单位数，数值上等于能兑换的趣豆数
 *   - 到账同时给推荐人发两级返佣（按充值人的提现费率 6:2:2 分，费率 10% 时直接上级 6%、上级的上级 2%，进他们的 USDT 余额，见 referral.js）
 *   - 按 gwallet 的 depositId 去重：推送可能重复、推送和对账可能都拿到同一笔，只加一次
 *   - 单笔少于 DEPOSIT_MIN_USDT（1 USDT）：只记录（status below_min），不入账、不返佣，发通知告诉玩家；这是规则，不用人工处理
 *   - USDC 等其他币种、找不到的用户：只记录，不入账（status 标出原因），留给人工处理：
 *     后台 resolve() 核实后补入账（status 改成 credited，可以指定入账的用户，金额不超过这笔充值的金额）
 *     或标记为已处理不入账（status ignored），都记下处理人和备注
 *
 * gwallet 的 userId 用我们的用户 id（数字转字符串）。
 */
import { USDT_UNIT, DEPOSIT_MIN_USDT, usdtToUnits, unitsToBeans, beansToUnits, formatUsdt } from '../../shared/currency.js';
import { logger } from './logger.js';
import { commissionNote } from './referral.js';

const rlog = logger('recharge');

/** 每个用户保留的兑换记录条数 */
const EXCHANGE_LOG_MAX = 50;

/** 支持的链（展示顺序：TRON 手续费最低放最前） */
export const CHAINS = [
  { chain: 'tron', name: 'TRON (TRC20)', confirm: '约 1 分钟' },
  { chain: 'bsc', name: 'BSC (BEP20)', confirm: '15 个区块确认，约 1 分钟' },
  { chain: 'eth', name: 'Ethereum (ERC20)', confirm: '12 个区块确认，约 3 分钟' },
];
const CHAIN_KEYS = new Set(CHAINS.map((c) => c.chain));

/**
 * 开放的网络（后台可改，meta chainsOpen = ['tron', …]，默认全开）：开放的链充值、提现都开放。
 * 只影响前端显示哪些链、能往哪条链提现；关掉的链上收到的充值照常入账（玩家可能存过旧地址），
 * 已经提交的提现也照常同步。
 * @param {{getMeta: (k:string) => any}} db
 * @returns {string[]}
 */
export function chainsOpen(db) {
  let m = db.getMeta('chainsOpen');
  if (m && !Array.isArray(m)) m = m.deposit; // 早先充值、提现分开设置时存的是 { deposit, withdraw }
  const all = CHAINS.map((c) => c.chain);
  return Array.isArray(m) && m.some((k) => CHAIN_KEYS.has(k)) ? all.filter((k) => m.includes(k)) : all;
}

/**
 * 后台修改开放的网络：至少留一条链
 * @param {string[]} list
 * @returns {{ok:true, chains:string[]}|{error:string}}
 */
export function setChainsOpen(db, list) {
  if (!Array.isArray(list) || list.some((c) => !CHAIN_KEYS.has(c))) return { error: '网络不对' };
  const out = CHAINS.map((c) => c.chain).filter((c) => list.includes(c));
  if (!out.length) return { error: '至少要开放一个网络' };
  db.setMeta('chainsOpen', out);
  return { ok: true, chains: out };
}

/** 发给用户看的一条充值记录 */
function view(d) {
  return {
    depositId: d.depositId, chain: d.chain, token: d.token, amount: d.amount, beans: d.beans,
    status: d.status, txHash: d.txHash, at: d.creditedAt || d.receivedAt,
  };
}

export class RechargeService {
  /**
   * @param {object} deps
   * @param {import('./mysql-db.js').MySqlDB} deps.db
   * @param {import('./lobby.js').Lobby} deps.lobby 用它的钱包加趣豆、给用户推送消息
   * @param {ReturnType<import('./gwallet.js').createGwallet>|null} deps.gw 没配置 gwallet 时为 null（充值关闭）
   * @param {import('./referral.js').ReferralService} [deps.referral] 到账后给上级发两级返佣
   * @param {import('./notify.js').Notifier} [deps.notifier] 充值到账后发通知邮件
   * @param {() => number} [deps.now]
   */
  constructor({ db, lobby, gw, referral = null, notifier = null, now = Date.now }) {
    this.db = db;
    this.referral = referral;
    /** 通知邮件（Notifier），可以不传 */
    this.notifier = notifier;
    this.lobby = lobby;
    this.gw = gw;
    this.now = now;
    /** 正在对账（避免定时器叠加） */
    this.syncing = false;
  }

  get enabled() {
    return !!this.gw;
  }

  /**
   * 用户的充值地址（[{ chain, name, confirm, address }]），只返回后台开放的网络。
   * 第一次调 gwallet 分配（所有支持的链都分配并缓存，后台重新开放某条链时不用再调），以后用缓存。
   * @param {number} uid
   */
  async addresses(uid) {
    if (!this.gw) throw new Error('充值功能未开启');
    let cached = this.db.getUser(uid)?.depositAddresses;
    if (!cached || CHAINS.some((c) => !cached[c.chain])) {
      const list = await this.gw.addresses(String(uid), CHAINS.map((c) => c.chain));
      cached = Object.fromEntries(list.map((a) => [a.chain, a.address]));
      this.db.updateUser(uid, { depositAddresses: cached });
    }
    const open = chainsOpen(this.db);
    return CHAINS.filter((c) => open.includes(c.chain)).map((c) => ({ ...c, address: cached[c.chain] || null }));
  }

  /** 某个用户最近的充值记录（新的在前） */
  history(uid, limit = 20) {
    return this.db.depositsOf(uid)
      .sort((a, b) => b.depositId - a.depositId)
      .slice(0, limit)
      .map(view);
  }

  /**
   * 处理一条已确认的充值（推送或对账拿到的）。重复调用只入账一次。
   * @param {object} e gwallet 的充值记录 / deposit.confirmed 推送
   * 去重检查和记账是同步完成的（不会两次入账）；之后等数据写进数据库再返回，
   * 这样推送接口返回 200 时数据一定已经落盘 / 写进 MySQL。
   * @returns {Promise<{ok:true, credited:boolean, status:string}>}
   */
  async credit(e) {
    const depositId = Number(e?.depositId);
    if (!Number.isSafeInteger(depositId) || depositId <= 0) return { ok: true, credited: false, status: 'invalid' };
    const old = this.db.getDeposit(depositId);
    if (old) { // 已经处理过（上次写库失败的话这里会再写一次）
      await this.db.flush();
      return { ok: true, credited: false, status: old.status };
    }

    const uid = /^\d+$/.test(String(e.userId)) ? Number(e.userId) : null;
    const user = uid != null ? this.db.getUser(uid) : null;
    const beans = usdtToUnits(e.amount); // 0.001 USDT 单位
    let status = 'credited';
    if (!user || user.bot) status = 'unknown_user';
    else if (e.token !== 'USDT') status = 'unsupported_token';
    else if (!CHAIN_KEYS.has(e.chain)) status = 'unsupported_chain';
    else if (beans == null) status = 'bad_amount';
    else if (beans < DEPOSIT_MIN_USDT * USDT_UNIT) status = 'below_min';

    const rec = {
      depositId, uid: user ? uid : null, userId: String(e.userId ?? ''),
      chain: e.chain, token: e.token, amount: String(e.amount ?? ''), amountRaw: e.amountRaw,
      txHash: e.txHash, logIndex: e.logIndex, from: e.from, to: e.to, blockTime: e.blockTime,
      beans: status === 'credited' ? beans : 0, status, receivedAt: this.now(),
    };
    // 先记账再加 USDT 余额，然后立刻写库：这是真钱，不等 300ms 的合并写
    this.db.putDeposit(rec);
    if (status === 'credited') {
      this.addToBalance(rec, uid, beans);
    } else if (status === 'below_min') {
      rlog.info('充值低于最低金额，不入账', { uid, depositId, chain: rec.chain, amount: rec.amount, txHash: rec.txHash });
      this.lobby.emitToUser(uid, 'recharge', view(rec));
    } else {
      rlog.warn('充值未入账，需要人工处理', { depositId, status, chain: rec.chain, coin: rec.token, amount: rec.amount, userId: rec.userId, txHash: rec.txHash });
    }
    await this.db.flush();
    if (status === 'credited' && rec.beans > 0) this.notifier?.depositCredited(rec); // 写进库之后再发，不等发完
    if (status === 'below_min') this.notifier?.depositBelowMin(rec);
    return { ok: true, credited: status === 'credited', status };
  }

  /** 入账：加 USDT 余额、VIP 累计充值、两级返佣，推送给玩家（同步完成，调用方随后写库） */
  addToBalance(rec, uid, units) {
    rec.creditedAt = this.now();
    if (units > 0) {
      this.db.updateUser(uid, { usdt: (this.db.getUser(uid).usdt || 0) + units });
      this.lobby.markDirty(uid);
      this.lobby.addVipPaid(uid, units); // VIP 累计充值（可能升级，返佣按升级后的费率）
      const refs = this.referral?.commission(uid, units, rec.depositId); // 两级返佣（和入账在同一个同步段里，随后一起写库）
      rlog.info('充值入账', { uid, depositId: rec.depositId, chain: rec.chain, amount: rec.amount, units, after: this.db.getUser(uid).usdt, txHash: rec.txHash, by: rec.handledBy || undefined });
      for (const r of refs || []) rlog.info('推荐返佣', { uid: r.uid, tier: r.level, units: r.amount, fromUid: uid, depositId: rec.depositId });
    }
    this.lobby.emitToUser(uid, 'recharge', view(rec));
  }

  /**
   * 后台人工处理一笔未入账的充值（不含已入账、低于最低金额、已处理过的）。
   * @param {number} depositId
   * @param {{action:'credit'|'ignore', uid?:number, usdt?:string|number, note:string, admin:string}} p
   *   credit：入账给 uid（默认记录里的用户），金额 usdt（默认这笔充值的金额，不能超过它；USDC 等按 1:1 折成 USDT）
   *   ignore：标记为已处理，不入账（比如已经原路退回）
   * @returns {Promise<{ok:true, deposit:object}|{error:string, status?:number}>}
   */
  async resolve(depositId, { action, uid, usdt, note, admin } = {}) {
    const cur = this.db.getDeposit(Number(depositId));
    if (!cur) return { error: '充值记录不存在', status: 404 };
    if (['credited', 'below_min', 'ignored'].includes(cur.status)) return { error: '这笔充值不需要人工处理' };
    note = String(note || '').trim().slice(0, 200);
    if (!note) return { error: '请填写处理备注' };
    const by = String(admin || '').slice(0, 32) || null;
    // 改的是一份拷贝再 putDeposit：用户变了时按用户的索引要从旧用户挪到新用户
    if (action === 'ignore') {
      const rec = { ...cur, status: 'ignored', handledBy: by, handleNote: note };
      this.db.putDeposit(rec);
      rlog.info('充值人工标记为不入账', { depositId: rec.depositId, by, note, old: cur.status });
      await this.db.flush();
      return { ok: true, deposit: view(rec) };
    }
    if (action !== 'credit') return { error: '未知操作' };
    const to = Number(uid ?? cur.uid);
    const user = Number.isSafeInteger(to) ? this.db.getUser(to) : null;
    if (!user || user.bot) return { error: '入账的用户不存在' };
    const max = usdtToUnits(cur.amount);
    const units = usdt == null || usdt === '' ? max : usdtToUnits(String(usdt));
    if (!units || units <= 0) return { error: '请输入入账金额' };
    if (max != null && units > max) return { error: `入账金额不能超过这笔充值的金额 ${cur.amount}` };
    const rec = { ...cur, status: 'credited', uid: to, beans: units, handledBy: by, handleNote: `${note}（原状态 ${cur.status}）`.slice(0, 255) };
    this.db.putDeposit(rec);
    this.addToBalance(rec, to, units);
    await this.db.flush();
    this.notifier?.depositCredited(rec);
    return { ok: true, deposit: view(rec) };
  }

  /**
   * 对账：从上次的位置开始，把 gwallet 上的充值记录全部拉一遍，没处理过的入账。
   * @returns {Promise<number>} 本次新入账的笔数
   */
  async sync() {
    if (!this.gw || this.syncing) return 0;
    this.syncing = true;
    let n = 0;
    try {
      let cursor = Number(this.db.getMeta('gwalletCursor') || 0);
      for (;;) {
        const list = await this.gw.deposits(cursor, 200);
        for (const e of list) {
          if ((await this.credit(e)).credited) n++;
          cursor = Math.max(cursor, Number(e.depositId) || 0);
        }
        this.db.setMeta('gwalletCursor', cursor);
        if (list.length < 200) break;
      }
    } finally {
      this.syncing = false;
    }
    return n;
  }

  /**
   * 把 USDT 余额兑换成趣豆（1 USDT = BEANS_PER_USDT 趣豆），等写进数据库再返回。
   * @param {number} uid
   * @param {number} units 要兑换的 USDT（0.001 USDT 单位的正整数）
   * @returns {Promise<{ok:true, units:number, beans:number}|{error:string}>}
   */
  async exchange(uid, units) {
    const u = this.db.getUser(uid);
    if (!u || u.bot) return { error: '用户不存在' };
    if (!Number.isSafeInteger(units) || units <= 0) return { error: '请输入要兑换的 USDT 数量' };
    const have = u.usdt || 0;
    if (units > have) return { error: 'USDT 余额不足' };
    const beans = unitsToBeans(units);
    if (beans <= 0) return { error: '兑换数量太少' };
    const at = this.now();
    const log = [{ at, usdt: units, beans }, ...(u.exchanges || [])].slice(0, EXCHANGE_LOG_MAX);
    this.db.updateUser(uid, { usdt: have - units, exchanges: log });
    this.lobby.logUsdt(uid, 'exchange', -units, `换成 ${beans} 趣豆`, at);
    this.lobby.wallet.give(uid, beans); // 同步完成，不会和别的操作交错
    this.lobby.logCoins(uid, 'exchange', beans, `${formatUsdt(units)} USDT 换趣豆`, at); // 和 exchanges 记录同一个时间（initLedger 按它去重）
    rlog.info('USDT 兑换趣豆', { uid, units, beans, usdtAfter: have - units });
    await this.db.flush();
    return { ok: true, units, beans };
  }

  /**
   * 把趣豆兑换回 USDT 余额（BEANS_PER_USDT 趣豆 = 1 USDT），等写进数据库再返回。
   * 只动钱包里的趣豆：已经买进德州筹码、押在台面上的不算。记录和 exchange() 共用 exchanges，带 to: 'usdt'。
   * 只有充值到账过的玩家能换，而且只能换“充值换来的 + 牌局里赢来的”（Lobby.redeemable），送的（bonus）不行。
   * @param {number} uid
   * @param {number} beans 要兑换的趣豆（正整数）
   * @returns {Promise<{ok:true, units:number, beans:number}|{error:string}>}
   */
  async exchangeToUsdt(uid, beans) {
    const u = this.db.getUser(uid);
    if (!u || u.bot) return { error: '用户不存在' };
    if (!Number.isSafeInteger(beans) || beans <= 0) return { error: '请输入要兑换的趣豆数量' };
    if (!this.lobby.hasRecharged(uid)) return { error: '充值到账过的玩家才能把趣豆换回 USDT' };
    const have = u.coins || 0;
    if (beans > have) return { error: '趣豆不足' };
    const can = this.lobby.redeemable(u);
    if (beans > can) return { error: `最多能换回 ${can} 趣豆：注册、打卡、任务送的趣豆不能换回 USDT` };
    const units = beansToUnits(beans);
    if (units <= 0) return { error: '兑换数量太少' };
    // 先扣趣豆再加 USDT，中间没有 await，不会和别的操作交错
    this.lobby.wallet.take(uid, beans);
    const usdt = (this.db.getUser(uid).usdt || 0) + units;
    const at = this.now();
    const log = [{ at, usdt: units, beans, to: 'usdt' }, ...(u.exchanges || [])].slice(0, EXCHANGE_LOG_MAX);
    this.db.updateUser(uid, { usdt, exchanges: log });
    this.lobby.logCoins(uid, 'redeem', -beans, `换回 ${formatUsdt(units)} USDT`, at);
    this.lobby.logUsdt(uid, 'redeem', units, `${beans} 趣豆换回`, at);
    rlog.info('趣豆兑换 USDT', { uid, units, beans, usdtAfter: usdt });
    await this.db.flush();
    return { ok: true, units, beans };
  }

  /**
   * VIP 上线前的充值补进累计充值（vipPaid），只做一次（meta vipInit）。流水从上线开始累计，不补。
   * 补的时候不发升级消息（只有充值、没有流水的够不上 VIP1）。
   * @returns {number} 补了多少个用户
   */
  initVip() {
    if (this.db.getMeta('vipInit')) return 0;
    const paid = new Map();
    for (const d of this.db.allDeposits()) {
      if (d.status === 'credited' && d.uid != null && d.beans > 0) paid.set(d.uid, (paid.get(d.uid) || 0) + d.beans);
    }
    for (const [uid, units] of paid) {
      if (!this.db.getUser(uid)) continue;
      this.db.updateUser(uid, { vipPaid: units });
    }
    this.db.setMeta('vipInit', Date.now());
    rlog.info('补 VIP 累计充值', { users: paid.size });
    return paid.size;
  }

  /**
   * 上线“送的趣豆不能换回”之前的老用户没有 bonus 字段，启动时补一次（meta.bonusInit 记着，只做一次）：
   * 没充值过的，余额全算送的；充值过的，余额里超出“USDT 兑换来的趣豆”（最近 50 条兑换记录）的部分算送的。
   * @returns {number} 补了多少个用户
   */
  initBonus() {
    if (this.db.getMeta('bonusInit')) return 0;
    let n = 0;
    for (const u of this.db.allUsers()) {
      if (u.bot || u.bonus != null) continue;
      const bought = this.lobby.hasRecharged(u.id)
        ? (u.exchanges || []).filter((x) => x.to !== 'usdt').reduce((a, x) => a + (x.beans || 0), 0)
        : 0;
      this.db.updateUser(u.id, { bonus: Math.max(0, (u.coins || 0) - bought) });
      n++;
    }
    this.db.setMeta('bonusInit', Date.now());
    rlog.info('补老用户的赠送趣豆（bonus）', { users: n });
    return n;
  }

  /**
   * 把流水上线前的兑换（用户字段 exchanges，最近 50 条）、返佣（refLog，最近 200 条）补进 coin_log / usdt_log，只做一次（meta ledgerInit）。
   * 当时的余额不知道，balance 为空；按 用户 + 类型 + 时间 去重，已经记过的不重复补。
   * 打卡、任务以前只记了次数，没有明细，补不了。
   * @returns {Promise<{coin:number, usdt:number}|null>} 补了多少条；已经补过返回 null
   */
  async initLedger() {
    if (this.db.getMeta('ledgerInit')) return null;
    const kinds = ['exchange', 'redeem', 'commission'];
    const coinKeys = await this.db.logKeys('coin_log', kinds);
    const usdtKeys = await this.db.logKeys('usdt_log', kinds);
    const n = { coin: 0, usdt: 0 };
    const add = (keys, fn, uid, e, cnt) => {
      if (keys.has(`${uid}:${e.kind}:${e.at}`)) return;
      fn.call(this.db, uid, { ...e, balance: null });
      n[cnt]++;
    };
    for (const u of this.db.allUsers()) {
      if (u.bot) continue;
      // 老的在前插入，id 顺序和时间顺序一致
      for (const x of (u.exchanges || []).slice().reverse()) {
        const back = x.to === 'usdt';
        const kind = back ? 'redeem' : 'exchange';
        add(coinKeys, this.db.addCoinLog, u.id, { kind, at: x.at, delta: back ? -x.beans : x.beans,
          note: back ? `换回 ${formatUsdt(x.usdt)} USDT` : `${formatUsdt(x.usdt)} USDT 换趣豆` }, 'coin');
        add(usdtKeys, this.db.addUsdtLog, u.id, { kind, at: x.at, delta: back ? x.usdt : -x.usdt,
          note: back ? `${x.beans} 趣豆换回` : `换成 ${x.beans} 趣豆` }, 'usdt');
      }
      for (const r of (u.refLog || []).slice().reverse()) {
        add(usdtKeys, this.db.addUsdtLog, u.id, { kind: 'commission', at: r.at, delta: r.amount, note: commissionNote(r) }, 'usdt');
      }
    }
    this.db.setMeta('ledgerInit', Date.now());
    await this.db.flush();
    rlog.info('补兑换、返佣流水', n);
    return n;
  }

  /** 后台统计：充值总额（USDT）、笔数、折合趣豆 */
  stats() {
    let usdt = 0, beans = 0, count = 0, pending = 0;
    for (const d of this.db.allDeposits()) {
      if (d.status === 'credited') { count++; beans += d.beans; usdt += d.beans / USDT_UNIT; } else if (d.status !== 'below_min') pending++; // 低于最低金额是规则不入账，不算待处理
    }
    return { count, usdt: Math.round(usdt * 1000) / 1000, beans, unhandled: pending };
  }
}
