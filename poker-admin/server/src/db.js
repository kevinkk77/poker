/**
 * @file 后台的数据库访问（MySQL，和游戏服务连同一个库 quwan）
 *
 * 读写边界（重要）：
 *   - users / deposits / withdrawals / game_history / meta：只读。游戏服务把这些数据缓存在内存里、整行写回，
 *     后台直接改会被覆盖。要改玩家数据请走游戏服务的内部接口（game-api.js）
 *   - admins、admin_logs：后台自己的表，可以读写（游戏服务不碰）
 *
 * 表结构由 poker-server 的迁移管理（poker-server/migrations），后台不建表。
 */
import { logger } from '../../../shared/logger.js';
import fs from 'node:fs';
import mysql from 'mysql2/promise';
import { hashPassword } from './auth.js';

/** 本机地址：允许向 MySQL 取 RSA 公钥（caching_sha2_password 登录需要），连接不出本机没有风险 */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

/**
 * 从环境变量读取 MySQL 配置（变量名和 poker-server 一样）
 * @returns {object|null} 没有 MYSQL_HOST 返回 null
 */
export function mysqlConfigFromEnv(env = process.env) {
  if (!env.MYSQL_HOST) return null;
  const cfg = {
    host: env.MYSQL_HOST,
    port: Number(env.MYSQL_PORT || 3306),
    user: env.MYSQL_USER || 'root',
    password: env.MYSQL_PASSWORD || '',
    database: env.MYSQL_DATABASE || 'quwan',
    charset: 'utf8mb4',
  };
  if (env.MYSQL_SSL_CA) cfg.ssl = { ca: fs.readFileSync(env.MYSQL_SSL_CA, 'utf8') };
  else if (/^(1|true|on)$/i.test(env.MYSQL_SSL || '')) cfg.ssl = {};
  if (!cfg.ssl && LOOPBACK.has(cfg.host)) cfg.allowPublicKeyRetrieval = true;
  return cfg;
}

/** LIKE 查询里转义 % 和 _ */
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** DATETIME → 毫秒 */
const toMs = (v) => (v ? new Date(v).getTime() : null);
/** 本地日期 YYYY-MM-DD（MySQL 的 DATE 读出来是本地零点的 Date） */
const ymd = (d) => {
  const x = d instanceof Date ? d : new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};

/** 用户列表、详情要查的列（USDT、VIP、邮箱等是 019 拆出来的列；emailVerified、regIp 还在 extra JSON 里） */
const USER_FIELDS = `id, username, nickname, avatar, coins, banned, created_at,
  COALESCE(usdt, 0) AS usdt, email, extra->>'$.emailVerified' AS email_verified,
  COALESCE(vip, 0) AS vip, COALESCE(vip_flow, 0) AS vip_flow,
  COALESCE(vip_paid, 0) AS vip_paid, last_ip, extra->>'$.regIp' AS reg_ip`;

/** users 表的一行 → 后台列表里的用户 */
function userView(r) {
  return {
    id: Number(r.id), username: r.username, nickname: r.nickname, avatar: Number(r.avatar),
    coins: Number(r.coins), usdt: Number(r.usdt || 0), banned: !!r.banned,
    email: r.email && r.email !== 'null' ? r.email : null, emailVerified: r.email_verified === 'true',
    vip: Number(r.vip || 0), vipFlow: Number(r.vip_flow || 0), vipPaid: Number(r.vip_paid || 0), // VIP 等级、累计流水、累计充值（0.001 USDT）
    createdAt: toMs(r.created_at),
    lastIp: r.last_ip && r.last_ip !== 'null' ? r.last_ip : null, regIp: r.reg_ip && r.reg_ip !== 'null' ? r.reg_ip : null,
  };
}

/** 北京时间的日期（pair_flow.day 按北京时间记） */
const bjDay = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
/** 和平台对赌的游戏（没有服务费，玩家输赢就是平台的反向输赢） */
const HOUSE_GAMES = ['blackjack', 'slots'];
/** 送出去的趣豆（注册、打卡、任务、礼物、VIP 礼包） */
const GIFT_KINDS = ['register', 'checkin', 'task', 'gift', 'vip'];
/** 新表还没建（游戏服务还没跑新迁移）时当作没数据 */
const noTable = (e) => e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_FIELD_ERROR';

/** tickets 的一行（连带玩家用户名、昵称、VIP）→ 工单；id 用字符串（16 位，超过 JS 安全整数前也不丢精度） */
const ticketOf = (r) => ({
  id: String(r.id), uid: Number(r.uid), username: r.username ?? null, nickname: r.nickname ?? null, vip: Number(r.vip || 0),
  category: r.category, title: r.title, status: r.status, msgs: Number(r.msgs), lastFrom: r.last_from,
  createdAt: toMs(r.created_at), updatedAt: toMs(r.updated_at), closedAt: toMs(r.closed_at), closedBy: r.closed_by ?? null,
});
/** 看起来像 IP 地址 */
const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-f:]+:[0-9a-f:]*$/i;

const log = logger('db');

export class AdminDB {
  /**
   * 连接 MySQL，并检查表是否已经建好
   * @param {object} cfg mysqlConfigFromEnv() 的返回值
   */
  static async open(cfg) {
    const pool = mysql.createPool({ ...cfg, connectionLimit: 4, supportBigNumbers: true });
    const db = new AdminDB(pool);
    const [rows] = await pool.query(
      "SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN ('users', 'deposits', 'admins')");
    const have = new Set(rows.map((r) => r.t || r.TABLE_NAME));
    const missing = ['users', 'deposits', 'admins'].filter((t) => !have.has(t));
    if (missing.length) {
      await pool.end();
      throw new Error(`数据库 ${cfg.database} 缺少表 ${missing.join('、')}：请先在项目根目录运行 npm run migrate`);
    }
    const [cols] = await pool.query(
      "SELECT column_name AS c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'admins' AND column_name IN ('totp_secret', 'token_ver')");
    const haveCols = new Set(cols.map((r) => r.c || r.COLUMN_NAME));
    const lack = [['totp_secret', '两步验证'], ['token_ver', '令牌版本']].filter(([c]) => !haveCols.has(c));
    if (lack.length) {
      await pool.end();
      throw new Error(`数据库 ${cfg.database} 的 admins 表还没有${lack.map(([, n]) => n).join('、')}字段：请先在项目根目录运行 npm run migrate（或先重启游戏服务，它启动时会执行迁移）`);
    }
    return db;
  }

