/**
 * @file 内存数据层：MySqlDB 的同步读写部分（测试用的内存库 test/helpers.js 的 MemDB 也继承它）
 *
 * users / deposits / withdrawals / meta 整体放在内存里，读全部走内存（同步）。
 * 这里实现所有同步读写方法，以及按非主键字段查找用的内存索引，子类只负责持久化：
 *   - changed(kind, key)：某一行改了（kind = users / deposits / withdrawals / meta），子类安排写库
 *   - 战绩（addHistory / getHistory / purgeHistory）由子类实现：MySqlDB 存在 game_history 表里
 *   - 趣豆流水（addCoinLog）、USDT 流水（addUsdtLog）、系统消息（addSysMessage / getSysMessages）、
 *     私信（addChatMessage / getChatMessages）也由子类实现：MySqlDB 存在 coin_log / usdt_log / sys_messages / chat_messages 表里
 *   - 客服工单：没结束的工单放在内存里（openTicket / putTicket，改动都发生在没结束的工单上，所以是同步的）；
 *     子类负责写库（ticketChanged）、工单消息（addTicketMessage / getTicketMessages）和查询（getTicket / ticketsOf）
 *
 * 内存索引（十万级用户时避免每次都扫全部用户）：
 *   用户名（不区分大小写）、推荐码、邮箱、上级（referrer → 直属伙伴）、机器人；充值 / 提现按 uid。
 *   索引只在 createUser / updateUser / putDeposit / putWithdrawal 里维护，所以这些字段**必须通过这几个方法改**，
 *   不能直接改用户对象（其他字段直接改对象再 updateUser 也没问题）。
 */

/** 每个用户在“战绩”页能看到的最近局数 */
export const HISTORY_MAX = 100;

/** 建了索引的用户字段：patch 里有这些字段时要重建这个用户的索引 */
const INDEXED = ['username', 'refCode', 'email', 'referrer', 'bot'];

/** Map<key, Set<id>> 的增删 */
function addTo(map, key, id) {
  if (key == null || key === '') return;
  let s = map.get(key);
  if (!s) map.set(key, (s = new Set()));
  s.add(id);
}
function removeFrom(map, key, id) {
  const s = map.get(key);
  if (!s) return;
  s.delete(id);
  if (!s.size) map.delete(key);
}

export class MemStore {
  constructor() {
    this.data = { nextId: 1, users: {}, deposits: {}, withdrawals: {}, meta: {}, tickets: {} };
    this.resetIndexes();
  }

  /** 某一行改了：子类覆盖（标记脏行、安排写入） */
  changed(_kind, _key) {}

  // ---------- 客服工单（内存里只放没结束的） ----------

  /** 没结束的工单；已结束或不存在返回 null */
  openTicket(id) {
    return this.data.tickets[id] || null;
  }

  /** 所有没结束的工单 */
  openTickets() {
    return Object.values(this.data.tickets);
  }

  /** 新建 / 修改工单：结束了就移出内存；子类在 ticketChanged 里写库 */
  putTicket(t) {
    if (t.status === 'closed') delete this.data.tickets[t.id];
    else this.data.tickets[t.id] = t;
    this.ticketChanged(t);
    return t;
  }

  /** 工单改了：子类覆盖（写库） */
  ticketChanged(_t) {}

  // ---------- 索引 ----------

  resetIndexes() {
    this.idx = {
      username: new Map(), // 小写用户名 → id
      refCode: new Map(), // 推荐码 → id
      email: new Map(), // 邮箱（小写） → Set<id>（没验证的邮箱可能有多个账号填了同一个）
      referrer: new Map(), // 上级 id → Set<直属伙伴 id>
      bots: new Set(),
      depositsByUid: new Map(), // uid → Set<depositId>
      withdrawalsByUid: new Map(), // uid → Set<requestId>
    };
  }

  /** 加载完数据后调用：从头建全部索引，并修正 nextId */
  rebuildIndexes() {
    this.resetIndexes();
    let maxId = 0;
    for (const u of Object.values(this.data.users)) {
      this.indexUser(u);
      if (u.id > maxId) maxId = u.id;
    }
    for (const d of Object.values(this.data.deposits)) addTo(this.idx.depositsByUid, d.uid, d.depositId);
    for (const w of Object.values(this.data.withdrawals)) addTo(this.idx.withdrawalsByUid, w.uid, w.requestId);
    this.data.nextId = Math.max(Number(this.data.nextId) || 1, maxId + 1);
  }

  indexUser(u) {
    if (u.username) this.idx.username.set(String(u.username).toLowerCase(), u.id);
    if (u.refCode) this.idx.refCode.set(u.refCode, u.id);
    if (u.email) addTo(this.idx.email, String(u.email).toLowerCase(), u.id);
    if (u.referrer != null) addTo(this.idx.referrer, u.referrer, u.id);
    if (u.bot) this.idx.bots.add(u.id);
  }

