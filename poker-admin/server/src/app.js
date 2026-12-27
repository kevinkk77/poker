/**
 * @file 管理后台 HTTP 接口（除登录和健康检查外都要登录）
 *
 *   POST /api/login                         登录 { username, password, code? }：
 *                                             → { token, admin }                 密码和 6 位验证码都对
 *                                             → { step: 'totp' }                 已绑定认证器，还要输验证码
 *                                             → { step: 'setup', setupToken, secret, otpauth, qr }  还没绑定，先扫码
 *   POST /api/login/setup                   绑定认证器 { setupToken, code } → { token, admin }
 *   GET  /api/me                            当前管理员
 *   POST /api/me/password 🔐                改自己的密码 { old, password } → { token }（其他设备的登录失效）
 *   POST /api/me/logout-all                 退出所有设备（所有登录令牌失效）
 *
 * 两步验证（totp.js）：登录必须过认证器的 6 位验证码，没绑定的先扫码绑定。
 * 标 🔐 的是敏感操作，还要再验证一次：请求头 X-Totp 带验证码，没带或不对返回 403 { need: 'totp' }，
 * 前端弹框让管理员输入后重试。验证过后同一个登录令牌 5 分钟内的敏感操作不用再输。
 *
 *   GET  /api/stats                         平台概况（MySQL）+ 在线人数（游戏服务）
 *   GET  /api/stats/trend?days=14           每天的注册 / 充值 / 提现 / 对局 / 活跃
 *
 *   GET  /api/users?q=&status=&sort=&page=  用户列表（MySQL）+ 在线状态 / 所在牌桌（游戏服务）
 *   GET  /api/users/:id                     用户详情（游戏服务内存里的最新数据，连不上时退回 MySQL）
 *   GET  /api/users/:id/history?page=&game= 对局记录
 *   GET  /api/rounds/:id                   一局的详情（同局所有真人的输赢）
 *   GET  /api/users/:id/coins?page=&kind=   趣豆记录（对局输赢 + 其他变动）
 *   GET  /api/users/:id/usdt?page=&type=    USDT 记录（充值 + 提现 + 返佣 + 兑换）
 *   POST /api/users/:id/ban 🔐              封禁 / 解封 { banned }
 *   POST /api/users/:id/kick                踢下线
 *   POST /api/users/:id/coins 🔐            调整趣豆 { delta, reason }
 *   POST /api/users/:id/password 🔐         重置密码 → { tempPassword }
 *   POST /api/users/:id/email/unbind 🔐     解绑邮箱
 *   POST /api/users/:id/withdraw-audit 🔐   标记 / 取消“这个玩家的提现都要审核” { on }
 *   GET  /api/users/:id/ips                 登录 IP，和用过同样 IP 的其他账号
 *
 *   GET  /api/risk/pairs?days=&minRounds=&minFlow=&uid=  互刷嫌疑：同桌多、趣豆总是一方流向另一方的玩家对
 *   GET  /api/revenue?days=30               收益报表：每天的服务费、其他类庄家盈亏、小喇叭、赠送、提现手续费、返佣
 *
 *   GET  /api/games?days=7                  各游戏：上下架、牌桌 / 在玩人数（游戏服务）+ 最近对局统计（MySQL）
 *   POST /api/games/:key 🔐                 上架 / 下架 { hidden }
 *   GET  /api/games/:key/tables             有人的牌桌
 *   GET  /api/rake                          服务费：各场次费率（游戏服务）+ 今日 / 7 天 / 累计服务费按场次（MySQL）
 *   POST /api/rake 🔐                       修改各场次服务费费率 { rates }
 *   POST /api/rake-free 🔐                  修改免服务费门槛 { freeBelow }（趣豆少于它的赢家不收服务费，0 = 不免）
 *   POST /api/game-order                    调整大厅游戏顺序 { order: ['guandan', …] }
 *   POST /api/tables/:game/:id/dismiss 🔐   解散牌桌（所有人离桌，不罚逃跑）
 *
 *   GET  /api/deposits?status=&uid=&page=   充值记录（status: credited / unhandled / ignored）
 *   POST /api/deposits/:id/resolve 🔐       人工处理未入账的充值 { action: credit|ignore, uid?, usdt?, note }
 *   GET  /api/withdrawals?status=&uid=&page= 提现记录（status: audit / pending / done / failed）
 *   GET  /api/chains                        开放的充提网络 { chains: ['tron', …] }（开放的链充值、提现都开放）
 *   POST /api/chains 🔐                     修改开放的网络 { chains: ['tron', …] }，至少一条（关掉的链上的充值照常入账，只是前端不显示）
 *   GET  /api/withdraw-audit                提现审核规则
 *   POST /api/withdraw-audit 🔐             修改提现审核规则 { rules: {on, minUsdt, newDays, dailyCount, first} }
 *   GET  /api/withdraw-fees                 各段位提现手续费 { fees, defaults }
 *   POST /api/withdraw-fees 🔐              修改各段位提现手续费 { fees }（推荐返佣按充值人的费率 6:2:2 分）
 *   POST /api/withdrawals/:rid/approve 🔐   审核通过（提交 gwallet 出款）
 *   POST /api/withdrawals/:rid/reject 🔐    审核拒绝（退回余额）{ reason }
 *
 *   GET  /api/announcements                 系统公告列表（最多 10 条）
 *   POST /api/announcements 🔐              发布 { text, level: info|warn }
 *   POST /api/announcements/:id 🔐          修改 { text, level }
 *   POST /api/announcements/:id/delete 🔐   删除
 *   GET  /api/horns                         最近 50 条小喇叭
 *   POST /api/horns/:id/delete              撤回小喇叭（不退趣豆）
 *   GET  /api/horn-words                    小喇叭敏感词 { builtin, custom }
 *   POST /api/horn-words 🔐                 替换后台加的敏感词 { words }
 *   POST /api/users/:id/horn-mute           小喇叭禁言 { days: 1|3|7|30|0(永久), reason }，days 为 null = 解除
 *
 *   GET  /api/tickets?status=&uid=&page=    客服工单列表（status: open 默认 | replied | closed | all）
 *   GET  /api/tickets/counts                没结束的工单数 { open, replied }（菜单角标）
 *   GET  /api/tickets/:id                   工单详情 + 往来消息 + 这个玩家的其他工单
 *   POST /api/tickets/:id/reply             回复工单 { text, close }（close = true 回复后结束）
 *   POST /api/tickets/:id/close             结束工单（不回复）
 *   GET  /api/logs?admin=&action=&target=&page= 操作日志
 *   GET  /api/errlogs/dates?src= 🔐         有错误日志的日期（src: game 游戏服务 | admin 后台自己）
 *   GET  /api/errlogs?src=&date=&level=&q=&page= 🔐  某天的错误日志（warn / error，新的在前）；第 1 页记操作日志
 *   GET  /api/admins                        管理员列表
 *   POST /api/admins 🔐                     新建管理员 { username, password }
 *   POST /api/admins/:id/disable 🔐         停用 / 启用 { disabled }（不能停用自己）
 *   POST /api/admins/:id/totp/reset 🔐      清掉某个管理员的认证器绑定（手机丢了），该管理员下次登录重新扫码
 *
 * 改玩家 / 游戏数据的操作都转给游戏服务执行（game-api.js），并写一条操作日志（admin_logs）。
 * 游戏服务连不上时：列表和统计照常显示（在线状态为未知，liveError 说明原因），操作会失败并提示。
 * 生产环境下同时托管 poker-admin/web 的构建产物。
 */
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import QRCode from 'qrcode';
import { verifyPassword, signToken, verifyToken, ADMIN_NAME_RE } from './auth.js';
import { newSecret, verifyTotp, otpauthUrl } from './totp.js';
import { logger } from '../../../shared/logger.js';
import { listDates, queryErrors } from '../../../shared/log-viewer.js';

