/**
 * @file MySQL 数据库（唯一的存储后端）
 *
 * 做法：启动时把 users / deposits / withdrawals / meta 四张表整体读进内存；之后所有读都走内存（同步，
 * 读写方法和内存索引在 MemStore 里），改动先改内存、记下"哪些行脏了"，300ms 内合并成一次事务批量写回 MySQL
 * （INSERT … ON DUPLICATE KEY UPDATE）。这样牌桌、钱包等同步代码不用改成 async。
 *
 * 战绩（game_history 表）不读进内存：每局结束先进队列，和余额改动在同一个事务里插入；
 * 查战绩时按用户查库（getHistory，异步），老的按 HISTORY_KEEP_DAYS 定期清理（purgeHistory）。
 *
 * 可靠性：
 *   - 写失败不会丢：脏行重新标记，2 秒后重试，期间的新改动会合并进去
 *   - flush() 返回 Promise，等它完成就表示已经写进 MySQL（充值入账、退出前会等）
 *   - 进程崩溃最多丢最近 300ms 的改动（和原来的 JSON 文件一样）
 *   - 只能有一个服务进程连同一个库
 *
 * 表结构见 poker-server/migrations/（npm run migrate 执行；服务启动时也会自动执行还没执行的迁移）。
 */
import fs from 'node:fs';
import mysql from 'mysql2/promise';
import { migrate, connOptions } from './migrate.js';
import { logger } from './logger.js';
import { MemStore, HISTORY_MAX } from './mem-store.js';
import { maintainPartitions } from './partitions.js';

/** 用户对象字段 ↔ users 表列（其余字段存进 extra） */
const USER_COLS = {
  id: 'id', username: 'username', nickname: 'nickname', salt: 'salt', hash: 'hash', avatar: 'avatar',
  coins: 'coins', role: 'role', banned: 'banned', bot: 'bot', stats: 'stats',
  depositAddresses: 'deposit_addresses', createdAt: 'created_at',
  // 019：每局都会变 / 后台常查的字段
  usdt: 'usdt', bonus: 'bonus', vip: 'vip', vipFlow: 'vip_flow', vipPaid: 'vip_paid', totalNet: 'total_net',
  dayNet: 'day_net', tasks: 'tasks', held: 'held', chats: 'chats', email: 'email', lastIp: 'last_ip', referrer: 'referrer',
};
/** 数字列（BIGINT 等读出来转成 number） */
const NUM_COLS = new Set(['id', 'coins', 'avatar', 'usdt', 'bonus', 'vip', 'vip_flow', 'vip_paid', 'total_net', 'referrer']);
/** 充值记录字段 ↔ deposits 表列 */
const DEPOSIT_COLS = {
  depositId: 'deposit_id', uid: 'uid', userId: 'user_id', chain: 'chain', token: 'token', amount: 'amount',
  amountRaw: 'amount_raw', txHash: 'tx_hash', logIndex: 'log_index', from: 'from_addr', to: 'to_addr',
  blockTime: 'block_time', beans: 'beans', status: 'status', receivedAt: 'received_at', creditedAt: 'credited_at',
  handledBy: 'handled_by', handleNote: 'handle_note',
};
/** 提现记录字段 ↔ withdrawals 表列 */
const WITHDRAWAL_COLS = {
  requestId: 'request_id', uid: 'uid', chain: 'chain', token: 'token', to: 'to_addr', units: 'units', fee: 'fee', net: 'net',
  amount: 'amount', status: 'status', withdrawalId: 'withdrawal_id', txHash: 'tx_hash', reason: 'reason',
  refunded: 'refunded', createdAt: 'created_at', updatedAt: 'updated_at',
  auditReason: 'audit_reason', auditBy: 'audit_by', auditAt: 'audit_at',
};
const JSON_COLS = new Set(['stats', 'deposit_addresses', 'extra', 'day_net', 'tasks', 'held', 'chats']);
const BOOL_COLS = new Set(['banned', 'bot', 'refunded']);
const TIME_COLS = new Set(['created_at', 'received_at', 'credited_at', 'updated_at', 'audit_at']);

/** JSON 列读出来可能是对象（MySQL）也可能是字符串（MariaDB） */
const parseJson = (v) => (typeof v === 'string' ? JSON.parse(v) : v);
/** 毫秒时间戳 → Date（写入 DATETIME） */
const toDate = (ms) => (ms == null || !Number.isFinite(Number(ms)) ? null : new Date(Number(ms)));

/** 内存里的用户对象 → 表的一行（列名 → 值） */
export function userToRow(u) {
  const row = {};
  const extra = {};
  for (const [k, v] of Object.entries(u)) {
    const col = USER_COLS[k];
    if (!col) { if (v !== undefined) extra[k] = v; continue; }
    row[col] = v;
  }
  return finishRow(row, Object.keys(extra).length ? extra : null, Object.values(USER_COLS));
}

/**
 * 只写变了的列：用户对象 → { id, 列: 值 }，fields 是改过的字段名；不是独立列的字段归到 extra（整列重写）。
 * @param {object} u
 * @param {Set<string>} fields
 */
export function userToPartialRow(u, fields) {
  const cols = new Set();
  for (const k of fields) cols.add(USER_COLS[k] || 'extra');
  cols.delete('id');
  const full = userToRow(u);
  const out = { id: full.id };
  for (const c of cols) out[c] = full[c];
  return out;
}