  unindexUser(u) {
    if (u.username && this.idx.username.get(String(u.username).toLowerCase()) === u.id) this.idx.username.delete(String(u.username).toLowerCase());
    if (u.refCode && this.idx.refCode.get(u.refCode) === u.id) this.idx.refCode.delete(u.refCode);
    if (u.email) removeFrom(this.idx.email, String(u.email).toLowerCase(), u.id);
    if (u.referrer != null) removeFrom(this.idx.referrer, u.referrer, u.id);
    this.idx.bots.delete(u.id);
  }

  // ---------- 用户 ----------

  /**
   * 创建用户，自动分配自增 id。
   * @param {object} fields 用户字段（不含 id）
   */
  createUser(fields) {
    const id = this.data.nextId++;
    const u = { id, ...fields };
    this.data.users[id] = u;
    this.indexUser(u);
    this.changed('users', id);
    return u;
  }

  /** 按 id 查用户，不存在返回 null */
  getUser(id) {
    return this.data.users[id] || null;
  }

  /** 按用户名查用户（不区分大小写），不存在返回 null */
  findByUsername(username) {
    const id = this.idx.username.get(String(username ?? '').toLowerCase());
    return id != null ? this.data.users[id] || null : null;
  }

  /** 按推荐码查用户，不存在返回 null */
  findByRefCode(code) {
    const id = this.idx.refCode.get(code);
    return id != null ? this.data.users[id] || null : null;
  }

  /** 填了这个邮箱的用户（不区分大小写；可能有没验证的） */
  usersByEmail(email) {
    const s = this.idx.email.get(String(email ?? '').toLowerCase());
    return s ? [...s].map((id) => this.data.users[id]).filter(Boolean) : [];
  }

  /** 直属伙伴（下级） */
  downlinesOf(uid) {
    const s = this.idx.referrer.get(uid);
    return s ? [...s].map((id) => this.data.users[id]).filter(Boolean) : [];
  }

  /** 全部机器人账号 */
  bots() {
    return [...this.idx.bots].map((id) => this.data.users[id]).filter(Boolean);
  }

  /**
   * 更新用户的部分字段。
   * @returns {object|null} 更新后的用户；用户不存在返回 null
   */
  updateUser(id, patch) {
    const u = this.data.users[id];
    if (!u) return null;
    const reindex = INDEXED.some((k) => k in patch);
    if (reindex) this.unindexUser(u);
    Object.assign(u, patch);
    if (reindex) this.indexUser(u);
    this.changed('users', u.id);
    return u;
  }

  /** 所有用户（每次都会新建一个数组，十万级用户时别在高频路径上调用） */
  allUsers() {
    return Object.values(this.data.users);
  }

  /** 用户数 */
  userCount() {
    return Object.keys(this.data.users).length;
  }

  // ---------- 充值 / 提现 / 杂项 ----------

  getDeposit(depositId) {
    return this.data.deposits[depositId] || null;
  }

  /** 保存一条充值记录（以 depositId 为键） */
  putDeposit(rec) {
    const old = this.data.deposits[rec.depositId];
    if (old && old.uid !== rec.uid) removeFrom(this.idx.depositsByUid, old.uid, rec.depositId);
    this.data.deposits[rec.depositId] = rec;
    addTo(this.idx.depositsByUid, rec.uid, rec.depositId);
    this.changed('deposits', rec.depositId);
    return rec;
  }

  allDeposits() {
    return Object.values(this.data.deposits);
  }

  /** 某个用户的充值记录（不排序） */
  depositsOf(uid) {
    const s = this.idx.depositsByUid.get(uid);
    return s ? [...s].map((k) => this.data.deposits[k]).filter(Boolean) : [];
  }

  getWithdrawal(requestId) {
    return this.data.withdrawals[requestId] || null;
  }

  /** 保存一条提现记录（以 requestId 为键） */
  putWithdrawal(rec) {
    this.data.withdrawals[rec.requestId] = rec;
    addTo(this.idx.withdrawalsByUid, rec.uid, rec.requestId);
    this.changed('withdrawals', rec.requestId);
    return rec;
  }

  allWithdrawals() {
    return Object.values(this.data.withdrawals);
  }

  /** 某个用户的提现记录（不排序） */
  withdrawalsOf(uid) {
    const s = this.idx.withdrawalsByUid.get(uid);
    return s ? [...s].map((k) => this.data.withdrawals[k]).filter(Boolean) : [];
  }

  getMeta(key) {
    return this.data.meta[key];
  }

  setMeta(key, value) {
    this.data.meta[key] = value;
    this.changed('meta', key);
  }
}