  constructor(pool) {
    this.pool = pool;
  }

  close() {
    return this.pool.end();
  }

  // ---------- 管理员（admins 表，可写） ----------

  /** 按用户名查管理员（不区分大小写） */
  async findAdmin(username) {
    const [[row]] = await this.pool.query('SELECT * FROM admins WHERE username = ?', [username]);
    return row || null;
  }

  /** 按 id 查管理员 */
  async getAdmin(id) {
    const [[row]] = await this.pool.query('SELECT * FROM admins WHERE id = ?', [id]);
    return row || null;
  }

  /** 管理员数量 */
  async countAdmins() {
    const [[row]] = await this.pool.query('SELECT COUNT(*) AS n FROM admins');
    return Number(row.n);
  }

  /**
   * 新建管理员；已存在则重置密码、启用，并清掉两步验证（下次登录重新扫码绑定）
   * @returns {Promise<'created'|'reset'>}
   */
  async upsertAdmin(username, password) {
    const { salt, hash } = hashPassword(password);
    const [r] = await this.pool.query(
      `INSERT INTO admins (username, salt, hash, disabled, created_at) VALUES (?, ?, ?, 0, NOW(3))
       ON DUPLICATE KEY UPDATE salt = VALUES(salt), hash = VALUES(hash), disabled = 0, totp_secret = NULL, token_ver = token_ver + 1`,
      [username, salt, hash]);
    return r.affectedRows === 1 ? 'created' : 'reset';
  }

  /** 记录登录时间 */
  async touchLogin(id) {
    await this.pool.query('UPDATE admins SET last_login_at = NOW(3) WHERE id = ?', [id]);
  }

  /** 绑定 / 清除两步验证密钥（null = 清除，下次登录要重新绑定；清除时已登录的令牌全部失效） */
  async setAdminTotp(id, secret) {
    await this.pool.query(`UPDATE admins SET totp_secret = ?${secret == null ? ', token_ver = token_ver + 1' : ''} WHERE id = ?`, [secret, id]);
  }

  /** 让这个管理员之前签发的所有登录令牌失效（退出所有设备） */
  async bumpTokenVer(id) {
    await this.pool.query('UPDATE admins SET token_ver = token_ver + 1 WHERE id = ?', [id]);
  }

  /** 列出管理员 */
  async listAdmins() {
    const [rows] = await this.pool.query('SELECT id, username, disabled, totp_secret IS NOT NULL AS totp, created_at, last_login_at FROM admins ORDER BY id');
    return rows.map((r) => ({
      id: Number(r.id), username: r.username, disabled: !!r.disabled, totp: !!Number(r.totp),
      createdAt: toMs(r.created_at), lastLoginAt: toMs(r.last_login_at),
    }));
  }

  /** 新建管理员（已存在报错） */
  async createAdmin(username, password) {
    const { salt, hash } = hashPassword(password);
    try {
      const [r] = await this.pool.query('INSERT INTO admins (username, salt, hash, disabled, created_at) VALUES (?, ?, ?, 0, NOW(3))', [username, salt, hash]);
      return Number(r.insertId);
    } catch (e) {
      if (e.code === 'ER_DUP_ENTRY') { const err = new Error('这个用户名已经有了'); err.status = 409; throw err; }
      throw e;
    }
  }

  /** 停用 / 启用管理员 */
  async setAdminDisabled(id, disabled) {
    await this.pool.query(`UPDATE admins SET disabled = ?${disabled ? ', token_ver = token_ver + 1' : ''} WHERE id = ?`, [disabled ? 1 : 0, id]);
  }

  /** 改管理员密码（之前签发的登录令牌全部失效） */
  async setAdminPassword(id, password) {
    const { salt, hash } = hashPassword(password);
    await this.pool.query('UPDATE admins SET salt = ?, hash = ?, token_ver = token_ver + 1 WHERE id = ?', [salt, hash, id]);
  }

  // ---------- 操作日志（admin_logs 表，可写；由 poker-server 的迁移 007 建表） ----------

  /**
   * 记一条操作日志。表还没建（游戏服务没升级）时只在控制台提示，不影响操作本身。
   * @param {{admin:{id:number, username:string}, action:string, target?:string, detail?:object, ip?:string}} e
   */
  async addLog({ admin, action, target = null, detail = null, ip = null }) {
    try {
      await this.pool.query(
        'INSERT INTO admin_logs (admin_id, admin_name, action, target, detail, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, NOW(3))',
        [admin.id, admin.username, action, target, detail ? JSON.stringify(detail) : null, ip]);
    } catch (e) {
      log.error('操作日志写入失败', { err: e.code || e.message, admin: admin.username, action, target });
    }
  }

