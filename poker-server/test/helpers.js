/**
 * @file 测试辅助工具：假时钟、内存钱包、内存数据库、可复现的伪随机数、测试用户
 */
import { MemStore, HISTORY_MAX } from '../src/mem-store.js';
import { pairKey } from '../src/mysql-db.js';

/**
 * 内存数据库（只给测试用）：和 MySqlDB 同一个 MemStore，方法一样，只是不连 MySQL、什么都不持久化。
 * 牌局、钱包、充值等逻辑测试用它，跑得快、互不影响；MySQL 本身的读写在 mysql-db.test.js 里用真实库测。
 * 战绩存在 db.data.history[uid]（新的在前，每人最多 HISTORY_MAX 条），测试里可以直接同步读。
 */
export class MemDB extends MemStore {
  constructor() {
    super();
    this.data.history = {};
    /** 趣豆流水 uid → [{kind, delta, balance, note, at}]（先后顺序） */
    this.data.coinLog = {};
    /** USDT 流水 uid → [{kind, delta, balance, note, at}]（先后顺序） */
    this.data.usdtLog = {};
    /** 系统消息 uid → [消息]（先后顺序）；私信 "小:大" → [消息] */
    this.data.sysMessages = {};
    this.data.chatMessages = {};
    this.saveTimer = null; // 和 MySqlDB 一样有这个字段（有些测试会清它）
  }

  /** 玩家 IP：uid → ip → {first, last, times} */
  addIp(uid, ip, at = Date.now()) {
    const m = ((this.data.ips ||= {})[uid] ||= {});
    const o = (m[ip] ||= { first: at, last: at, times: 0 });
    o.last = Math.max(o.last, at);
    o.times++;
  }

  /** 同桌输赢：`day|a|b` → {rounds, flow, vol, at} */
  addPairFlow({ day, a, b, rounds, flow, vol, at }) {
    const o = ((this.data.pairFlow ||= {})[`${day}|${a}|${b}`] ||= { rounds: 0, flow: 0, vol: 0, at });
    o.rounds += rounds;
    o.flow += Math.trunc(flow);
    o.vol += Math.trunc(vol);
    o.at = Math.max(o.at, at);
  }

  /** 每局一行：id → {game, table, tier, players, rake, vol, startedAt, endedAt} */
  addRound(r) {
    const o = ((this.data.rounds ||= {})[r.id] ||= { game: r.game, table: r.table, tier: r.tier || 'normal', players: 0, rake: 0, vol: 0, startedAt: r.startedAt, endedAt: r.endedAt });
    o.players++;
    o.rake += r.rake || 0;
    o.vol += r.vol || 0;
    o.endedAt = Math.max(o.endedAt, r.endedAt);
  }

  /** 每人每天每游戏汇总：`uid|game|tier|practice` → {rounds, wins, delta, rake, turnover}（测试不分日期） */
  addDaily(d) {
    const o = ((this.data.daily ||= {})[`${d.uid}|${d.game}|${d.tier || 'normal'}|${d.practice ? 1 : 0}`] ||= { rounds: 0, wins: 0, delta: 0, rake: 0, turnover: 0 });
    o.rounds++;
    if (d.won) o.wins++;
    o.delta += d.delta || 0;
    o.rake += d.rake || 0;
    o.turnover += d.turnover || 0;
  }

  addHistory(uid, entry) {
    const list = (this.data.history[uid] ||= []);
    list.unshift(entry);
    if (list.length > HISTORY_MAX) list.length = HISTORY_MAX;
  }

  addCoinLog(uid, entry) {
    (this.data.coinLog[uid] ||= []).push(entry);
  }

  addUsdtLog(uid, entry) {
    (this.data.usdtLog[uid] ||= []).push(entry);
  }

  addSysMessage(m) {
    (this.data.sysMessages[m.uid] ||= []).push({ id: m.id, kind: m.kind, title: m.title, body: m.body, at: m.at });
  }

  async getSysMessages(uid, { before = null, limit = 20 } = {}) {
    return (this.data.sysMessages[uid] || []).filter((m) => !before || m.id < before).slice().reverse().slice(0, limit);
  }

  addChatMessage(m) {
    (this.data.chatMessages[pairKey(m.from, m.to)] ||= []).push({ ...m });
  }

  async getChatMessages(a, b, { before = null, limit = 30 } = {}) {
    return (this.data.chatMessages[pairKey(a, b)] || []).filter((m) => !before || m.id < before).slice().reverse().slice(0, limit);
  }

  /** 工单：全部（含已结束）存在 data.allTickets，消息在 data.ticketMessages */
  ticketChanged(t) {
    (this.data.allTickets ||= {})[t.id] = { ...t };
  }

  addTicketMessage(m) {
    ((this.data.ticketMessages ||= {})[m.ticket] ||= []).push({ id: m.id, ticket: m.ticket, uid: m.uid, sender: m.sender, admin: m.admin ?? null, text: m.text, at: m.at });
  }

  async getTicket(id) {
    const t = this.data.allTickets?.[Number(id)];
    return t ? { ...t } : null;
  }