/** 表的一行 → 内存里的用户对象（没有值的可选字段不出现，布尔字段只在为真时出现） */
export function rowToUser(row) {
  const u = { ...(parseJson(row.extra) || {}) };
  for (const [k, col] of Object.entries(USER_COLS)) {
    let v = row[col];
    if (v == null) continue;
    if (JSON_COLS.has(col)) v = parseJson(v);
    else if (BOOL_COLS.has(col)) { if (!v) continue; v = true; } // 只在为真时出现，和原来一致
    else if (TIME_COLS.has(col)) v = new Date(v).getTime();
    else if (NUM_COLS.has(col)) v = Number(v);
    u[k] = v;
  }
  return u;
}

/** 充值记录 → 表的一行 */
export function depositToRow(d) {
  const row = {};
  for (const [k, col] of Object.entries(DEPOSIT_COLS)) row[col] = d[k];
  return finishRow(row, undefined, Object.values(DEPOSIT_COLS));
}

/** 表的一行 → 充值记录 */
export function rowToDeposit(row) {
  const d = {};
  for (const [k, col] of Object.entries(DEPOSIT_COLS)) {
    let v = row[col];
    if (v == null) { if (col === 'uid') d[k] = null; continue; }
    if (TIME_COLS.has(col)) v = new Date(v).getTime();
    else if (col === 'deposit_id' || col === 'uid' || col === 'beans' || col === 'log_index') v = Number(v);
    d[k] = v;
  }
  return d;
}

/** 提现记录 → 表的一行 */
export function withdrawalToRow(w) {
  const row = {};
  for (const [k, col] of Object.entries(WITHDRAWAL_COLS)) row[col] = w[k];
  return finishRow(row, undefined, Object.values(WITHDRAWAL_COLS));
}

/** 表的一行 → 提现记录 */
export function rowToWithdrawal(row) {
  const w = {};
  for (const [k, col] of Object.entries(WITHDRAWAL_COLS)) {
    let v = row[col];
    if (v == null) { w[k] = null; continue; }
    if (TIME_COLS.has(col)) v = new Date(v).getTime();
    else if (BOOL_COLS.has(col)) v = !!v;
    else if (['uid', 'units', 'fee', 'net', 'withdrawal_id'].includes(col)) v = Number(v);
    w[k] = v;
  }
  return w;
}

/** 统一转换列值：JSON 序列化、布尔转 0/1、时间转 Date、缺省补 null */
function finishRow(row, extra, cols) {
  const out = {};
  for (const col of cols) {
    let v = row[col];
    if (v === undefined) v = null;
    if (JSON_COLS.has(col) && v != null) v = JSON.stringify(v);
    else if (BOOL_COLS.has(col)) v = v ? 1 : 0;
    else if (TIME_COLS.has(col)) v = toDate(v);
    out[col] = v;
  }
  if (extra !== undefined) out.extra = extra == null ? null : JSON.stringify(extra);
  return out;
}

/** 本机地址：连接不出本机，不存在被中间人截获的问题 */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

/**
 * 从环境变量读取 MySQL 配置；没设置 MYSQL_HOST 时返回 null（使用 JSON 文件）。
 *
 * 关于登录方式：MySQL 8 默认用 caching_sha2_password，不加密的连接第一次登录要向服务器要 RSA 公钥。
 *   - 连本机（127.0.0.1 / localhost）：允许要公钥（allowPublicKeyRetrieval），连接不出本机，没有风险
 *   - 连其他机器：请用 TLS。MYSQL_SSL=1 用系统信任的证书校验；MYSQL_SSL_CA=证书文件路径 用指定的 CA（云数据库一般提供）
 */
export function mysqlConfigFromEnv(env = process.env) {
  if (!env.MYSQL_HOST) return null;
  const cfg = {
    host: env.MYSQL_HOST,
    port: Number(env.MYSQL_PORT || 3306),
    user: env.MYSQL_USER || 'root',
    password: env.MYSQL_PASSWORD || '',
    database: env.MYSQL_DATABASE || 'quwan',
  };
  if (env.MYSQL_SSL_CA) cfg.ssl = { ca: fs.readFileSync(env.MYSQL_SSL_CA, 'utf8') };
  else if (/^(1|true|on)$/i.test(env.MYSQL_SSL || '')) cfg.ssl = {};
  if (!cfg.ssl && LOOPBACK.has(cfg.host)) cfg.allowPublicKeyRetrieval = true;
  return cfg;
}

export class MySqlDB extends MemStore {
  /**
   * 连接 MySQL、执行还没执行的迁移（没有库会自动建库）、把数据读进内存。
   * @param {{host,port,user,password,database}} cfg
   * @param {{log?: (msg:string)=>void, poolSize?: number}} [opt]
   * @returns {Promise<MySqlDB>}
   */
  static async open(cfg, { log = () => {}, poolSize = 6 } = {}) {
    await migrate(cfg, { log });
    const pool = mysql.createPool({
      ...connOptions(cfg), database: cfg.database, connectionLimit: poolSize, supportBigNumbers: true, bigNumberStrings: false,
    });
    const db = new MySqlDB(pool, cfg.database);
    await db.load({ log });
    return db;
  }