  /**
   * 操作日志，新的在前
   * @param {{page?:number, size?:number, admin?:string, action?:string, target?:string}} opt
   */
  async listLogs({ page = 1, size = 50, admin = '', action = '', target = '' } = {}) {
    const where = ['1 = 1'];
    const args = [];
    if (admin) { where.push('admin_name = ?'); args.push(admin); }
    if (action) { where.push('action = ?'); args.push(action); }
    if (target) { where.push('target = ?'); args.push(target); }
    const w = where.join(' AND ');
    try {
      const [[{ n }]] = await this.pool.query(`SELECT COUNT(*) AS n FROM admin_logs WHERE ${w}`, args);
      const [rows] = await this.pool.query(`SELECT * FROM admin_logs WHERE ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, [...args, size, (page - 1) * size]);
      return {
        total: Number(n), page, size,
        list: rows.map((r) => ({
          id: Number(r.id), admin: r.admin_name, action: r.action, target: r.target,
          detail: typeof r.detail === 'string' ? JSON.parse(r.detail) : r.detail, ip: r.ip, at: toMs(r.created_at),
        })),
      };
    } catch (e) {
      if (e.code === 'ER_NO_SUCH_TABLE') return { total: 0, page, size, list: [], missing: true };
      throw e;
    }
  }

  // ---------- 玩家数据（只读） ----------

  /** 平台概况（不含机器人）。时间按数据库服务器所在时区算“今天” */
  async stats() {
    const [[u]] = await this.pool.query(
      `SELECT COUNT(*) AS users, COALESCE(SUM(banned), 0) AS banned, COALESCE(SUM(coins), 0) AS beans,
              COALESCE(SUM(created_at >= CURDATE()), 0) AS today,
              COALESCE(SUM(usdt), 0) AS usdt,
              COALESCE(SUM(extra->>'$.emailVerified' = 'true'), 0) AS email
         FROM users WHERE bot = 0`);
    const [[d]] = await this.pool.query(
      `SELECT COALESCE(SUM(status = 'credited'), 0) AS count, COALESCE(SUM(CASE WHEN status = 'credited' THEN beans END), 0) AS units,
              COALESCE(SUM(CASE WHEN status = 'credited' AND received_at >= CURDATE() THEN beans END), 0) AS todayUnits,
              COALESCE(SUM(status = 'credited' AND received_at >= CURDATE()), 0) AS todayCount,
              COUNT(DISTINCT CASE WHEN status = 'credited' AND received_at >= CURDATE() THEN uid END) AS todayUsers,
              COALESCE(SUM(status NOT IN ('credited', 'below_min', 'ignored')), 0) AS unhandled FROM deposits`);
    const [[w]] = await this.pool.query(
      `SELECT COALESCE(SUM(status = 'done'), 0) AS count, COALESCE(SUM(CASE WHEN status = 'done' THEN net END), 0) AS net,
              COALESCE(SUM(CASE WHEN status = 'done' THEN fee END), 0) AS fee,
              COALESCE(SUM(status NOT IN ('done', 'failed', 'rejected', 'refused')), 0) AS pending,
              COALESCE(SUM(status = 'audit'), 0) AS audit,
              COALESCE(SUM(created_at >= CURDATE() AND status NOT IN ('failed', 'rejected', 'refused')), 0) AS todayCount,
              COALESCE(SUM(CASE WHEN created_at >= CURDATE() AND status NOT IN ('failed', 'rejected', 'refused') THEN net END), 0) AS todayNet,
              COALESCE(SUM(status = 'done' AND updated_at >= CURDATE()), 0) AS todayDoneCount,
              COALESCE(SUM(CASE WHEN status = 'done' AND updated_at >= CURDATE() THEN net END), 0) AS todayDone
         FROM withdrawals`).catch(() => [[{}]]);
    const [[g]] = await this.pool.query(
      'SELECT COALESCE(SUM(rounds), 0) AS rounds, COUNT(DISTINCT uid) AS players, COALESCE(SUM(rake), 0) AS rake FROM user_game_daily WHERE day = CURDATE()').catch(() => [[{}]]);
    // 充值表的 beans 列存的是 0.001 USDT 单位（见 poker-server recharge.js）
    const usdt = (units) => Math.round(Number(units || 0)) / 1000;
    return {
      users: Number(u.users), banned: Number(u.banned), totalBeans: Number(u.beans), todayUsers: Number(u.today),
      emailUsers: Number(u.email), usdtBalance: usdt(u.usdt),
      recharge: {
        count: Number(d.count), usdt: usdt(d.units), unhandled: Number(d.unhandled),
        todayUsdt: usdt(d.todayUnits), todayCount: Number(d.todayCount), todayUsers: Number(d.todayUsers),
      },
      withdraw: {
        count: Number(w.count || 0), usdt: usdt(w.net), fee: usdt(w.fee), pending: Number(w.pending || 0), audit: Number(w.audit || 0),
        // 今日申请（不含失败 / 拒绝的）、今日到账
        todayCount: Number(w.todayCount || 0), todayUsdt: usdt(w.todayNet), todayDoneCount: Number(w.todayDoneCount || 0), todayDoneUsdt: usdt(w.todayDone),
      },
      today: { rounds: Number(g.rounds || 0), players: Number(g.players || 0), rake: Number(g.rake || 0) },
    };
  }

  /**
   * 最近 days 天每天的数据：新注册、充值 USDT、提现 USDT、对局数、活跃玩家（有对局的真人）
   * @returns {Promise<{day:string, users:number, recharge:number, withdraw:number, rounds:number, players:number}[]>}
   */
  async trend(days = 14) {
    const n = Math.min(90, Math.max(1, Number(days) || 14));
    const since = `DATE_SUB(CURDATE(), INTERVAL ${n - 1} DAY)`;
    const q = async (sql) => {
      try {
        const [rows] = await this.pool.query(sql);
        return new Map(rows.map((r) => [ymd(r.d), r]));
      } catch (e) {
        if (e.code === 'ER_NO_SUCH_TABLE') return new Map();
        throw e;
      }
    };
    const [users, dep, wd, games] = await Promise.all([
      q(`SELECT DATE(created_at) AS d, COUNT(*) AS n FROM users WHERE bot = 0 AND created_at >= ${since} GROUP BY d`),
      q(`SELECT DATE(received_at) AS d, SUM(beans) AS n FROM deposits WHERE status = 'credited' AND received_at >= ${since} GROUP BY d`),
      q(`SELECT DATE(updated_at) AS d, SUM(net) AS n FROM withdrawals WHERE status = 'done' AND updated_at >= ${since} GROUP BY d`),
      q(`SELECT day AS d, SUM(rounds) AS n, COUNT(DISTINCT uid) AS p FROM user_game_daily WHERE day >= ${since} GROUP BY day`),
    ]);
    const out = [];
    const today = new Date();
    for (let i = n - 1; i >= 0; i--) {
      const day = ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() - i));
      out.push({
        day,
        users: Number(users.get(day)?.n || 0),
        recharge: Number(dep.get(day)?.n || 0) / 1000,
        withdraw: Number(wd.get(day)?.n || 0) / 1000,
        rounds: Number(games.get(day)?.n || 0),
        players: Number(games.get(day)?.p || 0),
      });
    }
    return out;
  }

  /**
   * 各游戏最近 days 天的对局数、参与人数、真人对局的趣豆输赢合计（不含人机）
   */
  async gameStats(days = 7) {
    const n = Math.min(90, Math.max(1, Number(days) || 7));
    try {
      const [rows] = await this.pool.query(
        `SELECT game, SUM(rounds) AS rounds, COUNT(DISTINCT uid) AS players, COALESCE(SUM(CASE WHEN practice = 1 THEN rounds END), 0) AS practice,
                COALESCE(SUM(CASE WHEN practice = 0 THEN delta END), 0) AS net, COALESCE(SUM(rake), 0) AS rake
           FROM user_game_daily WHERE day >= DATE_SUB(CURDATE(), INTERVAL ? DAY) GROUP BY game`, [n - 1]);
      return Object.fromEntries(rows.map((r) => [r.game, {
        rounds: Number(r.rounds), players: Number(r.players), practice: Number(r.practice), net: Number(r.net), rake: Number(r.rake),
      }]));
    } catch (e) {
      if (e.code === 'ER_NO_SUCH_TABLE') return {};
      throw e;
    }
  }

  /**
   * 服务费统计：按场次的今日、最近 7 天（含今天）、累计（每日汇总表 user_game_daily，长期保留），老数据没有场次记为 normal
   * @returns {Promise<{today:object, week:object, total:object}>} 每项 { normal, mid, high, vip, all }
   */
  async rakeStats() {
    const empty = () => ({ normal: 0, mid: 0, high: 0, vip: 0, all: 0 });
    const out = { today: empty(), week: empty(), total: empty() };
    try {
      const [rows] = await this.pool.query(
        `SELECT tier,
                COALESCE(SUM(CASE WHEN day >= CURDATE() THEN rake END), 0) AS today,
                COALESCE(SUM(CASE WHEN day >= DATE_SUB(CURDATE(), INTERVAL 6 DAY) THEN rake END), 0) AS week,
                COALESCE(SUM(rake), 0) AS total
           FROM user_game_daily WHERE rake > 0 GROUP BY tier`);
      for (const r of rows) {
        for (const k of ['today', 'week', 'total']) {
          if (r.tier in out[k]) out[k][r.tier] += Number(r[k]);
          out[k].all += Number(r[k]);
        }
      }
    } catch (e) {
      if (e.code !== 'ER_NO_SUCH_TABLE' && e.code !== 'ER_BAD_FIELD_ERROR') throw e;
    }
    return out;
  }

  /**
   * 用户列表：按 ID 精确匹配或用户名 / 昵称 / 邮箱模糊搜索
   * @param {{q?:string, page?:number, size?:number, status?:'banned'|'normal'|'', sort?:'new'|'coins'|'usdt'}} opt
   */
  async listUsers({ q = '', page = 1, size = 20, status = '', sort = 'new' } = {}) {
    const where = ['bot = 0'];
    const args = [];
    if (q && IP_RE.test(q)) {
      // 按 IP 查：用过这个 IP 的所有账号（user_ips 表）
      where.push('id IN (SELECT uid FROM user_ips WHERE ip = ?)');
      args.push(q);
    } else if (q) {
      const like = `%${likeEscape(q)}%`;
      where.push("(id = ? OR username LIKE ? OR nickname LIKE ? OR email LIKE ?)");
      args.push(/^\d+$/.test(q) ? Number(q) : -1, like, like, like);
    }
    if (status === 'banned') where.push('banned = 1');
    else if (status === 'normal') where.push('banned = 0');
    const order = sort === 'coins' ? 'coins DESC, id DESC'
      : sort === 'vip' ? "COALESCE(vip, 0) DESC, COALESCE(vip_paid, 0) DESC, id DESC"
      : sort === 'usdt' ? "COALESCE(usdt, 0) DESC, id DESC"
        : 'created_at DESC, id DESC';
    const w = where.join(' AND ');
    const [[{ n }]] = await this.pool.query(`SELECT COUNT(*) AS n FROM users WHERE ${w}`, args);
    const [rows] = await this.pool.query(
      `SELECT ${USER_FIELDS} FROM users WHERE ${w} ORDER BY ${order} LIMIT ? OFFSET ?`, [...args, size, (page - 1) * size]);
    return { total: Number(n), page, size, list: rows.map(userView) };
  }

  /** 按 id 查一个玩家（不含机器人） */
  async getUser(id) {
    const [[row]] = await this.pool.query(`SELECT ${USER_FIELDS} FROM users WHERE id = ? AND bot = 0`, [id]);
    return row ? userView(row) : null;
  }

  /** 玩家的对局记录（分页，新的在前） */
  async userHistory(uid, { page = 1, size = 20, game = '' } = {}) {
    const where = game ? 'uid = ? AND game = ?' : 'uid = ?';
    const args = game ? [uid, game] : [uid];
    try {
      const [[{ n }]] = await this.pool.query(`SELECT COUNT(*) AS n FROM game_history WHERE ${where}`, args);
      const [rows] = await this.pool.query(`SELECT * FROM game_history WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, [...args, size, (page - 1) * size]);
      return {
        total: Number(n), page, size,
        list: rows.map((r) => ({
          game: r.game, table: r.table_no == null ? null : Number(r.table_no), won: !!r.won, delta: Number(r.delta),
          rake: Number(r.rake || 0), practice: !!r.practice, at: toMs(r.played_at), tier: r.tier || null,
          round: r.round_id == null ? null : String(r.round_id), // 局号（BIGINT，按字符串传）
        })),
      };
    } catch (e) {
      if (e.code === 'ER_NO_SUCH_TABLE') return { total: 0, page, size, list: [], missing: true };
      throw e;
    }
  }