const httpLog = logger('http');
const log = logger('app');

/** 敏感操作验证一次后的免输时间 */
const SUDO_MS = 5 * 60_000;
/** 扫码绑定的有效时间 */
const SETUP_MS = 10 * 60_000;
/** 管理员密码长度（和 npm run admin:create 一致） */
const PWD_MIN = 10;
const PWD_MAX = 128;

/**
 * @param {object} deps
 * @param {import('./db.js').AdminDB} deps.db
 * @param {ReturnType<import('./game-api.js').createGameApi>} deps.game
 * @param {string} deps.secret 令牌签名密钥
 * @param {string} [deps.webDist] 前端构建目录
 * @param {boolean} [deps.trustProxy] 前面有反向代理（TRUST_PROXY=1）
 * @param {string|null} [deps.logDir] 后台自己的日志目录（错误日志页看后台自己的报错用）
 */
export function createApp({ db, game, secret, webDist, now = Date.now, trustProxy = false, logDir = null }) {
  const app = express();
  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', true); // 前面有反向代理时，req.ip 取 X-Forwarded-For

  /**
   * 安全响应头：只允许加载本站的脚本（防 XSS 注入外部脚本偷令牌）、不允许被别的页面嵌在 iframe 里（防点击劫持）、
   * 不带 Referer 出去；接口返回不缓存（玩家资料、财务数据不留在浏览器缓存里）
   */
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
        + "connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    next();
  });

  /**
   * 访问日志：每个 /api 请求一条（哪个管理员、看了 / 改了什么、结果、耗时、IP）。查看玩家详情、IP、流水这类查询也会留下记录；
   * 改数据的操作另外写 admin_logs（后台“操作日志”页）。登录带上用户名，失败带上错误信息。
   */
  app.use((req, res, next) => {
    if (!req.path.startsWith('/api/')) return next();
    const start = process.hrtime.bigint();
    const json = res.json.bind(res);
    res.json = (body) => { res.locals.body = body; return json(body); };
    res.on('finish', () => {
      const body = res.locals.body || {};
      const fields = {
        admin: req.admin?.username ?? (req.path.startsWith('/api/login') ? String(req.body?.username || '').slice(0, 40) || undefined : undefined),
        status: res.statusCode,
        ms: Math.round(Number(process.hrtime.bigint() - start) / 1e6),
        ip: req.ip,
        query: Object.keys(req.query || {}).length ? new URLSearchParams(req.query).toString().slice(0, 200) : undefined,
        error: body.error,
      };
      const msg = `${req.method} ${req.path}`;
      if (res.statusCode >= 500) httpLog.error(msg, fields);
      else if (res.statusCode >= 400 && res.statusCode !== 403) httpLog.warn(msg, fields);
      else httpLog.info(msg, fields);
    });
    next();
  });
  app.use(express.json({ limit: '8kb' }));

  /** 简单限流：同一个 key 一分钟最多 10 次 */
  const attempts = new Map();
  const limited = (key) => {
    const now = Date.now();
    const list = (attempts.get(key) || []).filter((t) => now - t < 60_000);
    list.push(now);
    attempts.set(key, list);
    if (attempts.size > 5000) for (const [k, l] of attempts) if (now - l.at(-1) >= 60_000) attempts.delete(k); // 清掉一分钟前的，免得一直涨
    return list.length > 10;
  };

  /** 包一层：async 路由的异常转成 JSON 错误 */
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch((e) => {
    if (!e.status) log.error(`${req.method} ${req.path} 出错`, e);
    res.status(e.status || 500).json({ error: e.status ? e.message : '服务器错误' });
  });

  /** 登录校验：Authorization: Bearer <token>，过了两步验证的令牌（mfa），管理员存在、没被停用、认证器没被清掉 */
  const authMw = wrap(async (req, res, next) => {
    const raw = (req.get('authorization') || '').replace(/^Bearer /, '');
    const p = verifyToken(raw, secret, now());
    const admin = p?.mfa && await db.getAdmin(p.aid);
    // 令牌版本：改密码、清认证器、停用、退出所有设备后，之前的令牌都作废
    if (!admin || admin.disabled || !admin.totp_secret || (p.v ?? 0) !== Number(admin.token_ver ?? 0)) {
      return res.status(401).json({ error: '登录已失效，请重新登录' });
    }
    req.admin = admin;
    req.token = raw;
    next();
  });
  const adminView = (a) => ({ id: Number(a.id), username: a.username });
  const issue = (a) => signToken({ aid: Number(a.id), mfa: 1, v: Number(a.token_ver ?? 0) }, secret, now());

  // ---------- 两步验证 ----------

  /** 每个管理员最后用过的验证码周期：同一个验证码不能用两次 */
  const lastStep = new Map();
  /**
   * 校验管理员的验证码（一分钟最多试 10 次）
   * @returns {string|null} 错误提示；null = 通过
   */
  const checkCode = (a, code, key = a.totp_secret) => {
    if (limited(`totp:${a.id}`)) return '验证码错误次数过多，请一分钟后再试';
    const step = verifyTotp(key, code, now());
    if (step == null) return '验证码不对（检查手机时间是否准确）';
    if (step <= (lastStep.get(Number(a.id)) ?? -1)) return '这个验证码已经用过了，请等下一个';
    lastStep.set(Number(a.id), step);
    return null;
  };

  /** 登录令牌 → 敏感操作免输验证码的截止时间 */
  const sudo = new Map();
  /** 敏感操作：要求 X-Totp 验证码（5 分钟内验证过的免输） */
  const sudoMw = (req, res, next) => {
    const t = now();
    for (const [k, exp] of sudo) if (exp < t) sudo.delete(k);
    if (sudo.get(req.token) > t) return next();
    const code = req.get('x-totp');
    if (!code) return res.status(403).json({ error: '敏感操作，请输入认证器上的 6 位验证码', need: 'totp' });
    const err = checkCode(req.admin, code);
    if (err) return res.status(403).json({ error: err, need: 'totp' });
    sudo.set(req.token, t + SUDO_MS);
    next();
  };
  const sensitive = [authMw, sudoMw];

  /** 写操作日志（失败不影响操作本身，db.addLog 自己兜底） */
  const audit = (req, action, target, detail) => db.addLog({ admin: adminView(req.admin), action, target, detail, ip: req.ip });

  /** 分页参数 */
  const pageOf = (req, def = 20) => ({
    page: Math.max(1, Number(req.query.page) || 1),
    size: Math.min(100, Math.max(1, Number(req.query.size) || def)),
  });
  /** 可选的 uid 查询参数 */
  const uidOf = (v) => (v != null && v !== '' && Number.isSafeInteger(Number(v)) ? Number(v) : null);

  /** 路径里的用户（MySQL 里查，不含机器人）；找不到时已经回了 404，返回 null */
  const userOf = async (req, res) => {
    const id = Number(req.params.id);
    const user = Number.isSafeInteger(id) && id > 0 ? await db.getUser(id) : null;
    if (!user) res.status(404).json({ error: '用户不存在' });
    return user;
  };

  // ---------- 登录 / 自己 ----------

  app.post('/api/login', wrap(async (req, res) => {
    if (limited(`login:${req.ip}`)) return res.status(429).json({ error: '尝试次数过多，请一分钟后再试' });
    const { username, password, code } = req.body || {};
    const a = await db.findAdmin(String(username || ''));
    if (!a || a.disabled || !verifyPassword(String(password || ''), a.salt, a.hash)) {
      return res.status(401).json({ error: '用户名或密码错误' });
    }
    if (!a.totp_secret) {
      // 还没绑定认证器：发一个 10 分钟有效的绑定令牌（带新密钥），扫码后用 /api/login/setup 提交验证码
      const key = newSecret();
      const otpauth = otpauthUrl(key, a.username);
      const setupToken = signToken({ setup: 1, aid: Number(a.id), key }, secret, now(), SETUP_MS);
      const qr = await QRCode.toString(otpauth, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
      return res.json({ step: 'setup', setupToken, secret: key, otpauth, qr });
    }
    if (!code) return res.json({ step: 'totp' });
    const err = checkCode(a, code);
    if (err) return res.status(401).json({ error: err, step: 'totp' });
    await db.touchLogin(a.id);
    res.json({ token: issue(a), admin: adminView(a) });
  }));

  app.post('/api/login/setup', wrap(async (req, res) => {
    if (limited(`login:${req.ip}`)) return res.status(429).json({ error: '尝试次数过多，请一分钟后再试' });
    const p = verifyToken(String(req.body?.setupToken || ''), secret, now());
    const a = p?.setup && await db.getAdmin(p.aid);
    if (!a || a.disabled) return res.status(401).json({ error: '绑定已过期，请重新登录' });
    if (a.totp_secret) return res.status(409).json({ error: '这个账号已经绑定过认证器，请重新登录' });
    const err = checkCode(a, req.body?.code, p.key);
    if (err) return res.status(400).json({ error: err });
    await db.setAdminTotp(a.id, p.key);
    await db.touchLogin(a.id);
    await db.addLog({ admin: adminView(a), action: 'totp_bind', target: `admin:${a.id}`, ip: req.ip });
    res.json({ token: issue(a), admin: adminView(a) });
  }));

  app.get('/api/me', authMw, (req, res) => res.json({ admin: adminView(req.admin) }));

  app.post('/api/me/password', sensitive, wrap(async (req, res) => {
    if (limited(`pwd:${req.admin.id}`)) return res.status(429).json({ error: '尝试次数过多，请一分钟后再试' });
    const old = String(req.body?.old || '');
    const pw = String(req.body?.password || '');
    if (!verifyPassword(old, req.admin.salt, req.admin.hash)) return res.status(400).json({ error: '原密码不对' });
    if (pw.length < PWD_MIN || pw.length > PWD_MAX) return res.status(400).json({ error: `新密码 ${PWD_MIN}-${PWD_MAX} 位` });
    await db.setAdminPassword(req.admin.id, pw);
    await audit(req, 'admin_password', `admin:${req.admin.id}`);
    // 其他地方登录的都失效了；当前这个页面换一个新令牌继续用
    res.json({ ok: true, token: issue(await db.getAdmin(req.admin.id)) });
  }));

  /** 退出所有设备：之前签发的令牌全部失效（包括当前这个），前端回到登录页 */
  app.post('/api/me/logout-all', authMw, wrap(async (req, res) => {
    await db.bumpTokenVer(req.admin.id);
    await audit(req, 'logout_all', `admin:${req.admin.id}`);
    res.json({ ok: true });
  }));

  // ---------- 概况 ----------

  /** 取游戏服务的实时状态；失败时返回 { error } 而不是抛出，页面其他数据照常显示 */
  const liveOrError = () => game.live().then((live) => ({ live }), (e) => ({ error: e.message }));

  app.get('/api/stats', authMw, wrap(async (_req, res) => {
    const [stats, { live, error }] = await Promise.all([db.stats(), liveOrError()]);
    res.json({
      ...stats,
      online: live ? live.online.length : null,
      playing: live ? Object.keys(live.tables || {}).length : null,
      liveError: error || null,
    });
  }));

  app.get('/api/stats/trend', authMw, wrap(async (req, res) => {
    res.json({ days: await db.trend(Number(req.query.days) || 14) });
  }));

  // ---------- 用户 ----------

  app.get('/api/users', authMw, wrap(async (req, res) => {
    const q = String(req.query.q || '').trim().slice(0, 64);
    const status = ['banned', 'normal'].includes(req.query.status) ? req.query.status : '';
    const sort = ['new', 'coins', 'usdt', 'vip'].includes(req.query.sort) ? req.query.sort : 'new';
    const [data, { live, error }] = await Promise.all([db.listUsers({ q, status, sort, ...pageOf(req) }), liveOrError()]);
    const online = new Set(live?.online || []);
    data.list = data.list.map((u) => ({
      ...u,
      online: live ? online.has(u.id) : null, // null = 不知道（游戏服务连不上）
      table: live?.tables?.[u.id] || null,
    }));
    res.json({ ...data, liveError: error || null });
  }));

  app.get('/api/users/:id', authMw, wrap(async (req, res) => {
    const user = await userOf(req, res);
    if (!user) return;
    const detail = await game.userDetail(user.id).then((r) => ({ user: r.user }), (e) => ({ error: e.message }));
    res.json({
      // 游戏服务的数据更新（MySQL 最多晚几百毫秒）；连不上时用 MySQL 的，在线状态未知
      user: detail.user ? { ...user, ...detail.user } : { ...user, online: null, table: null },
      liveError: detail.error || null,
    });
  }));

  app.get('/api/users/:id/history', authMw, wrap(async (req, res) => {
    const user = await userOf(req, res);
    if (!user) return;
    const g = String(req.query.game || '').slice(0, 16);
    res.json(await db.userHistory(user.id, { game: g, ...pageOf(req) }));
  }));

  app.get('/api/rounds/:id', authMw, wrap(async (req, res) => {
    const r = await db.round(req.params.id);
    if (!r) return res.status(404).json({ error: '没有这一局的记录' });
    res.json(r);
  }));

  app.get('/api/users/:id/coins', authMw, wrap(async (req, res) => {
    const user = await userOf(req, res);
    if (!user) return;
    const kind = String(req.query.kind || '').slice(0, 16);
    res.json(await db.userCoinLog(user.id, { kind, ...pageOf(req) }));
  }));

  app.get('/api/users/:id/usdt', authMw, wrap(async (req, res) => {
    const user = await userOf(req, res);
    if (!user) return;
    const type = ['deposit', 'withdraw', 'commission', 'exchange'].includes(req.query.type) ? req.query.type : '';
    res.json(await db.userUsdtLog(user.id, { type, ...pageOf(req) }));
  }));

  app.post('/api/users/:id/ban', sensitive, wrap(async (req, res) => {
    const user = await userOf(req, res);
    if (!user) return;
    const banned = !!req.body?.banned;
    const r = await game.setBanned(user.id, banned, req.admin.username); // 游戏服务负责改数据、离桌、踢下线
    await audit(req, banned ? 'ban' : 'unban', `user:${user.id}`, { username: user.username });
    res.json({ ok: true, user: { ...user, banned: r.user.banned, online: banned ? false : null, table: null } });
  }));

  app.post('/api/users/:id/kick', authMw, wrap(async (req, res) => {
    const user = await userOf(req, res);
    if (!user) return;
    await game.kick(user.id, req.admin.username);
    await audit(req, 'kick', `user:${user.id}`, { username: user.username });
    res.json({ ok: true });
  }));

  app.post('/api/users/:id/coins', sensitive, wrap(async (req, res) => {
    const user = await userOf(req, res);
    if (!user) return;
    const delta = Number(req.body?.delta);
    const reason = String(req.body?.reason || '').trim().slice(0, 100);
    if (!Number.isSafeInteger(delta) || delta === 0) return res.status(400).json({ error: '请填写调整数量（整数，负数为扣除）' });
    if (!reason) return res.status(400).json({ error: '请填写调整原因' });
    const r = await game.adjustCoins(user.id, delta, reason, req.admin.username);
    await audit(req, 'coins', `user:${user.id}`, { username: user.username, delta, reason, coins: r.coins });
    res.json({ ok: true, coins: r.coins });
  }));

  app.post('/api/users/:id/password', sensitive, wrap(async (req, res) => {
    const user = await userOf(req, res);
    if (!user) return;
    const r = await game.resetPassword(user.id, req.admin.username);
    await audit(req, 'reset_password', `user:${user.id}`, { username: user.username });
    res.json({ ok: true, tempPassword: r.tempPassword });
  }));

  app.post('/api/users/:id/email/unbind', sensitive, wrap(async (req, res) => {
    const user = await userOf(req, res);
    if (!user) return;
    await game.unbindEmail(user.id, req.admin.username);
    await audit(req, 'unbind_email', `user:${user.id}`, { username: user.username, email: user.email });
    res.json({ ok: true });
  }));

  // ---------- 游戏 ----------

  app.get('/api/games', authMw, wrap(async (req, res) => {
    const [g, stats, today] = await Promise.all([game.games(), db.gameStats(Number(req.query.days) || 7), db.gameStats(1)]);
    const zero = { rounds: 0, players: 0, practice: 0, net: 0, rake: 0 };
    res.json({ games: g.games.map((x) => ({ ...x, recent: stats[x.key] || zero, today: today[x.key] || zero })) });
  }));

  app.post('/api/games/:key', sensitive, wrap(async (req, res) => {
    const hidden = !!req.body?.hidden;
    const r = await game.setGameHidden(req.params.key, hidden, req.admin.username);
    await audit(req, hidden ? 'game_hide' : 'game_show', `game:${req.params.key}`);
    res.json(r);
  }));

  app.get('/api/rake', authMw, wrap(async (_req, res) => {
    const [cfg, stats] = await Promise.all([game.rake(), db.rakeStats()]);
    res.json({ ...cfg, stats });
  }));

  app.post('/api/rake', sensitive, wrap(async (req, res) => {
    const before = (await game.rake()).rates;
    const r = await game.setRake(req.body?.rates, req.admin.username);
    await audit(req, 'rake_set', 'rake', { before, after: r.rates });
    res.json(r);
  }));

  app.post('/api/rake-free', sensitive, wrap(async (req, res) => {
    const before = (await game.rake()).freeBelow;
    const r = await game.setRakeFree(req.body?.freeBelow, req.admin.username);
    await audit(req, 'rake_free_set', 'rake', { before, after: r.freeBelow });
    res.json(r);
  }));

  app.post('/api/game-order', authMw, wrap(async (req, res) => {
    const r = await game.setGameOrder(req.body?.order, req.admin.username);
    await audit(req, 'game_order', 'games', { order: r.order });
    res.json(r);
  }));

  app.get('/api/games/:key/tables', authMw, wrap(async (req, res) => {
    res.json(await game.gameTables(req.params.key));
  }));

  app.post('/api/tables/:game/:id/dismiss', sensitive, wrap(async (req, res) => {
    const r = await game.dismissTable(req.params.game, req.params.id, req.admin.username);
    await audit(req, 'table_dismiss', `table:${req.params.game}:${Number(req.params.id)}`, { users: r.users });
    res.json(r);
  }));

  app.post('/api/users/:id/withdraw-audit', sensitive, wrap(async (req, res) => {
    const user = await userOf(req, res);
    if (!user) return;
    const on = !!req.body?.on;
    await game.setUserWithdrawAudit(user.id, on, req.admin.username);
    await audit(req, on ? 'withdraw_audit_on' : 'withdraw_audit_off', `user:${user.id}`, { username: user.username });
    res.json({ ok: true, on });
  }));

  /** 用户的登录 IP，和用过同样 IP 的其他账号 */
  app.get('/api/users/:id/ips', authMw, wrap(async (req, res) => {
    const user = await userOf(req, res);
    if (!user) return;
    res.json(await db.userIps(user.id));
  }));

  // ---------- 风控 / 报表 ----------

  /** 互刷嫌疑：最近 days 天同桌局数 ≥ minRounds、净流向 ≥ minFlow 的玩家对 */
  app.get('/api/risk/pairs', authMw, wrap(async (req, res) => {
    const days = [1, 7, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
    const minRounds = Math.max(1, Math.min(10000, Number(req.query.minRounds) || 10));
    const minFlow = Math.max(0, Number(req.query.minFlow) || 0);
    res.json(await db.riskPairs({ days, minRounds, minFlow, uid: uidOf(req.query.uid) }));
  }));

  /** 平台收益：每天的服务费、其他类庄家盈亏、小喇叭、赠送、返佣、提现手续费 */
  app.get('/api/revenue', authMw, wrap(async (req, res) => {
    res.json({ days: await db.revenue(Number(req.query.days) || 30) });
  }));

  // ---------- 财务 ----------

  app.get('/api/deposits', authMw, wrap(async (req, res) => {
    const status = ['credited', 'unhandled', 'ignored'].includes(req.query.status) ? req.query.status : '';
    res.json(await db.listDeposits({ status, uid: uidOf(req.query.uid), ...pageOf(req) }));
  }));

  app.get('/api/withdrawals', authMw, wrap(async (req, res) => {
    const status = ['audit', 'pending', 'done', 'failed'].includes(req.query.status) ? req.query.status : '';
    res.json(await db.listWithdrawals({ status, uid: uidOf(req.query.uid), ...pageOf(req) }));
  }));

  /** 人工处理未入账的充值：补入账 / 标记为不入账 */
  app.post('/api/deposits/:id/resolve', sensitive, wrap(async (req, res) => {
    const b = req.body || {};
    const action = b.action === 'credit' ? 'credit' : b.action === 'ignore' ? 'ignore' : null;
    if (!action) return res.status(400).json({ error: '未知操作' });
    const body = { action, note: String(b.note || '').slice(0, 200) };
    if (action === 'credit') {
      if (b.uid != null && b.uid !== '') body.uid = uidOf(b.uid) ?? -1;
      if (b.usdt != null && b.usdt !== '') body.usdt = String(b.usdt).trim().slice(0, 40);
    }
    const r = await game.resolveDeposit(req.params.id, body, req.admin.username);
    await audit(req, action === 'credit' ? 'deposit_credit' : 'deposit_ignore', `deposit:${Number(req.params.id)}`, { ...body, uid: r.deposit?.uid ?? body.uid });
    res.json(r);
  }));

  /** 提现审核规则 */
  app.get('/api/chains', authMw, wrap(async (_req, res) => res.json(await game.chains())));
  app.post('/api/chains', sensitive, wrap(async (req, res) => {
    const before = (await game.chains()).chains;
    const r = await game.setChains(req.body?.chains, req.admin.username);
    await audit(req, 'chains_set', 'chains', { before, after: r.chains });
    res.json(r);
  }));

  app.get('/api/withdraw-fees', authMw, wrap(async (_req, res) => res.json(await game.withdrawFees())));
  app.post('/api/withdraw-fees', sensitive, wrap(async (req, res) => {
    const { fees: before } = await game.withdrawFees();
    const r = await game.setWithdrawFees(req.body?.fees, req.admin.username);
    await audit(req, 'withdraw_fee_set', 'withdraw', { before, after: r.fees });
    res.json(r);
  }));

  app.get('/api/withdraw-audit', authMw, wrap(async (_req, res) => res.json(await game.withdrawAudit())));
  app.post('/api/withdraw-audit', sensitive, wrap(async (req, res) => {
    const before = (await game.withdrawAudit()).rules;
    const r = await game.setWithdrawAudit(req.body?.rules, req.admin.username);
    await audit(req, 'withdraw_audit_set', 'withdraw-audit', { before, after: r.rules });
    res.json(r);
  }));

  /** 提现审核：通过（提交出款）/ 拒绝（退回余额） */
  app.post('/api/withdrawals/:rid/approve', sensitive, wrap(async (req, res) => {
    const r = await game.approveWithdrawal(req.params.rid, req.admin.username);
    await audit(req, 'withdraw_approve', `withdrawal:${req.params.rid}`, { units: r.withdrawal?.units, to: r.withdrawal?.to });
    res.json(r);
  }));
  app.post('/api/withdrawals/:rid/reject', sensitive, wrap(async (req, res) => {
    const reason = String(req.body?.reason || '').trim().slice(0, 100);
    if (!reason) return res.status(400).json({ error: '请填写拒绝原因（会告诉玩家）' });
    const r = await game.rejectWithdrawal(req.params.rid, reason, req.admin.username);
    await audit(req, 'withdraw_reject', `withdrawal:${req.params.rid}`, { reason, units: r.withdrawal?.units });
    res.json(r);
  }));

  // ---------- 公告 / 小喇叭 ----------

  app.get('/api/announcements', authMw, wrap(async (_req, res) => {
    res.json(await game.announcements());
  }));

  /** 公告内容的基本检查（游戏服务还会再查一遍） */
  const annBody = (req) => ({
    text: String(req.body?.text || '').trim(),
    level: req.body?.level === 'warn' ? 'warn' : 'info',
  });

  app.post('/api/announcements', sensitive, wrap(async (req, res) => {
    const { text, level } = annBody(req);
    if (!text) return res.status(400).json({ error: '请填写公告内容' });
    const r = await game.addAnnouncement(text, level, req.admin.username);
    await audit(req, 'announce', `announcement:${r.announcement.id}`, { text, level });
    res.json(r);
  }));

  app.post('/api/announcements/:id', sensitive, wrap(async (req, res) => {
    const { text, level } = annBody(req);
    if (!text) return res.status(400).json({ error: '请填写公告内容' });
    const r = await game.updateAnnouncement(req.params.id, text, level, req.admin.username);
    await audit(req, 'announce_edit', `announcement:${req.params.id}`, { text, level });
    res.json(r);
  }));

  app.post('/api/announcements/:id/delete', sensitive, wrap(async (req, res) => {
    const r = await game.removeAnnouncement(req.params.id, req.admin.username);
    await audit(req, 'announce_off', `announcement:${req.params.id}`);
    res.json(r);
  }));

  app.get('/api/horns', authMw, wrap(async (_req, res) => {
    res.json(await game.horns());
  }));

  /** 撤回违规的小喇叭（不退趣豆）。删内容不算敏感操作，不用验证码，方便及时处理 */
  app.post('/api/horns/:id/delete', authMw, wrap(async (req, res) => {
    const h = (await game.horns()).list.find((x) => x.id === req.params.id);
    const r = await game.removeHorn(req.params.id, req.admin.username);
    await audit(req, 'horn_remove', h ? `user:${h.uid}` : `horn:${req.params.id}`, h ? { username: h.name, text: h.text } : null);
    res.json(r);
  }));

  app.get('/api/horn-words', authMw, wrap(async (_req, res) => {
    res.json(await game.hornWords());
  }));

  app.post('/api/horn-words', sensitive, wrap(async (req, res) => {
    const words = Array.isArray(req.body?.words) ? req.body.words.map(String) : String(req.body?.words || '');
    const r = await game.setHornWords(words, req.admin.username);
    await audit(req, 'horn_words', 'horn-words', { count: r.custom.length });
    res.json(r);
  }));

  /** 禁言和撤回一样属于内容管理，不用验证码，方便及时处理 */
  app.post('/api/users/:id/horn-mute', authMw, wrap(async (req, res) => {
    const user = await userOf(req, res);
    if (!user) return;
    const days = req.body?.days ?? null;
    const reason = String(req.body?.reason || '').trim().slice(0, 50);
    const r = await game.hornMute(user.id, days, reason, req.admin.username);
    await audit(req, days == null ? 'horn_unmute' : 'horn_mute', `user:${user.id}`, { username: user.username, days, reason });
    res.json(r);
  }));

  // ---------- 客服工单（列表、详情直接读库；回复、结束经游戏服务 /internal，见 poker-server/src/tickets.js） ----------

  app.get('/api/tickets', authMw, wrap(async (req, res) => {
    const status = ['open', 'replied', 'closed', 'all'].includes(req.query.status) ? req.query.status : 'open';
    res.json(await db.listTickets({ status, uid: uidOf(req.query.uid), ...pageOf(req) }));
  }));

  /** 没结束的工单数（菜单角标） */
  app.get('/api/tickets/counts', authMw, wrap(async (_req, res) => res.json(await db.ticketCounts())));

  app.get('/api/tickets/:id', authMw, wrap(async (req, res) => {
    const t = await db.ticket(req.params.id);
    if (!t) return res.status(404).json({ error: '工单不存在' });
    res.json(t);
  }));

  /** 回复工单 { text, close }：回复属于日常客服工作，不要求验证码 */
  app.post('/api/tickets/:id/reply', authMw, wrap(async (req, res) => {
    const text = String(req.body?.text || '');
    const r = await game.replyTicket(req.params.id, text, !!req.body?.close, req.admin.username);
    await audit(req, req.body?.close ? 'ticket_reply_close' : 'ticket_reply', `user:${r.ticket.uid}`, { ticket: String(r.ticket.id), title: r.ticket.title, text: text.slice(0, 200) });
    res.json(r);
  }));

  app.post('/api/tickets/:id/close', authMw, wrap(async (req, res) => {
    const r = await game.closeTicket(req.params.id, req.admin.username);
    await audit(req, 'ticket_close', `user:${r.ticket.uid}`, { ticket: String(r.ticket.id), title: r.ticket.title });
    res.json(r);
  }));

  // ---------- 操作日志 / 管理员 ----------

  app.get('/api/logs', authMw, wrap(async (req, res) => {
    res.json(await db.listLogs({
      admin: String(req.query.admin || '').slice(0, 32),
      action: String(req.query.action || '').slice(0, 32),
      target: String(req.query.target || '').slice(0, 64),
      ...pageOf(req, 50),
    }));
  }));

  // 错误日志（参考 gwallet）：游戏服务的通过 /internal/logs 取，后台自己的直接读 logDir。
  // 日志里有玩家 id、IP、提现单号等运营信息，所以算敏感操作（要验证码），查看第 1 页时记操作日志
  const LOG_SRC = ['game', 'admin'];
  const srcOf = (req) => (LOG_SRC.includes(req.query.src) ? req.query.src : 'game');
  app.get('/api/errlogs/dates', sensitive, wrap(async (req, res) => {
    res.json(srcOf(req) === 'game' ? await game.logDates() : { dates: listDates(logDir) });
  }));
  app.get('/api/errlogs', sensitive, wrap(async (req, res) => {
    const src = srcOf(req);
    const opts = {
      date: String(req.query.date || ''),
      level: String(req.query.level || ''),
      q: String(req.query.q || '').slice(0, 200),
      page: Math.max(1, Number(req.query.page) || 1),
      size: 20,
    };
    let data;
    if (src === 'game') data = await game.logs(opts);
    else {
      try { data = queryErrors(logDir, opts); } catch (e) {
        if (e.status === 400) return res.status(400).json({ error: e.message });
        throw e;
      }
    }
    if (opts.page === 1) await audit(req, 'errlogs_view', `errlogs:${src}`, { date: opts.date, level: opts.level || undefined, q: opts.q || undefined });
    res.json(data);
  }));

  app.get('/api/admins', authMw, wrap(async (_req, res) => {
    res.json({ admins: await db.listAdmins() });
  }));

  app.post('/api/admins', sensitive, wrap(async (req, res) => {
    const username = String(req.body?.username || '').trim();
    const pw = String(req.body?.password || '');
    if (!ADMIN_NAME_RE.test(username)) return res.status(400).json({ error: '用户名：字母、数字、下划线，3-32 位' });
    if (pw.length < PWD_MIN || pw.length > PWD_MAX) return res.status(400).json({ error: `密码 ${PWD_MIN}-${PWD_MAX} 位` });
    const id = await db.createAdmin(username, pw);
    await audit(req, 'admin_create', `admin:${id}`, { username });
    res.json({ ok: true, id });
  }));

  app.post('/api/admins/:id/disable', sensitive, wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (id === Number(req.admin.id)) return res.status(400).json({ error: '不能停用自己' });
    const a = Number.isSafeInteger(id) ? await db.getAdmin(id) : null;
    if (!a) return res.status(404).json({ error: '管理员不存在' });
    const disabled = !!req.body?.disabled;
    await db.setAdminDisabled(id, disabled);
    await audit(req, disabled ? 'admin_disable' : 'admin_enable', `admin:${id}`, { username: a.username });
    res.json({ ok: true });
  }));

  app.post('/api/admins/:id/totp/reset', sensitive, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const a = Number.isSafeInteger(id) ? await db.getAdmin(id) : null;
    if (!a) return res.status(404).json({ error: '管理员不存在' });
    await db.setAdminTotp(id, null);
    for (const [k] of sudo) if (verifyToken(k, secret, now())?.aid === id) sudo.delete(k);
    await audit(req, 'totp_reset', `admin:${id}`, { username: a.username });
    res.json({ ok: true, self: id === Number(req.admin.id) });
  }));

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.use('/api', (_req, res) => res.status(404).json({ error: '接口不存在' }));

  // 生产环境：托管前端构建产物，其他路径都返回 index.html（前端路由）
  if (webDist && fs.existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get(/^\/(?!api).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
  }
  return app;
}