  constructor(pool, name) {
    super();
    this.pool = pool;
    this.name = name;
    this.saveTimer = null;
    /** 待写回的行 */
    this.dirty = { users: new Set(), deposits: new Set(), withdrawals: new Set(), meta: new Set() };
    /**
     * 用户改了哪些字段：id → Set<字段名>，写回时只写这些列（UPDATE）；没有记录的（新建用户等）整行写（INSERT … ON DUPLICATE）。
     * updateUser 时记下 patch 的键。
     */
    this.userFields = new Map();
    /** updateUser 正在写的字段（changed 里用来区分是部分更新还是整行） */
    this.patching = null;
    /** 待插入 game_history 的战绩 [{uid, entry}]，按发生顺序 */
    this.pendingHistory = [];
    /** 待插入 coin_log 的趣豆流水 [{uid, entry}] */
    this.pendingCoinLog = [];
    /** 待插入 usdt_log 的 USDT 流水 [{uid, entry}] */
    this.pendingUsdtLog = [];
    /** 其他只插入的表（系统消息、私信）：表名 → 待插入的行（已经是表的列） */
    this.pendingRows = new Map();
    /** 累加表（登录 IP、同桌输赢）：表名 → 主键 → 待累加的行；同一主键的多次累加先在内存里合并 */
    this.pendingAdds = new Map();
    /** 待写的工单（整行 upsert）：id → 工单快照；同一工单多次修改只写最后一次 */
    this.pendingTickets = new Map();
    /** 写入串行执行：上一批写完才写下一批 */
    this.writing = Promise.resolve();
  }

  updateUser(id, patch) {
    this.patching = patch;
    try {
      return super.updateUser(id, patch);
    } finally {
      this.patching = null;
    }
  }

  changed(kind, key) {
    if (kind === 'users') {
      const cur = this.userFields.get(key);
      const wasDirty = this.dirty.users.has(key);
      if (this.patching && (cur || !wasDirty)) {
        const set = cur || new Set();
        for (const k of Object.keys(this.patching)) set.add(k);
        this.userFields.set(key, set);
      } else this.userFields.delete(key); // 整行写
    }
    this.dirty[kind].add(key);
    this.save();
  }

  /** 把 users / deposits / withdrawals / meta 读进内存（战绩不读，用到时按用户查） */
  async load({ log = () => {} } = {}) {
    const [users] = await this.pool.query('SELECT * FROM users');
    const [deposits] = await this.pool.query('SELECT * FROM deposits');
    const [withdrawals] = await this.pool.query('SELECT * FROM withdrawals');
    const [meta] = await this.pool.query('SELECT k, v FROM meta');
    const [tickets] = await this.pool.query("SELECT * FROM tickets WHERE status <> 'closed'");
    for (const r of tickets) { const t = rowToTicket(r); this.data.tickets[t.id] = t; }
    for (const r of withdrawals) { const w = rowToWithdrawal(r); this.data.withdrawals[w.requestId] = w; }
    let moved = 0;
    for (const r of users) {
      const u = rowToUser(r);
      // 老数据：战绩存在 extra.history 里，挪进 game_history 表（和清掉 extra.history 在同一个事务里写）
      if (Array.isArray(u.history)) {
        for (const h of u.history.slice().reverse()) this.pendingHistory.push({ uid: u.id, entry: h });
        delete u.history;
        this.dirty.users.add(u.id);
        moved++;
      }
      delete u.lastRelief; // 救济金已下线
      this.data.users[u.id] = u;
    }
    for (const r of deposits) { const d = rowToDeposit(r); this.data.deposits[d.depositId] = d; }
    for (const r of meta) this.data.meta[r.k] = parseJson(r.v);
    this.rebuildIndexes();
    if (moved) {
      await this.flush();
      log(`已把 ${moved} 个用户的战绩挪进 game_history 表`);
    }
  }