  // ---------- 客服工单（tickets / ticket_messages，游戏服务写，这里只读） ----------

  /**
   * 工单列表
   * @param {{status?:string, uid?:number|null, page?:number, size?:number}} opt
   *   status: open 等待处理（默认）| replied 已回复、等玩家 | closed 已结束 | all 全部。
   *   没结束的按最后一条消息时间从早到晚（等得最久的在前），已结束的按结束时间、全部按工单号从新到旧
   */
  async listTickets({ status = 'open', uid = null, page = 1, size = 20 } = {}) {
    const where = ['1 = 1'];
    const args = [];
    if (['open', 'replied', 'closed'].includes(status)) { where.push('t.status = ?'); args.push(status); }
    if (uid != null) { where.push('t.uid = ?'); args.push(uid); }
    const w = where.join(' AND ');
    const order = status === 'open' || status === 'replied' ? 't.updated_at ASC' : status === 'closed' ? 't.closed_at DESC' : 't.id DESC';
    try {
      const [[{ n }]] = await this.pool.query(`SELECT COUNT(*) AS n FROM tickets t WHERE ${w}`, args);
      const [rows] = await this.pool.query(
        `SELECT t.*, u.username, u.nickname, u.vip FROM tickets t LEFT JOIN users u ON u.id = t.uid WHERE ${w} ORDER BY ${order} LIMIT ? OFFSET ?`,
        [...args, size, (page - 1) * size]);
      return { total: Number(n), page, size, list: rows.map(ticketOf) };
    } catch (e) {
      if (noTable(e)) return { total: 0, page, size, list: [] };
      throw e;
    }
  }