  async ticketsOf(uid, { limit = 20 } = {}) {
    return Object.values(this.data.allTickets || {}).filter((t) => t.uid === uid).sort((a, b) => b.id - a.id).slice(0, limit).map((t) => ({ ...t }));
  }

  async getTicketMessages(ticketId) {
    return (this.data.ticketMessages?.[Number(ticketId)] || []).map((m) => ({ ...m }));
  }

  async logKeys(table, kinds) {
    const map = table === 'coin_log' ? this.data.coinLog : this.data.usdtLog;
    const keys = new Set();
    for (const [uid, list] of Object.entries(map)) for (const e of list) if (kinds.includes(e.kind)) keys.add(`${uid}:${e.kind}:${e.at}`);
    return keys;
  }

  async getHistory(uid, { game, limit = HISTORY_MAX } = {}) {
    const list = this.data.history[uid] || [];
    return (game ? list.filter((h) => h.game === game) : list).slice(0, limit);
  }

  /** 和 MySqlDB.coinLogPage 一样：对局（非人机、输赢不为 0）+ coinLog，新的在前分页 */
  async coinLogPage(uid, { kinds = null, page = 1, size = 20 } = {}) {
    const want = (k) => !kinds || kinds.includes(k);
    const all = [
      ...(want('game') ? (this.data.history[uid] || []).filter((h) => !h.practice && h.delta).map((h) => ({ kind: 'game', game: h.game, table: h.table ?? null, won: !!h.won, delta: h.delta, rake: h.rake || 0, balance: null, note: null, at: h.at })) : []),
      ...(this.data.coinLog[uid] || []).filter((e) => want(e.kind)).map((e) => ({ kind: e.kind, game: null, table: null, won: null, delta: e.delta, rake: 0, balance: e.balance ?? null, note: e.note ?? null, at: e.at })),
    ].sort((a, b) => b.at - a.at);
    return { total: all.length, list: all.slice((page - 1) * size, page * size) };
  }

  /** 和 MySqlDB.usdtLogPage 一样：充值 + 提现 + usdtLog，新的在前分页 */
  async usdtLogPage(uid, { types = null, page = 1, size = 20 } = {}) {
    const want = (t) => !types || types.includes(t);
    const all = [
      ...(want('deposit') ? this.depositsOf(uid).map((d) => ({ type: 'deposit', id: String(d.depositId), at: d.receivedAt, chain: d.chain, amount: d.amount, units: d.beans, fee: 0, net: null, balance: null, status: d.status, reason: null, note: null, txHash: d.txHash, addr: d.from, refunded: false })) : []),
      ...(want('withdraw') ? this.withdrawalsOf(uid).map((w) => ({ type: 'withdraw', id: w.requestId, at: w.createdAt, chain: w.chain, amount: null, units: w.units, fee: w.fee, net: w.net, balance: null, status: w.status, reason: w.reason ?? null, note: null, txHash: w.txHash ?? null, addr: w.to, refunded: !!w.refunded })) : []),
      ...(this.data.usdtLog[uid] || []).filter((e) => want(e.kind)).map((e, i) => ({ type: e.kind, id: String(i), at: e.at, chain: null, amount: null, units: e.delta, fee: 0, net: null, balance: e.balance ?? null, status: null, reason: null, note: e.note ?? null, txHash: null, addr: null, refunded: false })),
    ].sort((a, b) => b.at - a.at);
    return { total: all.length, list: all.slice((page - 1) * size, page * size) };
  }

  async purgeHistory() { return 0; }
  async maintain() { return {}; }
  async flush() {}
  async close() {}
}

/** 新建一个空的内存数据库 */
export const memDB = () => new MemDB();

/**
 * 假时钟：替代真实的 setTimeout，计时器只有在调用 tick() 时才触发。
 * 这样测试可以瞬间“快进”到下一个事件，而且结果完全确定。
 */
export function fakeClock() {
  let now = 0;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms) { const id = ++seq; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    pending: () => timers.size,
    /** 触发最早的一个计时器；没有计时器时返回 false */
    tick() {
      let best = null;
      for (const [id, t] of timers) if (!best || t.at < best[1].at) best = [id, t];
      if (!best) return false;
      timers.delete(best[0]);
      now = best[1].at;
      best[1].fn();
      return true;
    },
  };
}

/**
 * 内存钱包：实现与大厅钱包相同的接口，每个用户首次访问时自动拥有 initial 个趣豆。
 * 余额不足时 take 会抛出异常，用于发现“扣成负数”的错误。
 */
export function memWallet(initial = 10000) {
  const coins = {};
  const stats = [];
  return {
    coins,
    stats,
    balance: (u) => coins[u] ?? (coins[u] = initial),
    take(u, n) { this.balance(u); if (n > coins[u]) throw new Error('余额不足'); coins[u] -= n; },
    give(u, n) { this.balance(u); coins[u] += n; },
    stat(u, game, won) { stats.push({ u, game, won }); },
  };
}

/**
 * 线性同余伪随机数生成器：相同种子得到相同序列，让洗牌和模拟可复现。
 * @returns {() => number} 返回 [0,1) 的随机数函数
 */
export function seeded(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 构造测试用户 */
export const user = (id) => ({ id, nickname: `玩家${id}`, avatar: id % 8 });