  /** 安排一次写回（300ms 内的多次修改只写一次） */
  save() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush().catch((e) => {
        logger('mysql').error('写入失败，2 秒后重试', e);
        setTimeout(() => this.save(), 2000);
      });
    }, 300);
  }

  /**
   * 立即把所有改动写进 MySQL。
   * @returns {Promise<void>} 写完后 resolve；失败 reject（脏行会保留，下次再写）
   */
  flush() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const run = this.writing.catch(() => {}).then(() => this.writeDirty());
    this.writing = run;
    return run;
  }

  /** 把当前所有脏行、新战绩在一个事务里写掉 */
  async writeDirty() {
    const take = (set) => { const ids = [...set]; set.clear(); return ids; };
    const userIds = take(this.dirty.users);
    const userFields = new Map(userIds.map((id) => [id, this.userFields.get(id)]).filter(([, f]) => f));
    for (const id of userIds) this.userFields.delete(id);
    const depositIds = take(this.dirty.deposits);
    const withdrawalIds = take(this.dirty.withdrawals);
    const metaKeys = take(this.dirty.meta);
    const history = this.pendingHistory;
    this.pendingHistory = [];
    const coinLog = this.pendingCoinLog;
    this.pendingCoinLog = [];
    const usdtLog = this.pendingUsdtLog;
    this.pendingUsdtLog = [];
    const rows = this.pendingRows;
    this.pendingRows = new Map();
    const adds = this.pendingAdds;
    this.pendingAdds = new Map();
    const tickets = this.pendingTickets;
    this.pendingTickets = new Map();
    if (!userIds.length && !depositIds.length && !withdrawalIds.length && !metaKeys.length && !history.length && !coinLog.length && !usdtLog.length && !rows.size && !adds.size && !tickets.size) return;
    let conn = null;
    try {
      conn = await this.pool.getConnection(); // 连不上也要走下面的 catch，把脏行标记回去
      await conn.beginTransaction();
      const full = [];
      const partial = [];
      for (const id of userIds) {
        const u = this.data.users[id];
        if (!u) continue;
        const f = userFields.get(id);
        if (f) partial.push(userToPartialRow(u, f));
        else full.push(userToRow(u));
      }
      await upsert(conn, 'users', full);
      await updateRows(conn, 'users', 'id', partial);
      await upsert(conn, 'deposits', depositIds.map((id) => this.data.deposits[id]).filter(Boolean).map(depositToRow));
      await upsert(conn, 'withdrawals', withdrawalIds.map((id) => this.data.withdrawals[id]).filter(Boolean).map(withdrawalToRow));
      const metaRows = metaKeys.map((k) => ({ k, v: JSON.stringify(this.data.meta[k] ?? null) }));
      await upsert(conn, 'meta', metaRows);
      await insertRows(conn, 'game_history', history.map(({ uid, entry }) => historyToRow(uid, entry)));
      await insertRows(conn, 'coin_log', coinLog.map(({ uid, entry }) => coinLogToRow(uid, entry)));
      await insertRows(conn, 'usdt_log', usdtLog.map(({ uid, entry }) => coinLogToRow(uid, entry)));
      for (const [table, list] of rows) await insertRows(conn, table, list);
      for (const [table, map] of adds) await addRows(conn, table, [...map.values()], ADD_TABLES[table]);
      await upsert(conn, 'tickets', [...tickets.values()].map(ticketToRow));
      await conn.commit();
    } catch (e) {
      await conn?.rollback().catch(() => {});
      // 没写成功：重新标记为脏，下次一起写（战绩放回队列最前面，保持先后顺序）
      for (const id of userIds) {
        // 没写成功：字段集合合并回去（期间又整行改过的保持整行）
        const f = userFields.get(id);
        const cur = this.userFields.get(id);
        if (!f || (this.dirty.users.has(id) && !cur)) this.userFields.delete(id);
        else this.userFields.set(id, cur ? new Set([...cur, ...f]) : f);
        this.dirty.users.add(id);
      }
      depositIds.forEach((id) => this.dirty.deposits.add(id));
      withdrawalIds.forEach((id) => this.dirty.withdrawals.add(id));
      metaKeys.forEach((k) => this.dirty.meta.add(k));
      this.pendingHistory = history.concat(this.pendingHistory);
      this.pendingCoinLog = coinLog.concat(this.pendingCoinLog);
      this.pendingUsdtLog = usdtLog.concat(this.pendingUsdtLog);
      for (const [table, list] of rows) this.pendingRows.set(table, list.concat(this.pendingRows.get(table) || []));
      for (const [table, map] of adds) for (const row of map.values()) this.queueAdd(table, row, false);
      for (const [id, t] of tickets) if (!this.pendingTickets.has(id)) this.pendingTickets.set(id, t); // 期间又改过的以新的为准
      throw e;
    } finally {
      conn?.release();
    }
  }

  /** 写完剩余改动并断开连接（进程退出前调用） */
  async close() {
    await this.flush();
    await this.pool.end();
  }

  // ---------- 趣豆 / USDT 流水（玩家“财富”页，分页查库） ----------

  /** 查流水之前：这个用户还有没写进库的流水 / 充值提现改动就先写掉，保证查到的是最新的 */
  async settleFor(uid) {
    const mine = (q) => q.some((x) => x.uid === uid);
    if (mine(this.pendingHistory) || mine(this.pendingCoinLog) || mine(this.pendingUsdtLog) || this.dirty.deposits.size || this.dirty.withdrawals.size) {
      await this.flush().catch(() => {});
    } else await this.writing?.catch(() => {});
  }

  /**
   * 趣豆流水：对局输赢（game_history，不含人机、不含输赢为 0 的）+ coin_log，新的在前分页。
   * @param {number} uid
   * @param {{kinds?:string[]|null, page?:number, size?:number}} opt kinds：只要这些类型（'game' 是对局），null 全部
   * @returns {Promise<{total:number, list:Array<{kind, game, table, won, delta, balance, note, at}>}>}
   */
  async coinLogPage(uid, { kinds = null, page = 1, size = 20 } = {}) {
    await this.settleFor(uid);
    const c = (expr, as) => `CONVERT(${expr} USING utf8mb4) COLLATE utf8mb4_unicode_ci AS ${as}`;
    const parts = [];
    if (!kinds || kinds.includes('game')) {
      parts.push([`SELECT ${c("'game'", 'kind')}, ${c('game', 'game')}, table_no, won, delta, rake, NULL AS balance, ${c('NULL', 'note')}, played_at AS at, id
        FROM game_history WHERE uid = ? AND practice = 0 AND delta <> 0`, uid]);
    }
    const other = kinds?.filter((k) => k !== 'game');
    if (!kinds || other.length) {
      parts.push([`SELECT ${c('kind', 'kind')}, ${c('NULL', 'game')}, NULL AS table_no, NULL AS won, delta, 0 AS rake, balance, ${c('note', 'note')}, created_at AS at, id
        FROM coin_log WHERE uid = ?${kinds ? ' AND kind IN (?)' : ''}`, uid, ...(kinds ? [other] : [])]);
    }
    const sql = parts.map((p) => p[0]).join(' UNION ALL ');
    const args = parts.flatMap((p) => p.slice(1));
    const [[{ n }]] = await this.pool.query(`SELECT COUNT(*) AS n FROM (${sql}) x`, args);
    const [rows] = await this.pool.query(`${sql} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`, [...args, size, (page - 1) * size]);
    return {
      total: Number(n),
      list: rows.map((r) => ({
        kind: r.kind, game: r.game || null, table: r.table_no == null ? null : Number(r.table_no), won: r.won == null ? null : !!r.won,
        delta: Number(r.delta), rake: Number(r.rake) || 0, balance: r.balance == null ? null : Number(r.balance), note: r.note, at: new Date(r.at).getTime(),
      })),
    };
  }

  /**
   * USDT 流水：充值（deposits）+ 提现（withdrawals）+ usdt_log（返佣、兑换），新的在前分页。
   * @param {number} uid
   * @param {{types?:string[]|null, page?:number, size?:number}} opt types：deposit / withdraw / usdt_log 的 kind，null 全部
   * @returns {Promise<{total:number, list:Array<object>}>} 原始字段，给玩家看之前由 LedgerService 整理
   */
  async usdtLogPage(uid, { types = null, page = 1, size = 20 } = {}) {
    await this.settleFor(uid);
    const c = (expr, as) => `CONVERT(${expr} USING utf8mb4) COLLATE utf8mb4_unicode_ci AS ${as}`;
    const want = (t) => !types || types.includes(t);
    const parts = [];
    if (want('deposit')) {
      parts.push([`SELECT ${c("'deposit'", 'type')}, ${c('CAST(deposit_id AS CHAR)', 'rid')}, received_at AS at, ${c('chain', 'chain')}, ${c('amount', 'amount')},
          beans AS units, 0 AS fee, NULL AS net, NULL AS balance, ${c('status', 'status')}, ${c('NULL', 'reason')}, ${c('NULL', 'note')},
          ${c('tx_hash', 'tx_hash')}, ${c('from_addr', 'addr')}, 0 AS refunded
        FROM deposits WHERE uid = ?`, uid]);
    }
    if (want('withdraw')) {
      parts.push([`SELECT ${c("'withdraw'", 'type')}, ${c('request_id', 'rid')}, created_at AS at, ${c('chain', 'chain')}, ${c('NULL', 'amount')},
          units, fee, net, NULL AS balance, ${c('status', 'status')}, ${c('reason', 'reason')}, ${c('NULL', 'note')},
          ${c('tx_hash', 'tx_hash')}, ${c('to_addr', 'addr')}, refunded
        FROM withdrawals WHERE uid = ?`, uid]);
    }
    const kinds = types?.filter((t) => t !== 'deposit' && t !== 'withdraw');
    if (!types || kinds.length) {
      parts.push([`SELECT ${c('kind', 'type')}, ${c('CAST(id AS CHAR)', 'rid')}, created_at AS at, ${c('NULL', 'chain')}, ${c('NULL', 'amount')},
          delta AS units, 0 AS fee, NULL AS net, balance, ${c('NULL', 'status')}, ${c('NULL', 'reason')}, ${c('note', 'note')},
          ${c('NULL', 'tx_hash')}, ${c('NULL', 'addr')}, 0 AS refunded
        FROM usdt_log WHERE uid = ?${types ? ' AND kind IN (?)' : ''}`, uid, ...(types ? [kinds] : [])]);
    }
    const sql = parts.map((p) => p[0]).join(' UNION ALL ');
    const args = parts.flatMap((p) => p.slice(1));
    const [[{ n }]] = await this.pool.query(`SELECT COUNT(*) AS n FROM (${sql}) x`, args);
    const [rows] = await this.pool.query(`${sql} ORDER BY at DESC, rid DESC LIMIT ? OFFSET ?`, [...args, size, (page - 1) * size]);
    return {
      total: Number(n),
      list: rows.map((r) => ({
        type: r.type, id: String(r.rid), at: new Date(r.at).getTime(), chain: r.chain, amount: r.amount,
        units: Number(r.units || 0), fee: Number(r.fee || 0), net: r.net == null ? null : Number(r.net),
        balance: r.balance == null ? null : Number(r.balance), status: r.status, reason: r.reason, note: r.note,
        txHash: r.tx_hash, addr: r.addr, refunded: !!Number(r.refunded),
      })),
    };
  }

  // ---------- 战绩（game_history 表） ----------

  /** 记一局战绩：先进队列，和用户余额等改动一起在下一次写回时插入 */
  addHistory(uid, entry) {
    this.pendingHistory.push({ uid, entry });
    this.save();
  }

  /** 记一条趣豆流水（对局以外的变动），和战绩一样随下一次写回插入 coin_log 表 */
  addCoinLog(uid, entry) {
    this.pendingCoinLog.push({ uid, entry });
    this.save();
  }

  /** 记一条 USDT 流水（充值、提现以外的变动），随下一次写回插入 usdt_log 表 */
  addUsdtLog(uid, entry) {
    this.pendingUsdtLog.push({ uid, entry });
    this.save();
  }

  /** 排队插入一行（随下一次写回，在同一个事务里） */
  queueRow(table, row) {
    if (!this.pendingRows.has(table)) this.pendingRows.set(table, []);
    this.pendingRows.get(table).push(row);
    this.save();
  }

  /**
   * 排队累加一行（ADD_TABLES 里的表）：主键相同的行在内存里先合并，写库时 INSERT … ON DUPLICATE KEY UPDATE 累加
   * @param {string} table
   * @param {object} row 表的列
   * @param {boolean} [save=true]
   */
  queueAdd(table, row, save = true) {
    const spec = ADD_TABLES[table];
    if (!this.pendingAdds.has(table)) this.pendingAdds.set(table, new Map());
    const map = this.pendingAdds.get(table);
    const key = spec.key.map((c) => (row[c] instanceof Date ? row[c].getTime() : row[c])).join('|');
    const old = map.get(key);
    if (!old) map.set(key, { ...row });
    else {
      for (const c of spec.add) old[c] += row[c];
      for (const c of Object.keys(row)) {
        if (spec.key.includes(c) || spec.add.includes(c) || spec.keep.includes(c)) continue;
        if (!(old[c] instanceof Date && row[c] instanceof Date && old[c] > row[c])) old[c] = row[c]; // 时间取较新的
      }
    }
    if (save) this.save();
  }

  /**
   * 一个真人一局的结算累加进 rounds（027）：同一局的每个真人各调一次，players / rake / vol 累加。
   * @param {{id:number, game:string, table?:number, tier?:string, startedAt:number, endedAt:number, rake?:number, vol?:number}} r
   */
  addRound(r) {
    this.queueAdd('rounds', {
      id: r.id, started_at: toDate(r.startedAt), game: String(r.game).slice(0, 16), table_no: r.table ?? null, tier: r.tier || 'normal',
      players: 1, rake: Math.trunc(r.rake || 0), vol: Math.trunc(r.vol || 0), ended_at: toDate(r.endedAt),
    });
  }

  /**
   * 一局战绩累加进每人每天每游戏汇总（025）。
   * @param {{uid:number, game:string, tier?:string, practice?:boolean, won?:boolean, delta?:number, rake?:number, turnover?:number, at:number}} d
   */
  addDaily(d) {
    this.queueAdd('user_game_daily', {
      day: localDay(d.at), uid: d.uid, game: String(d.game).slice(0, 16), tier: d.tier || 'normal', practice: d.practice ? 1 : 0,
      rounds: 1, wins: d.won ? 1 : 0, delta: Math.trunc(d.delta || 0), rake: Math.trunc(d.rake || 0),
      turnover: Math.trunc(d.turnover || 0), last_at: toDate(d.at),
    });
  }

  /**
   * 定期维护（index.js 启动 1 分钟后一次，之后每 6 小时）：分区表建好后面几个月的分区、删掉过期的整个分区；
   * game_history 还没分区（迁移没跑）时退回按批 DELETE。
   * @param {{historyDays:number, chatDays:number, sysDays:number}} keep 保留天数，≤ 0 不删
   */
  async maintain(keep) {
    const out = await maintainPartitions(this.pool, keep);
    if (!out.game_history?.partitioned && keep.historyDays > 0) {
      out.purged = await this.purgeHistory(Date.now() - keep.historyDays * 86400e3);
    }
    return out;
  }

  /** 记一次玩家 IP（注册、登录、连接） */
  addIp(uid, ip, at = Date.now()) {
    this.queueAdd('user_ips', { uid, ip: String(ip).slice(0, 45), first_at: toDate(at), last_at: toDate(at), times: 1 });
  }

  /**
   * 累加一对真人玩家的同桌输赢
   * @param {{day:string, a:number, b:number, rounds:number, flow:number, vol:number, at:number}} p a < b；flow 正数 = a 输给 b
   */
  addPairFlow({ day, a, b, rounds, flow, vol, at }) {
    this.queueAdd('pair_flow', { day, uid_a: a, uid_b: b, rounds, flow: Math.trunc(flow), vol: Math.trunc(vol), last_at: toDate(at) });
  }

  /** 查询前先把还没写进库的这张表的行写掉（刚发的消息马上能查到） */
  async settle(table) {
    if (this.pendingRows.get(table)?.length) await this.flush().catch(() => {});
    else await this.writing.catch(() => {});
  }

  // ---------- 系统消息（sys_messages 表） ----------

  /** @param {{id:number, uid:number, kind:string, title:string, body:string, at:number}} m */
  addSysMessage(m) {
    this.queueRow('sys_messages', {
      id: m.id, uid: m.uid, kind: String(m.kind).slice(0, 16), title: String(m.title).slice(0, 100), body: m.body ?? null, created_at: toDate(m.at),
    });
  }

  /** 某人的系统消息，新的在前；before：只要 id 比它小的（翻页） */
  async getSysMessages(uid, { before = null, limit = 20 } = {}) {
    await this.settle('sys_messages');
    const n = Math.max(1, Math.min(Number(limit) || 20, 100));
    const [rows] = before
      ? await this.pool.query('SELECT * FROM sys_messages WHERE uid = ? AND id < ? ORDER BY id DESC LIMIT ?', [uid, before, n])
      : await this.pool.query('SELECT * FROM sys_messages WHERE uid = ? ORDER BY id DESC LIMIT ?', [uid, n]);
    return rows.map((r) => ({ id: Number(r.id), kind: r.kind, title: r.title, body: r.body, at: new Date(r.created_at).getTime() }));
  }

  // ---------- 客服工单（tickets / ticket_messages 表） ----------

  /** 工单改了：记下快照，随下一次写回整行写入 */
  ticketChanged(t) {
    this.pendingTickets.set(t.id, { ...t });
    this.save();
  }

  /** @param {{id:number, ticket:number, uid:number, sender:string, admin?:string, text:string, at:number}} m */
  addTicketMessage(m) {
    this.queueRow('ticket_messages', {
      id: m.id, ticket_id: m.ticket, uid: m.uid, sender: m.sender, admin: m.admin ?? null, text: String(m.text).slice(0, 2000), created_at: toDate(m.at),
    });
  }

  /** 查询前先把还没写进库的工单、工单消息写掉 */
  async settleTickets() {
    if (this.pendingTickets.size || this.pendingRows.get('ticket_messages')?.length) await this.flush().catch(() => {});
    else await this.writing.catch(() => {});
  }

  /** 一个工单（没结束的直接从内存取） */
  async getTicket(id) {
    const open = this.openTicket(Number(id));
    if (open) return { ...open };
    await this.settleTickets();
    const [rows] = await this.pool.query('SELECT * FROM tickets WHERE id = ?', [Number(id) || 0]);
    return rows.length ? rowToTicket(rows[0]) : null;
  }

  /** 某个玩家的工单，新的在前 */
  async ticketsOf(uid, { limit = 20 } = {}) {
    await this.settleTickets();
    const n = Math.max(1, Math.min(Number(limit) || 20, 100));
    const [rows] = await this.pool.query('SELECT * FROM tickets WHERE uid = ? ORDER BY id DESC LIMIT ?', [uid, n]);
    return rows.map(rowToTicket);
  }

  /** 工单的全部消息，按时间先后 */
  async getTicketMessages(ticketId) {
    await this.settleTickets();
    const [rows] = await this.pool.query('SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY id', [Number(ticketId) || 0]);
    return rows.map((r) => ({ id: Number(r.id), ticket: Number(r.ticket_id), uid: Number(r.uid), sender: r.sender, admin: r.admin || null, text: r.text, at: new Date(r.created_at).getTime() }));
  }

  // ---------- 私信（chat_messages 表） ----------

  /** @param {{id:number, from:number, to:number, text:string, at:number}} m */
  addChatMessage(m) {
    this.queueRow('chat_messages', { id: m.id, pair: pairKey(m.from, m.to), from_uid: m.from, to_uid: m.to, text: m.text, created_at: toDate(m.at) });
  }

  /** 两个人之间的私信，新的在前 */
  async getChatMessages(a, b, { before = null, limit = 30 } = {}) {
    await this.settle('chat_messages');
    const n = Math.max(1, Math.min(Number(limit) || 30, 100));
    const p = pairKey(a, b);
    const [rows] = before
      ? await this.pool.query('SELECT * FROM chat_messages WHERE pair = ? AND id < ? ORDER BY id DESC LIMIT ?', [p, before, n])
      : await this.pool.query('SELECT * FROM chat_messages WHERE pair = ? ORDER BY id DESC LIMIT ?', [p, n]);
    return rows.map((r) => ({ id: Number(r.id), from: Number(r.from_uid), to: Number(r.to_uid), text: r.text, at: new Date(r.created_at).getTime() }));
  }

  /**
   * 已经记过的流水的键 `${uid}:${kind}:${毫秒}`（启动时补老记录用，避免重复）
   * @param {'coin_log'|'usdt_log'} table
   * @param {string[]} kinds
   */
  async logKeys(table, kinds) {
    const [rows] = await this.pool.query(`SELECT uid, kind, created_at FROM \`${table}\` WHERE kind IN (?)`, [kinds]);
    const keys = new Set(rows.map((r) => `${r.uid}:${r.kind}:${new Date(r.created_at).getTime()}`));
    const pending = table === 'coin_log' ? this.pendingCoinLog : this.pendingUsdtLog;
    for (const { uid, entry } of pending) keys.add(`${uid}:${entry.kind}:${entry.at}`);
    return keys;
  }

  /**
   * 最近的战绩，新的在前。这个用户还有没写进库的战绩时先写一次，保证刚打完的那局能查到。
   * @param {number} uid
   * @param {{game?:string, limit?:number}} [opt]
   * @returns {Promise<object[]>}
   */
  async getHistory(uid, { game, limit = HISTORY_MAX } = {}) {
    if (this.pendingHistory.some((h) => h.uid === uid)) await this.flush().catch(() => {});
    else await this.writing.catch(() => {}); // 正在写的那一批也可能有这个用户的
    const n = Math.max(1, Math.min(Number(limit) || HISTORY_MAX, 1000));
    const [rows] = game
      ? await this.pool.query('SELECT * FROM game_history WHERE uid = ? AND game = ? ORDER BY id DESC LIMIT ?', [uid, game, n])
      : await this.pool.query('SELECT * FROM game_history WHERE uid = ? ORDER BY id DESC LIMIT ?', [uid, n]);
    // 写库失败时队列里还留着的，拼在最前面
    const pending = this.pendingHistory.filter((h) => h.uid === uid && (!game || h.entry.game === game)).map((h) => h.entry).reverse();
    return pending.concat(rows.map(rowToHistory)).slice(0, n);
  }

  /**
   * 删除 before（毫秒时间戳）之前的战绩，分批删，避免长时间锁表。
   * @returns {Promise<number>} 删了多少条
   */
  async purgeHistory(before) {
    let total = 0;
    for (;;) {
      const [r] = await this.pool.query('DELETE FROM game_history WHERE played_at < ? LIMIT 5000', [new Date(before)]);
      total += r.affectedRows;
      if (r.affectedRows < 5000) return total;
    }
  }
}