  /** 各状态的工单数（菜单角标用：open 等待处理的） */
  async ticketCounts() {
    try {
      const [rows] = await this.pool.query("SELECT status, COUNT(*) AS n FROM tickets WHERE status <> 'closed' GROUP BY status");
      const out = { open: 0, replied: 0 };
      for (const r of rows) out[r.status] = Number(r.n);
      return out;
    } catch (e) {
      if (noTable(e)) return { open: 0, replied: 0 };
      throw e;
    }
  }

  /** 一个工单 + 全部往来消息（含回复的管理员）+ 这个玩家最近的其他工单 */
  async ticket(id) {
    if (!/^\d{1,20}$/.test(String(id))) return null;
    try {
      const [[r]] = await this.pool.query('SELECT t.*, u.username, u.nickname, u.vip FROM tickets t LEFT JOIN users u ON u.id = t.uid WHERE t.id = ?', [id]);
      if (!r) return null;
      const [msgs] = await this.pool.query('SELECT * FROM ticket_messages WHERE ticket_id = ? ORDER BY id', [id]);
      const [others] = await this.pool.query('SELECT id, title, status, created_at, closed_at FROM tickets WHERE uid = ? AND id <> ? ORDER BY id DESC LIMIT 10', [r.uid, id]);
      return {
        ticket: ticketOf(r),
        messages: msgs.map((m) => ({ id: String(m.id), sender: m.sender, admin: m.admin || null, text: m.text, at: toMs(m.created_at) })),
        others: others.map((o) => ({ id: String(o.id), title: o.title, status: o.status, createdAt: toMs(o.created_at), closedAt: toMs(o.closed_at) })),
      };
    } catch (e) {
      if (noTable(e)) return null;
      throw e;
    }
  }

  /**
   * 一局的详情：rounds 表的一行 + 同局所有真人的战绩（game_history.round_id）
   * @param {string} id 局号
   * @returns {Promise<{round:object|null, players:object[]}|null>} 局号不存在返回 null
   */
  async round(id) {
    if (!/^\d{1,20}$/.test(String(id))) return null;
    try {
      const [[r]] = await this.pool.query('SELECT * FROM rounds WHERE id = ?', [id]);
      const [rows] = await this.pool.query(
        `SELECT h.uid, h.won, h.delta, h.rake, h.practice, h.played_at, h.game, h.table_no, h.tier, u.username, u.nickname
           FROM game_history h LEFT JOIN users u ON u.id = h.uid WHERE h.round_id = ? ORDER BY h.delta DESC`, [id]);
      if (!r && !rows.length) return null;
      return {
        round: r ? {
          id: String(r.id), game: r.game, table: r.table_no == null ? null : Number(r.table_no), tier: r.tier, players: Number(r.players),
          rake: Number(r.rake), vol: Number(r.vol), startedAt: toMs(r.started_at), endedAt: toMs(r.ended_at),
        } : null,
        players: rows.map((h) => ({
          uid: Number(h.uid), username: h.username, nickname: h.nickname, won: !!h.won, delta: Number(h.delta), rake: Number(h.rake || 0),
          practice: !!h.practice, at: toMs(h.played_at), game: h.game, table: h.table_no == null ? null : Number(h.table_no), tier: h.tier,
        })),
      };
    } catch (e) {
      if (noTable(e)) return null;
      throw e;
    }
  }

