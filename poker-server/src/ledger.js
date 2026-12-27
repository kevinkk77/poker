/**
 * @file 玩家自己的趣豆流水、USDT 流水（个人中心「财富」页）
 *
 * 数据来自 db.coinLogPage / db.usdtLogPage（MySQL 里把对局、coin_log、充值、提现、usdt_log 合在一起按时间分页），
 * 这里按“给玩家看”的口径整理一遍：
 *   - 后台调整：不给原因（原因是客服写给后台看的）
 *   - 推荐返佣：usdt_log 的说明是给后台看的（带 ID、二级伙伴全名），换成和推荐页一样的脱敏说法（从 refLog 里按时间和金额找）
 *   - 充值：只有入账的才算进变动；提现：退回了的不算支出
 */
import { refFromText, formatUsdt } from '../../shared/currency.js';
import { publicEntry, REF_RATES_OLD } from './referral.js';

/** 页面上的筛选 → 要查的类型 */
export const COIN_FILTERS = {
  game: ['game'],
  welfare: ['register', 'checkin', 'task', 'gift', 'vip'],
  fee: ['fee'],
  exchange: ['exchange', 'redeem'],
  horn: ['horn'],
  admin: ['admin'],
};
export const USDT_FILTERS = {
  deposit: ['deposit'],
  withdraw: ['withdraw'],
  commission: ['commission'],
  exchange: ['exchange', 'redeem'],
};

/** 每页条数 */
export const LEDGER_PAGE_SIZE = 20;

export class LedgerService {
  /** @param {{db: import('./mysql-db.js').MySqlDB}} deps */
  constructor({ db }) {
    this.db = db;
  }

  /** 页码：1 起，最多翻到第 500 页 */
  static page(p) {
    const n = Math.floor(Number(p));
    return Number.isFinite(n) && n >= 1 ? Math.min(n, 500) : 1;
  }

  /**
   * 趣豆流水
   * @param {number} uid
   * @param {{filter?:string, page?:number}} opt filter：COIN_FILTERS 的键，空 = 全部
   */
  async coins(uid, { filter = '', page = 1 } = {}) {
    const size = LEDGER_PAGE_SIZE;
    const r = await this.db.coinLogPage(uid, { kinds: COIN_FILTERS[filter] || null, page, size });
    return {
      total: r.total, page, size,
      list: r.list.map((e) => ({ ...e, note: e.kind === 'admin' ? null : e.note })),
    };
  }

  /**
   * USDT 流水
   * @param {number} uid
   * @param {{filter?:string, page?:number}} opt filter：USDT_FILTERS 的键，空 = 全部
   */
  async usdt(uid, { filter = '', page = 1 } = {}) {
    const size = LEDGER_PAGE_SIZE;
    const r = await this.db.usdtLogPage(uid, { types: USDT_FILTERS[filter] || null, page, size });
    const refLog = this.db.getUser(uid)?.refLog || [];
    return {
      total: r.total, page, size,
      list: r.list.map((e) => {
        const base = { type: e.type, at: e.at, balance: e.balance, note: e.note };
        if (e.type === 'deposit') {
          return { ...base, delta: e.status === 'credited' ? e.units : 0, amount: e.amount, chain: e.chain, status: e.status, txHash: e.txHash };
        }
        if (e.type === 'withdraw') {
          return { ...base, delta: e.refunded ? 0 : -e.units, units: e.units, fee: e.fee, net: e.net, chain: e.chain, status: e.status, reason: e.reason, refunded: e.refunded, txHash: e.txHash, addr: e.addr };
        }
        if (e.type === 'commission') {
          const ref = refLog.find((x) => x.at === e.at && x.amount === e.units);
          const note = ref ? `${refFromText(publicEntry(ref))}充值 ${formatUsdt(ref.deposit)} USDT，返佣 ${ref.rate ?? REF_RATES_OLD[ref.level - 1] ?? '?'}%` : null;
          return { ...base, delta: e.units, note };
        }
        return { ...base, delta: e.units };
      }),
    };
  }
}