/** 私信的会话键：两个用户 ID 小的在前 */
export const pairKey = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/** 战绩 → game_history 的一行 */
function historyToRow(uid, h) {
  return {
    uid, round_id: h.round ?? null, game: String(h.game).slice(0, 16), table_no: h.table ?? null, tier: h.tier ?? null, won: h.won ? 1 : 0,
    delta: Math.trunc(h.delta || 0), rake: Math.trunc(h.rake || 0), practice: h.practice ? 1 : 0, played_at: toDate(h.at ?? Date.now()),
  };
}

/** 趣豆 / USDT 流水 → coin_log / usdt_log 的一行（两张表结构一样） */
function coinLogToRow(uid, c) {
  return {
    uid, kind: String(c.kind).slice(0, 16), delta: Math.trunc(c.delta), balance: c.balance == null ? null : Math.trunc(c.balance),
    note: c.note == null ? null : String(c.note).slice(0, 100), created_at: toDate(c.at ?? Date.now()),
  };
}

/** 工单 → tickets 的一行 */
function ticketToRow(t) {
  return {
    id: t.id, uid: t.uid, category: String(t.category).slice(0, 16), title: String(t.title).slice(0, 100), status: t.status,
    msgs: t.msgs || 0, user_msgs: t.userMsgs || 0, last_from: t.lastFrom || 'user', created_at: toDate(t.createdAt), updated_at: toDate(t.updatedAt),
    closed_at: toDate(t.closedAt), closed_by: t.closedBy == null ? null : String(t.closedBy).slice(0, 32),
  };
}