  /**
   * 一个用户的 USDT 记录：充值、提现、返佣、兑换（usdt_log）合在一起按时间分页（新的在前）
   * @param {number} uid
   * @param {{page?:number, size?:number, type?:''|'deposit'|'withdraw'|'commission'|'exchange'}} opt exchange = 两个方向的兑换
   */
  async userUsdtLog(uid, { page = 1, size = 20, type = '' } = {}) {
    // 几张表的字符集 / 排序规则不一定一样，字符串列统一转成 utf8mb4_unicode_ci 才能 UNION
    const c = (expr, as) => `CONVERT(${expr} USING utf8mb4) COLLATE utf8mb4_unicode_ci AS ${as}`;
    const dep = `SELECT ${c("'deposit'", 'type')}, ${c('CAST(deposit_id AS CHAR)', 'rid')}, received_at AS at, ${c('chain', 'chain')},
        ${c('token', 'token')}, ${c('amount', 'amount')}, beans AS units, IF(status = 'credited', beans, 0) AS delta, 0 AS fee, NULL AS net,
        NULL AS balance, ${c('status', 'status')}, ${c('NULL', 'reason')}, ${c('NULL', 'note')}, ${c('tx_hash', 'tx_hash')}, ${c('from_addr', 'addr')}, 0 AS refunded
      FROM deposits WHERE uid = ?`;
    const wd = `SELECT ${c("'withdraw'", 'type')}, ${c('request_id', 'rid')}, created_at AS at, ${c('chain', 'chain')},
        ${c("'USDT'", 'token')}, ${c('NULL', 'amount')}, units, -units AS delta, fee, net,
        NULL AS balance, ${c('status', 'status')}, ${c('reason', 'reason')}, ${c('NULL', 'note')}, ${c('tx_hash', 'tx_hash')}, ${c('to_addr', 'addr')}, refunded
      FROM withdrawals WHERE uid = ?`;
    const kinds = type === 'commission' ? ['commission'] : type === 'exchange' ? ['exchange', 'redeem'] : null;
    const other = `SELECT ${c('kind', 'type')}, ${c('CAST(id AS CHAR)', 'rid')}, created_at AS at, ${c('NULL', 'chain')},
        ${c("'USDT'", 'token')}, ${c('NULL', 'amount')}, ABS(delta) AS units, delta, 0 AS fee, NULL AS net,
        balance, ${c('NULL', 'status')}, ${c('NULL', 'reason')}, ${c('note', 'note')}, ${c('NULL', 'tx_hash')}, ${c('NULL', 'addr')}, 0 AS refunded
      FROM usdt_log WHERE uid = ?${kinds ? ' AND kind IN (?)' : ''}`;
    const parts = type === 'deposit' ? [[dep, uid]] : type === 'withdraw' ? [[wd, uid]] : kinds ? [[other, uid, kinds]] : [[dep, uid], [wd, uid], [other, uid]];
    const sql = parts.map((p) => p[0]).join(' UNION ALL ');
    const args = parts.flatMap((p) => p.slice(1));
    const [[{ n }]] = await this.pool.query(`SELECT COUNT(*) AS n FROM (${sql}) x`, args);
    const [rows] = await this.pool.query(`${sql} ORDER BY at DESC, rid DESC LIMIT ? OFFSET ?`, [...args, size, (page - 1) * size]);
    return {
      total: Number(n), page, size,
      list: rows.map((r) => ({
        type: r.type, id: String(r.rid), at: toMs(r.at), chain: r.chain, token: r.token, amount: r.amount,
        units: Number(r.units || 0), delta: Number(r.delta || 0), fee: Number(r.fee || 0), net: r.net == null ? null : Number(r.net),
        balance: r.balance == null ? null : Number(r.balance), status: r.status, reason: r.reason, note: r.note,
        txHash: r.tx_hash, addr: r.addr, refunded: !!Number(r.refunded),
      })),
    };
  }

  /**
   * 一个用户的趣豆记录：对局输赢（game_history，不含人机、不含输赢为 0 的）和其他变动（coin_log）合在一起按时间分页
   * @param {number} uid
   * @param {{page?:number, size?:number, kind?:string}} opt kind: '' 全部 | game 对局 | coin_log 的 kind
   */
  async userCoinLog(uid, { page = 1, size = 20, kind = '' } = {}) {
    const c = (expr, as) => `CONVERT(${expr} USING utf8mb4) COLLATE utf8mb4_unicode_ci AS ${as}`;
    const game = `SELECT ${c("'game'", 'kind')}, ${c('game', 'game')}, table_no, won, delta, NULL AS balance, ${c('NULL', 'note')},
        played_at AS at, id
      FROM game_history WHERE uid = ? AND practice = 0 AND delta <> 0`;
    const other = `SELECT ${c('kind', 'kind')}, ${c('NULL', 'game')}, NULL AS table_no, NULL AS won, delta, balance, ${c('note', 'note')},
        created_at AS at, id
      FROM coin_log WHERE uid = ?${kind && kind !== 'game' ? ' AND kind = ?' : ''}`;
    const parts = kind === 'game' ? [game] : kind ? [other] : [game, other];
    const args = kind === 'game' ? [uid] : kind ? [uid, kind] : [uid, uid];
    try {
      const [[{ n }]] = await this.pool.query(`SELECT COUNT(*) AS n FROM (${parts.join(' UNION ALL ')}) x`, args);
      const [rows] = await this.pool.query(`${parts.join(' UNION ALL ')} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`, [...args, size, (page - 1) * size]);
      return {
        total: Number(n), page, size,
        list: rows.map((r) => ({
          kind: r.kind, game: r.game || null, table: r.table_no == null ? null : Number(r.table_no), won: r.won == null ? null : !!r.won,
          delta: Number(r.delta), balance: r.balance == null ? null : Number(r.balance), note: r.note, at: toMs(r.at),
        })),
      };
    } catch (e) {
      // coin_log 是 009 迁移建的：游戏服务还没升级重启时表不存在
      // 只显示对局部分
      if (e.code === 'ER_NO_SUCH_TABLE' && kind !== 'game') {
        const r = kind ? { total: 0, page, size, list: [] } : await this.userCoinLog(uid, { page, size, kind: 'game' });
        return { ...r, missing: true };
      }
      throw e;
    }
  }