/** tickets 的一行 → 工单 */
function rowToTicket(r) {
  const ms = (v) => (v == null ? null : new Date(v).getTime());
  return {
    id: Number(r.id), uid: Number(r.uid), category: r.category, title: r.title, status: r.status, msgs: Number(r.msgs), userMsgs: Number(r.user_msgs || 0), lastFrom: r.last_from,
    createdAt: ms(r.created_at), updatedAt: ms(r.updated_at), closedAt: ms(r.closed_at), closedBy: r.closed_by ?? null,
  };
}

/** game_history 的一行 → 战绩（和原来存在用户记录里的格式一样） */
function rowToHistory(r) {
  const h = { game: r.game, won: !!r.won, delta: Number(r.delta), at: new Date(r.played_at).getTime() };
  if (r.practice) h.practice = true;
  if (r.table_no != null) h.table = Number(r.table_no);
  if (Number(r.rake)) h.rake = Number(r.rake);
  if (r.tier) h.tier = r.tier;
  if (r.round_id != null) h.round = Number(r.round_id);
  return h;
}

/** 累加表：key 主键列，add 累加的列，keep 只在第一次插入时写的列；其余列每次覆盖 */
const ADD_TABLES = {
  user_ips: { key: ['uid', 'ip'], add: ['times'], keep: ['first_at'] },
  pair_flow: { key: ['day', 'uid_a', 'uid_b'], add: ['rounds', 'flow', 'vol'], keep: [] },
  rounds: { key: ['id', 'started_at'], add: ['players', 'rake', 'vol'], keep: [] },
  user_game_daily: { key: ['day', 'uid', 'game', 'tier', 'practice'], add: ['rounds', 'wins', 'delta', 'rake', 'turnover'], keep: [] },
};

/** 毫秒时间戳 → 本地日期 YYYY-MM-DD（和 mysql2 按本地时区写 DATETIME、后台 DATE(...) 取日期一致） */
function localDay(ms) {
  const d = new Date(ms ?? Date.now());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 批量累加：主键冲突时 add 列加上新值，keep 列不动，时间列（*_at）取较新的，其余列覆盖 */
async function addRows(conn, table, rows, spec) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const list = cols.map((c) => `\`${c}\``).join(', ');
  const update = cols.filter((c) => !spec.key.includes(c) && !spec.keep.includes(c))
    .map((c) => (spec.add.includes(c) ? `\`${c}\` = \`${c}\` + VALUES(\`${c}\`)`
      : c.endsWith('_at') ? `\`${c}\` = GREATEST(\`${c}\`, VALUES(\`${c}\`))` : `\`${c}\` = VALUES(\`${c}\`)`)).join(', ');
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500).map((r) => cols.map((c) => r[c]));
    await conn.query(`INSERT INTO \`${table}\` (${list}) VALUES ? ON DUPLICATE KEY UPDATE ${update}`, [chunk]);
  }
}

/** 批量插入（不更新） */
async function insertRows(conn, table, rows) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const list = cols.map((c) => `\`${c}\``).join(', ');
  for (let i = 0; i < rows.length; i += 1000) {
    const chunk = rows.slice(i, i + 1000).map((r) => cols.map((c) => r[c]));
    await conn.query(`INSERT INTO \`${table}\` (${list}) VALUES ?`, [chunk]);
  }
}