  /**
   * 充值记录（分页，新的在前）
   * @param {{page?:number, size?:number, status?:string, uid?:number}} opt status: credited | unhandled（未入账的）| ''
   */
  async listDeposits({ page = 1, size = 20, status = '', uid = null } = {}) {
    const where = ['1 = 1'];
    const args = [];
    if (status === 'credited') where.push("status = 'credited'");
    else if (status === 'unhandled') where.push("status NOT IN ('credited', 'below_min', 'ignored')"); // 低于最低充值是规则不入账，不用人工处理；ignored 是人工处理过不入账的
    else if (status === 'ignored') where.push("status = 'ignored'");
    if (uid != null) { where.push('uid = ?'); args.push(uid); }
    const w = where.join(' AND ');
    const [[{ n }]] = await this.pool.query(`SELECT COUNT(*) AS n FROM deposits WHERE ${w}`, args);
    const [rows] = await this.pool.query(
      `SELECT d.*, u.username, u.nickname FROM deposits d LEFT JOIN users u ON u.id = d.uid WHERE ${w.replace(/\b(status|uid)\b/g, 'd.$1')}
        ORDER BY d.deposit_id DESC LIMIT ? OFFSET ?`, [...args, size, (page - 1) * size]);
    return {
      total: Number(n), page, size,
      list: rows.map((r) => ({
        depositId: Number(r.deposit_id), uid: r.uid == null ? null : Number(r.uid), userId: r.user_id, username: r.username || null, nickname: r.nickname || null,
        chain: r.chain, token: r.token, amount: r.amount, units: Number(r.beans), status: r.status, txHash: r.tx_hash,
        from: r.from_addr, to: r.to_addr, at: toMs(r.received_at), handledBy: r.handled_by || null, handleNote: r.handle_note || null,
      })),
    };
  }

  /**
   * 提现记录（分页，新的在前）
   * @param {{page?:number, size?:number, status?:string, uid?:number}} opt status: pending（没结束的）| done | failed（失败 / 拒绝 / 未受理）| ''
   */
  async listWithdrawals({ page = 1, size = 20, status = '', uid = null } = {}) {
    const where = ['1 = 1'];
    const args = [];
    if (status === 'audit') where.push("w.status = 'audit'");
    else if (status === 'pending') where.push("w.status NOT IN ('done', 'failed', 'rejected', 'refused', 'audit')");
    else if (status === 'done') where.push("w.status = 'done'");
    else if (status === 'failed') where.push("w.status IN ('failed', 'rejected', 'refused')");
    if (uid != null) { where.push('w.uid = ?'); args.push(uid); }
    const w = where.join(' AND ');
    try {
      const [[{ n }]] = await this.pool.query(`SELECT COUNT(*) AS n FROM withdrawals w WHERE ${w}`, args);
      const [rows] = await this.pool.query(
        `SELECT w.*, u.username, u.nickname FROM withdrawals w LEFT JOIN users u ON u.id = w.uid WHERE ${w}
          ORDER BY w.created_at DESC LIMIT ? OFFSET ?`, [...args, size, (page - 1) * size]);
      return {
        total: Number(n), page, size,
        list: rows.map((r) => ({
          requestId: r.request_id, uid: Number(r.uid), username: r.username || null, nickname: r.nickname || null,
          chain: r.chain, to: r.to_addr, units: Number(r.units), fee: Number(r.fee), net: Number(r.net), status: r.status,
          reason: r.reason, txHash: r.tx_hash, refunded: !!r.refunded, at: toMs(r.created_at), updatedAt: toMs(r.updated_at),
          auditReason: r.audit_reason || null, auditBy: r.audit_by || null, auditAt: toMs(r.audit_at),
        })),
      };
    } catch (e) {
      if (e.code === 'ER_NO_SUCH_TABLE') return { total: 0, page, size, list: [] };
      throw e;
    }
  }

  // ---------- 风控 ----------

  /**
   * 用户的登录 IP（最近 50 个），和用过其中任一 IP 的其他账号
   * @returns {Promise<{ips:{ip, firstAt, lastAt, times}[], others:{id, username, nickname, banned, ips:string[], lastAt}[]}>}
   */
  async userIps(uid) {
    try {
      const [rows] = await this.pool.query('SELECT ip, first_at, last_at, times FROM user_ips WHERE uid = ? ORDER BY last_at DESC LIMIT 50', [uid]);
      const ips = rows.map((r) => ({ ip: r.ip, firstAt: toMs(r.first_at), lastAt: toMs(r.last_at), times: Number(r.times) }));
      if (!ips.length) return { ips, others: [] };
      const [o] = await this.pool.query(
        `SELECT ui.uid, ui.ip, ui.last_at, u.username, u.nickname, u.banned FROM user_ips ui JOIN users u ON u.id = ui.uid
          WHERE ui.ip IN (?) AND ui.uid <> ? AND u.bot = 0 ORDER BY ui.last_at DESC LIMIT 500`, [ips.map((x) => x.ip), uid]);
      const map = new Map();
      for (const r of o) {
        const id = Number(r.uid);
        if (!map.has(id)) map.set(id, { id, username: r.username, nickname: r.nickname, banned: !!r.banned, ips: [], lastAt: toMs(r.last_at) });
        map.get(id).ips.push(r.ip);
      }
      return { ips, others: [...map.values()] };
    } catch (e) {
      if (noTable(e)) return { ips: [], others: [] };
      throw e;
    }
  }