/**
 * 批量插入或更新（主键冲突时更新全部列）
 * @param {import('mysql2/promise').PoolConnection} conn
 * @param {string} table
 * @param {object[]} rows 每行的列名相同
 */
async function upsert(conn, table, rows) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const list = cols.map((c) => `\`${c}\``).join(', ');
  const update = cols.map((c) => `\`${c}\` = VALUES(\`${c}\`)`).join(', ');
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500).map((r) => cols.map((c) => r[c]));
    await conn.query(`INSERT INTO \`${table}\` (${list}) VALUES ? ON DUPLICATE KEY UPDATE ${update}`, [chunk]);
  }
}

/**
 * 按主键批量更新部分列：同样一组列的行合成一条 UPDATE … SET c = CASE key WHEN … END WHERE key IN (…)。
 * @param {object[]} rows 每行 { [key]: 主键, 列: 值 }，列可以不一样
 */
async function updateRows(conn, table, key, rows) {
  const groups = new Map();
  for (const r of rows) {
    const cols = Object.keys(r).filter((c) => c !== key).sort();
    if (!cols.length) continue;
    const sig = cols.join(',');
    if (!groups.has(sig)) groups.set(sig, { cols, rows: [] });
    groups.get(sig).rows.push(r);
  }
  for (const { cols, rows: list } of groups.values()) {
    for (let i = 0; i < list.length; i += 200) {
      const chunk = list.slice(i, i + 200);
      const params = [];
      const sets = cols.map((c) => {
        const whens = chunk.map((r) => { params.push(r[key], r[c]); return 'WHEN ? THEN ?'; }).join(' ');
        return `\`${c}\` = CASE \`${key}\` ${whens} END`;
      });
      params.push(chunk.map((r) => r[key]));
      await conn.query(`UPDATE \`${table}\` SET ${sets.join(', ')} WHERE \`${key}\` IN (?)`, params);
    }
  }
}