  /**
   * 互刷嫌疑：最近 days 天（北京时间，含今天）同桌局数 ≥ minRounds、净流向绝对值 ≥ minFlow 的玩家对，按净流向从大到小，最多 100 对。
   * 每对附带：输的一方 → 赢的一方、单向程度（|净流向| / 往来总额）、共用过的 IP、推荐关系。
   */
  async riskPairs({ days = 7, minRounds = 10, minFlow = 0, uid = null, now = Date.now() } = {}) {
    const since = bjDay(now - (days - 1) * 86400e3);
    const where = ['day >= ?'];
    const args = [since];
    if (uid != null) { where.push('(uid_a = ? OR uid_b = ?)'); args.push(uid, uid); }
    let rows;
    try {
      [rows] = await this.pool.query(
        `SELECT uid_a, uid_b, SUM(rounds) AS rounds, SUM(flow) AS flow, SUM(vol) AS vol, MAX(last_at) AS last_at
           FROM pair_flow WHERE ${where.join(' AND ')} GROUP BY uid_a, uid_b
         HAVING rounds >= ? AND ABS(flow) >= ? ORDER BY ABS(SUM(flow)) DESC LIMIT 100`, [...args, minRounds, minFlow]);
    } catch (e) {
      if (noTable(e)) return { list: [], since };
      throw e;
    }
    if (!rows.length) return { list: [], since };
    const ids = [...new Set(rows.flatMap((r) => [Number(r.uid_a), Number(r.uid_b)]))];
    const [us] = await this.pool.query(
      `SELECT id, username, nickname, banned, created_at, referrer FROM users WHERE id IN (?)`, [ids]);
    const users = new Map(us.map((u) => [Number(u.id), {
      id: Number(u.id), username: u.username, nickname: u.nickname, banned: !!u.banned, createdAt: toMs(u.created_at),
      referrer: u.referrer && u.referrer !== 'null' ? Number(u.referrer) : null,
    }]));
    const ipsOf = new Map();
    try {
      const [ipRows] = await this.pool.query('SELECT uid, ip FROM user_ips WHERE uid IN (?)', [ids]);
      for (const r of ipRows) {
        const id = Number(r.uid);
        if (!ipsOf.has(id)) ipsOf.set(id, new Set());
        ipsOf.get(id).add(r.ip);
      }
    } catch (e) {
      if (!noTable(e)) throw e;
    }
    const list = rows.map((r) => {
      const a = Number(r.uid_a);
      const b = Number(r.uid_b);
      const flow = Number(r.flow);
      const vol = Number(r.vol);
      // flow > 0：a 输给 b
      const [loser, winner] = flow >= 0 ? [a, b] : [b, a];
      const ua = users.get(a);
      const ub = users.get(b);
      const shared = [...(ipsOf.get(a) || [])].filter((ip) => ipsOf.get(b)?.has(ip));
      const referral = ua?.referrer === b || ub?.referrer === a ? 'direct'
        : ua?.referrer != null && ua.referrer === ub?.referrer ? 'sibling' : null;
      return {
        loser: users.get(loser) || { id: loser }, winner: users.get(winner) || { id: winner },
        rounds: Number(r.rounds), flow: Math.abs(flow), vol, oneSided: vol > 0 ? Math.abs(flow) / vol : 0,
        sharedIps: shared, referral, lastAt: toMs(r.last_at),
      };
    });
    return { list, since };
  }

  // ---------- 收益报表 ----------

  /**
   * 最近 days 天每天的平台收益（数据库时区的日期，和概况页的趋势一致）。趣豆和 0.001 USDT 是同一个单位（1 USDT = 1000 趣豆）：
   *   rake 对局服务费、house 其他类（21点 / 幸运7）庄家盈亏、horn 小喇叭、gift 送出的趣豆、admin 后台调整（不计入净收入）、
   *   fee 已到账提现的手续费、commission 推荐返佣、net = rake + house + horn − gift + fee − commission
   */
  async revenue(days = 30) {
    const n = Math.min(180, Math.max(1, Number(days) || 30));
    const since = `DATE_SUB(CURDATE(), INTERVAL ${n - 1} DAY)`;
    const q = async (sql, args = []) => {
      try {
        const [rows] = await this.pool.query(sql, args);
        return new Map(rows.map((r) => [ymd(r.d), r]));
      } catch (e) {
        if (noTable(e)) return new Map();
        throw e;
      }
    };
    const [g, c, w, u] = await Promise.all([
      q(`SELECT day AS d, COALESCE(SUM(rake), 0) AS rake,
                COALESCE(SUM(CASE WHEN game IN (?) AND practice = 0 THEN -delta END), 0) AS house
           FROM user_game_daily WHERE day >= ${since} GROUP BY day`, [HOUSE_GAMES]),
      q(`SELECT DATE(created_at) AS d, COALESCE(SUM(CASE WHEN kind = 'horn' THEN -delta END), 0) AS horn,
                COALESCE(SUM(CASE WHEN kind IN (?) THEN delta END), 0) AS gift,
                COALESCE(SUM(CASE WHEN kind = 'admin' THEN delta END), 0) AS admin
           FROM coin_log WHERE created_at >= ${since} GROUP BY d`, [GIFT_KINDS]),
      q(`SELECT DATE(updated_at) AS d, COALESCE(SUM(fee), 0) AS fee FROM withdrawals WHERE status = 'done' AND updated_at >= ${since} GROUP BY d`),
      q(`SELECT DATE(created_at) AS d, COALESCE(SUM(delta), 0) AS commission FROM usdt_log WHERE kind = 'commission' AND created_at >= ${since} GROUP BY d`),
    ]);
    const out = [];
    const today = new Date();
    for (let i = 0; i < n; i++) {
      const day = ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() - i));
      const x = {
        day,
        rake: Number(g.get(day)?.rake || 0), house: Number(g.get(day)?.house || 0),
        horn: Number(c.get(day)?.horn || 0), gift: Number(c.get(day)?.gift || 0), admin: Number(c.get(day)?.admin || 0),
        fee: Number(w.get(day)?.fee || 0), commission: Number(u.get(day)?.commission || 0),
      };
      x.net = x.rake + x.house + x.horn - x.gift + x.fee - x.commission;
      out.push(x);
    }
    return out; // 新的在前
  }
}
