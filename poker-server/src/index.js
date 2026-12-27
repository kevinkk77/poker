/**
 * @file 服务入口
 *
 * 一个 Node 进程同时提供：
 *   1. HTTP API（Express）：注册、登录、个人信息、每日打卡、排行榜
 *   2. 实时通信（Socket.IO）：大厅数据、入座、出牌、聊天等
 *   3. 生产环境下托管前端构建产物（poker-client/dist），单端口即可访问整个网站
 *
 * 环境变量（也可以写在 poker-server/.env 里，见 .env.example；真实环境变量优先）：
 *   PORT        监听端口，默认 4000
 *   DATA_DIR    数据目录（自动生成的令牌密钥 secret.key），默认 poker-server/data
 *   MYSQL_HOST / MYSQL_PORT / MYSQL_USER / MYSQL_PASSWORD / MYSQL_DATABASE
 *               必填（只支持 MySQL，没配置会拒绝启动）。库名默认 quwan；启动时自动建库、执行迁移。
 *               老版本的 DATA_DIR/db.json 可以用 npm run db:init 导入
 *   JWT_SECRET  令牌签名密钥；不设置则自动生成并保存在 DATA_DIR/secret.key
 *   INTERNAL_API_KEY  内部接口密钥（给 poker-admin 后台服务调用 /internal）；不设置则内部接口关闭
 *   INTERNAL_PORT / INTERNAL_HOST  内部接口单独监听的端口和地址（默认 4010、127.0.0.1，不对外）
 *   GWALLET_URL / GWALLET_APP_ID / GWALLET_APP_SECRET
 *               USDT 充值、提现（gwallet）。三个都设置才开启；推送地址请让 gwallet 配成
 *               https://<本站域名>/api/gwallet/notify
 *   LOG_LEVEL   日志级别 debug / info / warn / error，默认 info
 *   LOG_DIR     日志文件目录，默认 poker-server/logs；设成 off 只输出到控制台（pm2 日志）
 *   LOG_KEEP_DAYS  日志文件保留天数，默认 30
 *   HISTORY_KEEP_DAYS  对局战绩（game_history、rounds 表）保留天数，默认 180；0 表示不删
 *   CHAT_KEEP_DAYS / SYS_MSG_KEEP_DAYS  私信、系统消息保留天数，默认 180 / 365；0 表示不删
 */
import './env.js'; // 必须第一个：先加载 poker-server/.env
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { Server } from 'socket.io';
import { MySqlDB, mysqlConfigFromEnv } from './mysql-db.js';
import { hashPassword, verifyPassword, signToken, verifyToken, tokenCurrent, newSession, USERNAME_RE } from './auth.js';
import { Lobby, GAMES, HISTORY_MAX } from './lobby.js';
import { renderIndex, robotsTxt, sitemapXml, indexable } from './seo.js';
import { createInternalRouter } from './internal-api.js';
import { Notifier } from './notify.js';
import { SocialService } from './social.js';
import { TicketService } from './tickets.js';
import { LedgerService } from './ledger.js';
import { createGwallet, verifyNotify } from './gwallet.js';
import { RechargeService } from './recharge.js';
import { WithdrawService } from './withdraw.js';
import { checkin, claimTask } from './checkin.js';
import { registerNickname, updateProfile } from './profile.js';
import { passwordProblem } from '../../shared/password.js';
import { createMailer } from './mailer.js';
import { EmailService } from './email-auth.js';
import { ReferralService } from './referral.js';
import { NoticeService } from './notices.js';
import { vipTitle } from '../../shared/vip.js';
import { BEANS_PER_USDT, usdtToUnits, formatUsdt } from '../../shared/currency.js';
import { configureLogger, logger, flushLogs } from './logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const CLIENT_DIST = path.join(__dirname, '..', '..', 'poker-client', 'dist');
const START_COINS = 1000; // 注册赠送的趣豆：计入 bonus（赠送部分），只能在游戏里玩，不能换回 USDT 提现

// 日志：控制台（pm2 收集）+ LOG_DIR 下按天切分的 JSON 文件（说明见 logger.js）
const LOG_DIR = process.env.LOG_DIR === 'off' ? null : process.env.LOG_DIR || path.join(__dirname, '..', 'logs');
configureLogger({ level: process.env.LOG_LEVEL || 'info', dir: LOG_DIR, keepDays: Number(process.env.LOG_KEEP_DAYS) || 30 });
const log = logger('server');
const httpLog = logger('http');
const sockLog = logger('socket');
process.on('uncaughtException', (e) => {
  log.error('未捕获的异常，进程退出', e);
  flushLogs().finally(() => process.exit(1));
});
process.on('unhandledRejection', (e) => log.error('未处理的 Promise 拒绝', e instanceof Error ? e : { reason: String(e) }));

/**
 * 读取令牌签名密钥：优先使用环境变量；否则在数据目录生成一个随机密钥并保存，
 * 这样服务重启后已登录用户的令牌仍然有效。
 */
function loadSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  const f = path.join(DATA_DIR, 'secret.key');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'));
  return fs.readFileSync(f, 'utf8').trim();
}
const SECRET = loadSecret();
/** 数据库：配置了 MySQL 就用 MySQL，否则用 JSON 文件。两者方法签名一样 */
const MYSQL = mysqlConfigFromEnv();
if (!MYSQL) {
  log.error('❌ 没有配置 MySQL：请在 poker-server/.env 里设置 MYSQL_HOST、MYSQL_USER、MYSQL_PASSWORD（参考 .env.example；npm run db:create-user 可以一键建库建账号）');
  await flushLogs();
  process.exit(1);
}
let db;
try {
  db = await MySqlDB.open(MYSQL, { log: (m) => logger('migrate').info(m) }); // 自动执行还没执行的迁移
} catch (e) {
  log.error(`❌ 连接 MySQL 失败（${MYSQL.user}@${MYSQL.host}:${MYSQL.port}/${MYSQL.database}）`, e);
  await flushLogs();
  process.exit(1);
}
log.info(`🗄️  数据库：MySQL ${MYSQL.host}:${MYSQL.port}/${MYSQL.database}（${db.userCount()} 个用户）`);

const app = express();
/** 前面有 nginx 等反向代理时设 TRUST_PROXY=1，按 X-Forwarded-For 取玩家 IP；直连时不能信这个头（玩家可以伪造） */
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
if (TRUST_PROXY) app.set('trust proxy', true);
/** 去掉 IPv4 映射前缀（::ffff:1.2.3.4 → 1.2.3.4） */
const cleanIp = (ip) => String(ip || '').replace(/^::ffff:/, '').slice(0, 45) || null;
const reqIp = (req) => cleanIp(req.ip);
const sockIp = (socket) => cleanIp((TRUST_PROXY && socket.handshake.headers['x-forwarded-for']?.split(',')[0].trim()) || socket.handshake.address);
/** 最近记过的 IP：uid → {ip, at}；同一 IP 10 分钟内只记一次 */
const ipSeen = new Map();
/** 记玩家 IP（注册、登录、连上游戏服务时）：写 user_ips 表，IP 变了更新用户的 lastIp（后台查同 IP 账号用） */
function seeIp(uid, ip) {
  if (!ip) return;
  const now = Date.now();
  const last = ipSeen.get(uid);
  if (last && last.ip === ip && now - last.at < 600e3) return;
  ipSeen.set(uid, { ip, at: now });
  db.addIp(uid, ip, now);
  if (db.getUser(uid)?.lastIp !== ip) db.updateUser(uid, { lastIp: ip });
}
const server = http.createServer(app);
// perMessageDeflate：超过 1KB 的消息压缩发送（牌桌状态、桌子列表这类 JSON 压缩率很高）
const io = new Server(server, { cors: { origin: true, credentials: true }, perMessageDeflate: { threshold: 1024 } });

// 大厅通过 Socket.IO 的房间推送数据：
//   'user:<id>' 房间 —— 该用户的所有连接（多开页面都能收到）
//   'lobby'     房间 —— 正在看大厅的连接（大厅概况 lobby:state）
//   'lobby:<游戏>' 房间 —— 大厅里正在看这个游戏桌子列表的连接（lobby:tables，见 lobby:watch）
const lobby = new Lobby({
  db,
  // 每种游戏启动时的桌数（默认 30）和按需加桌的上限（默认 500）
  maxTables: Number(process.env.MAX_TABLES_PER_GAME) || 500,
  emitToUser: (uid, ev, data) => io.to(`user:${uid}`).emit(ev, data),
  emitToLobby: (ev, data, room = 'lobby') => io.to(room).emit(ev, data),
});

/** USDT 充值：没配置 gwallet 时 gw 为 null，充值面板显示“暂未开放” */
const { GWALLET_URL, GWALLET_APP_ID, GWALLET_APP_SECRET } = process.env;
const gw = GWALLET_URL && GWALLET_APP_ID && GWALLET_APP_SECRET
  ? createGwallet({ baseUrl: GWALLET_URL, appId: GWALLET_APP_ID, appSecret: GWALLET_APP_SECRET })
  : null;
const mailer = createMailer();
// 消息中心：系统消息、好友、私信（私信的敏感词和小喇叭共用后台词表）
const social = new SocialService({ db, lobby, extraWords: () => notices.hornWords() });
const tickets = new TicketService({ db, lobby, social }); // 客服工单（每人同时最多一个没结束的）
const ledger = new LedgerService({ db });
// 通知（充值提现、账号安全、封禁、返佣）：站内系统消息；NOTIFY_EMAIL=1 时同时发邮件（默认不发）
const notifier = new Notifier({ db, mailer, social, email: process.env.NOTIFY_EMAIL === '1' });
const referral = new ReferralService({ db, lobby, notifier });
const recharge = new RechargeService({ db, lobby, gw, referral, notifier });
recharge.initBonus(); // 老用户补 bonus 字段（只做一次，只在启动时扫一遍用户）
recharge.initVip(); // VIP 上线前的充值补进累计充值（只做一次）
lobby.refundHeld(); // 上次崩溃没退的押桌趣豆（德州筹码、本局已扣的）退回钱包
lobby.recheckVip(); // 按当前门槛重算 VIP（调过门槛后已够格的直接升级）
await recharge.initLedger(); // 把流水上线前的兑换、返佣补进 coin_log / usdt_log（只做一次）
const withdraw = new WithdrawService({ db, lobby, gw, notifier });
const mail = new EmailService({ db, mailer, notifier }); // 绑定邮箱、忘记密码
const notices = new NoticeService({ db, lobby, emit: (ev, data) => io.emit(ev, data) }); // 系统公告、小喇叭
lobby.broadcast = (ev, data) => io.emit(ev, data); // 星钻以上进大厅的全服广播
// VIP 升级：站内系统消息 + 推一个 vip:up 事件（客户端放庆祝特效）
lobby.onVipUp = (uid, from, to, gift) => {
  social.system(uid, 'vip', `恭喜升级到 VIP${to} ${vipTitle(to)}`, `你的累计游戏流水和充值达到了 VIP${to}（${vipTitle(to)}）的要求，等级标识已更新。${gift ? `升级礼包 ${gift} 趣豆已到账（赠送的趣豆不能换回 USDT）。` : ''}到个人中心“VIP”页可以查看等级权益和升级进度。`);
  lobby.emitToUser(uid, 'vip:up', { from, to, gift });
};

app.use(cors());

/**
 * 访问日志：/api 和 /internal 的每个请求一条（静态文件不记）。
 * 记下用户、状态码、耗时、IP；失败时带上返回给前端的错误信息，登录 / 注册 / 找回密码带上用户名，
 * 返回里有 amount（打卡、任务、兑换、提现）也记下。GET 记 debug（轮询多），其余记 info，5xx 记 error。
 */
function accessLog(req, res, next) {
  if (!/^\/(api|internal)\//.test(req.path)) return next();
  const start = process.hrtime.bigint();
  const json = res.json.bind(res);
  res.json = (body) => { res.locals.body = body; return json(body); };
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const body = res.locals.body || {};
    const fields = {
      uid: req.user?.id ?? body.user?.id,
      status: res.statusCode,
      ms: Math.round(ms),
      ip: req.ip,
      user: req.path.startsWith('/api/auth/') ? String(req.body?.username || '').slice(0, 40) || undefined : undefined,
      amount: typeof body.amount === 'number' ? body.amount : undefined,
      error: body.error,
    };
    const msg = `${req.method} ${req.path}`;
    if (res.statusCode >= 500) httpLog.error(msg, fields);
    else if (req.method === 'GET' && res.statusCode < 400) httpLog.debug(msg, fields);
    else httpLog.info(msg, fields);
  });
  next();
}
app.use(accessLog);

/**
 * gwallet 推送（充值确认、提现结果）。要用原始 body 验签，所以放在 express.json 之前，自己按文本读取。
 * 验签通过、处理完（或已处理过）返回 200；否则返回非 2xx，gwallet 会重试。
 */
app.post('/api/gwallet/notify', express.text({ type: '*/*', limit: '64kb' }), async (req, res) => {
  if (!gw) return res.status(404).end();
  const rawBody = typeof req.body === 'string' ? req.body : '';
  const ok = verifyNotify({
    appId: gw.appId, secret: gw.appSecret, header: (h) => req.get(h), pathAndQuery: req.originalUrl, rawBody,
  });
  if (!ok) return res.status(401).end();
  let e;
  try { e = JSON.parse(rawBody); } catch { return res.status(400).end(); }
  try {
    if (e.event === 'deposit.confirmed') await recharge.credit(e);
    else if (String(e.event || '').startsWith('withdrawal.')) await withdraw.notify(e);
    res.status(200).send('ok');
  } catch (err) {
    logger('gwallet').error('处理推送失败', { event: e?.event, err });
    res.status(500).end();
  }
});

app.use(express.json({ limit: '16kb' })); // 限制请求体大小，防止恶意大包

// ======================================================================
// HTTP API
// ======================================================================

/** 每个 key（如 “login:IP”）最近一分钟的请求时间戳，用于简单限流 */
const attempts = new Map();

/**
 * 简单的频率限制：同一 key 一分钟内超过 20 次返回 true。
 * 用于防止暴力破解密码和恶意批量注册。
 */
function rateLimited(key) {
  const now = Date.now();
  const list = (attempts.get(key) || []).filter((t) => now - t < 60_000);
  list.push(now);
  attempts.set(key, list);
  return list.length > 20;
}

/**
 * 登录校验中间件：从请求头 “Authorization: Bearer <token>” 取令牌并验证，
 * 通过后把用户对象放到 req.user。
 */
function authMiddleware(req, res, next) {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  const payload = verifyToken(token, SECRET);
  const user = payload && db.getUser(payload.uid);
  if (!user || !tokenCurrent(payload, user)) return res.status(401).json({ error: '请先登录' });
  if (user.banned) return res.status(403).json({ error: '账号已被封禁' });
  req.user = user;
  next();
}

/** 给用户签发登录令牌（带上密码版本 pwdVer 和当前会话 sess：改密码、在别的设备登录后旧令牌失效） */
const issueToken = (user) => signToken({ uid: user.id, v: user.pwdVer ?? 0, s: user.sess }, SECRET);

/**
 * 新登录（注册、登录、重设密码）：换一个新会话，返回新会话的令牌；同一账号在其他设备上的连接立刻踢下线，
 * 先发 'kicked' 告诉它原因（前端弹“账号已在其他设备登录”并退出），旧令牌之后也用不了了。
 */
function startSession(uid) {
  const user = db.updateUser(uid, { sess: newSession() });
  io.in(`user:${uid}`).fetchSockets().then((socks) => {
    for (const sock of socks) {
      if (sock.data.sess === user.sess) continue;
      sock.emit('kicked', { reason: 'elsewhere' });
      sock.disconnect(true);
    }
  }).catch((err) => log.error('踢掉旧登录失败', { uid, err }));
  return issueToken(user);
}

/** 注册：校验用户名与密码格式，创建用户并直接返回登录令牌；填了推荐码（ref）就绑定推荐人（邮箱注册后在个人中心绑定） */
app.post('/api/auth/register', (req, res) => {
  const { username, password, nickname, ref } = req.body || {};
  if (rateLimited(`reg:${req.ip}`)) return res.status(429).json({ error: '操作太频繁，请稍后再试' });
  if (!USERNAME_RE.test(username || '')) return res.status(400).json({ error: '用户名需为 3-20 位字母、数字或下划线' });
  const pwBad = passwordProblem(password, username); // 至少 8 位，不能等于用户名、不能是常见弱密码
  if (pwBad) return res.status(400).json({ error: pwBad });
  if (db.findByUsername(username)) return res.status(409).json({ error: '用户名已被注册' });
  const nick = registerNickname(nickname, username); // 昵称可以重名，没填就用用户名
  const upline = referral.check(ref);
  if (upline?.error) return res.status(400).json({ error: upline.error });
  const { salt, hash } = hashPassword(password);
  const user = db.createUser({
    username, nickname: nick, salt, hash,
    avatar: Math.floor(Math.random() * 12), // 随机头像（前端有 12 个动物头像）
    coins: 0, bonus: 0, stats: {}, createdAt: Date.now(), regIp: reqIp(req),
    ...(upline ? { referrer: upline.user.id } : {}), // 推荐人（直接上级），注册后不能改
  });
  lobby.giftCoins(user.id, START_COINS, 'register', '注册赠送'); // 加余额、记 bonus、记 coin_log
  seeIp(user.id, reqIp(req));
  res.json({ token: startSession(user.id), user: lobby.publicUser(db.getUser(user.id)) });
});

/** 登录：用户名或密码错误时返回同样的提示，避免泄露“用户名是否存在” */
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  if (rateLimited(`login:${req.ip}`)) return res.status(429).json({ error: '尝试次数过多，请一分钟后再试' });
  const user = db.findByUsername(String(username || ''));
  // 机器人账号没有密码，不能登录
  if (!user || user.bot || !verifyPassword(String(password || ''), user.salt, user.hash)) {
    return res.status(401).json({ error: '用户名或密码错误' });
  }
  if (user.banned) return res.status(403).json({ error: '账号已被封禁，请联系管理员' });
  seeIp(user.id, reqIp(req));
  res.json({ token: startSession(user.id), user: lobby.publicUser(user) });
});

/** 获取当前登录用户信息（前端启动时用保存的令牌恢复登录） */
app.get('/api/me', authMiddleware, (req, res) => res.json({ user: lobby.publicUser(req.user) }));

/** 修改昵称或头像 */
app.patch('/api/me', authMiddleware, (req, res) => {
  // 昵称、头像各自 7 天只能改一次（规则见 profile.js）；昵称可以重名
  const r = updateProfile(db, req.user.id, req.body || {});
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ user: lobby.publicUser(r.user) });
});

/**
 * 修改密码：要先输对原密码。成功后 pwdVer +1，其他设备上的登录全部失效（会被踢下线），
 * 当前设备拿返回的新令牌继续用。
 */
app.post('/api/me/password', authMiddleware, (req, res) => {
  const { oldPassword, newPassword } = req.body || {};
  if (rateLimited(`pwd:${req.user.id}`)) return res.status(429).json({ error: '操作太频繁，请稍后再试' });
  if (!verifyPassword(String(oldPassword || ''), req.user.salt, req.user.hash)) return res.status(400).json({ error: '原密码不正确' });
  const pwBad = passwordProblem(newPassword, req.user.username);
  if (pwBad) return res.status(400).json({ error: `新${pwBad}` });
  if (newPassword === oldPassword) return res.status(400).json({ error: '新密码不能和原密码一样' });
  const { salt, hash } = hashPassword(newPassword);
  const pwdVer = (req.user.pwdVer ?? 0) + 1;
  const user = db.updateUser(req.user.id, { salt, hash, pwdVer });
  kickOldSessions(user);
  notifier.passwordChanged(user.id, 'self');
  res.json({ token: issueToken(user), user: lobby.publicUser(user) });
});

/** 改密码 / 重设密码后：稍等一下再踢掉还在用旧令牌的连接，让当前设备先拿到新令牌、换好连接 */
function kickOldSessions(user) {
  setTimeout(async () => {
    for (const sock of await io.in(`user:${user.id}`).fetchSockets()) {
      if (sock.data.v !== user.pwdVer) sock.disconnect(true);
    }
  }, 1000);
}

/** 绑定 / 更换邮箱，第一步：发验证码到新邮箱 */
app.post('/api/me/email/code', authMiddleware, async (req, res) => {
  if (rateLimited(`mail:${req.ip}`)) return res.status(429).json({ error: '操作太频繁，请稍后再试' });
  const r = await mail.sendBindCode(req.user.id, req.body?.email);
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ ok: true });
});

/** 绑定 / 更换邮箱，第二步：填验证码 */
app.post('/api/me/email', authMiddleware, (req, res) => {
  const r = mail.bind(req.user.id, req.body?.email, req.body?.code);
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ user: lobby.publicUser(r.user) });
});

/** 忘记密码，第一步：用户名 + 邮箱对得上就发验证码（对不上也返回成功，不泄露账号的邮箱） */
app.post('/api/auth/forgot', async (req, res) => {
  if (rateLimited(`mail:${req.ip}`)) return res.status(429).json({ error: '操作太频繁，请稍后再试' });
  const r = await mail.sendResetCode(req.body?.username, req.body?.email);
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ ok: true });
});

/** 忘记密码，第二步：验证码 + 新密码。成功后其他设备上的登录失效，并直接登录 */
app.post('/api/auth/reset', (req, res) => {
  if (rateLimited(`reset:${req.ip}`)) return res.status(429).json({ error: '尝试次数过多，请一分钟后再试' });
  const { username, email, code, password } = req.body || {};
  const r = mail.reset(username, email, code, password);
  if (r.error) return res.status(400).json({ error: r.error });
  if (r.user.banned) return res.status(403).json({ error: '密码已重设，但账号已被封禁，请联系管理员' });
  kickOldSessions(r.user);
  seeIp(r.user.id, reqIp(req));
  res.json({ token: startSession(r.user.id), user: lobby.publicUser(r.user) });
});

// ---------- 消息中心：系统消息、好友、私信（规则见 social.js） ----------

/** 结果有 error 的回 400，否则原样返回 */
const reply = (res, r) => (r?.error ? res.status(400).json(r) : res.json(r));
/** 异步路由：查库失败回 500（express 4 不会自己接住 rejected 的 Promise） */
const asyncRoute = (fn) => (req, res) => fn(req, res).catch((e) => {
  logger('social').error('消息中心查询失败', e);
  if (!res.headersSent) res.status(500).json({ error: '服务器错误，请稍后再试' });
});

/** 系统消息列表（新的在前，翻页 ?before=id） */
app.get('/api/msg/sys', authMiddleware, asyncRoute(async (req, res) => { res.json(await social.sysList(req.user.id, { before: req.query.before })); }));
/** 系统消息全部已读 */
app.post('/api/msg/sys/read', authMiddleware, (req, res) => { social.sysRead(req.user.id); res.json({ ok: true }); });
/** 按 ID 或用户名找玩家（加好友、发私信） */
app.get('/api/social/find', authMiddleware, (req, res) => reply(res, social.find(req.user.id, req.query.q)));
/** 好友、收到的申请、发出的申请 */
app.get('/api/friends', authMiddleware, (req, res) => res.json(social.friends(req.user.id)));
/** 申请加好友 { uid, text } */
app.post('/api/friends/request', authMiddleware, (req, res) => reply(res, social.requestFriend(req.user.id, req.body?.uid, req.body?.text)));
/** 同意 / 拒绝好友申请、删除好友 { uid } */
app.post('/api/friends/accept', authMiddleware, (req, res) => reply(res, social.acceptFriend(req.user.id, req.body?.uid)));
app.post('/api/friends/reject', authMiddleware, (req, res) => reply(res, social.rejectFriend(req.user.id, req.body?.uid)));
app.post('/api/friends/remove', authMiddleware, (req, res) => reply(res, social.removeFriend(req.user.id, req.body?.uid)));
/** 私信会话列表 */
app.get('/api/chats', authMiddleware, (req, res) => res.json({ list: social.chats(req.user.id) }));
/** 和某人的聊天记录（新的在前，翻页 ?before=id），同时标为已读 */
app.get('/api/chats/:uid', authMiddleware, asyncRoute(async (req, res) => { reply(res, await social.history(req.user.id, req.params.uid, { before: req.query.before })); }));
/** 发私信 { text } */
app.post('/api/chats/:uid', authMiddleware, (req, res) => reply(res, social.send(req.user.id, req.params.uid, req.body?.text)));
/** 会话已读（正开着聊天窗口时收到新消息） */
app.post('/api/chats/:uid/read', authMiddleware, (req, res) => { social.read(req.user.id, Number(req.params.uid)); res.json({ ok: true }); });

// ---------- 客服工单（规则见 tickets.js） ----------

/** 我的工单：{ active 没结束的那个, list 最近 20 个 } */
app.get('/api/tickets', authMiddleware, asyncRoute(async (req, res) => { res.json(await tickets.mine(req.user.id)); }));
/** 工单详情 + 往来消息 */
app.get('/api/tickets/:id', authMiddleware, asyncRoute(async (req, res) => { reply(res, await tickets.detail(req.user.id, req.params.id)); }));
/** 提交工单 { category, title, text }（还有没结束的工单时不能提交） */
app.post('/api/tickets', authMiddleware, (req, res) => reply(res, tickets.create(req.user.id, req.body || {})));
/** 补充 / 回复 { text } */
app.post('/api/tickets/:id/reply', authMiddleware, (req, res) => reply(res, tickets.reply(req.user.id, req.params.id, req.body?.text)));
/** 玩家自己结束（问题已解决） */
app.post('/api/tickets/:id/close', authMiddleware, (req, res) => reply(res, tickets.close(req.user.id, req.params.id)));

/**
 * 历史战绩：最近 100 局（新的在前），可按游戏筛选（筛选后也是该游戏最近 100 局）；附带各游戏的总局数 / 胜局数。
 *   GET /api/me/history?game=holdem
 */
app.get('/api/me/history', authMiddleware, async (req, res) => {
  const game = String(req.query.game || '').slice(0, 16);
  try {
    const list = await db.getHistory(req.user.id, { game: game || undefined, limit: HISTORY_MAX });
    res.json({ list, stats: req.user.stats || {}, max: HISTORY_MAX });
  } catch (e) {
    logger('history').error('查询战绩失败', { uid: req.user.id, err: e });
    res.status(500).json({ error: '查询战绩失败，请稍后再试' });
  }
});

/**
 * 财富页的流水（新的在前，每页 20 条）：
 *   GET /api/me/coins?filter=game|welfare|fee|exchange|horn|admin&page=1  趣豆流水（真人对局输赢 + 其他趣豆变动）
 *   GET /api/me/usdt?filter=deposit|withdraw|commission|exchange&page=1   USDT 流水（充值、提现、返佣、兑换）
 */
for (const [path, fn] of [['/api/me/coins', 'coins'], ['/api/me/usdt', 'usdt']]) {
  app.get(path, authMiddleware, async (req, res) => {
    try {
      res.json(await ledger[fn](req.user.id, { filter: String(req.query.filter || ''), page: LedgerService.page(req.query.page) }));
    } catch (e) {
      logger('ledger').error('查询流水失败', { uid: req.user.id, which: fn, err: e });
      res.status(500).json({ error: '查询流水失败，请稍后再试' });
    }
  });
}

/** 每日打卡：每天（北京时间）一次，连续打卡奖励递增（shared/daily.js），当天不能重复领 */
app.post('/api/checkin', authMiddleware, (req, res) => {
  const r = checkin({ db, lobby }, req.user.id);
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ user: lobby.publicUser(db.getUser(req.user.id)), amount: r.amount, days: r.days, streak: r.streak });
});

/** 领取每日任务奖励 {id}；要先绑定邮箱 */
app.post('/api/tasks/claim', authMiddleware, (req, res) => {
  const r = claimTask({ db, lobby }, req.user.id, String(req.body?.id || ''));
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ user: lobby.publicUser(db.getUser(req.user.id)), amount: r.amount });
});

/** 充值面板：是否开启、兑换比例、各链充值地址、最近充值记录 */
app.get('/api/recharge', authMiddleware, async (req, res) => {
  if (!recharge.enabled) return res.json({ enabled: false });
  if (rateLimited(`recharge:${req.user.id}`)) return res.status(429).json({ error: '操作太频繁，请稍后再试' });
  try {
    res.json({ enabled: true, rate: BEANS_PER_USDT, chains: await recharge.addresses(req.user.id), history: recharge.history(req.user.id) });
  } catch (e) {
    logger('recharge').error('获取充值地址失败', { uid: req.user.id, err: e });
    res.status(502).json({ error: '获取充值地址失败，请稍后再试' });
  }
});

/** 提现页：规则（手续费、限额、可选网络）和最近的提现记录 */
app.get('/api/me/withdrawals', authMiddleware, (req, res) => {
  res.json({ ...withdraw.config(req.user.id), history: withdraw.history(req.user.id) });
});

/**
 * 提现：发邮箱验证码到绑定的邮箱。body { chain, to, usdt } 和提现时一样：先检查这笔提现能不能发起，
 * 邮件里写明网络、地址、数量，验证码只对这一笔有效。没绑定邮箱返回 needEmail: true
 */
app.post('/api/me/withdraw/code', authMiddleware, async (req, res) => {
  if (rateLimited(`mail:${req.ip}`)) return res.status(429).json({ error: '操作太频繁，请稍后再试' });
  if (!req.user.emailVerified || !req.user.email) return res.status(400).json({ error: '提现需要邮箱验证，请先绑定邮箱', needEmail: true });
  const { chain, to, usdt } = req.body || {};
  const units = usdtToUnits(usdt);
  if (units == null) return res.status(400).json({ error: '数量格式不对' });
  const w = withdraw.check(req.user.id, { chain, to, units });
  if (w.error) return res.status(400).json({ error: w.error });
  const r = await mail.sendWithdrawCode(req.user.id, {
    scope: w.scope, chainName: w.chainName, to: w.to, amount: formatUsdt(w.units), fee: formatUsdt(w.fee), net: formatUsdt(w.net),
  });
  if (r.error) return res.status(400).json(r);
  res.json(r);
});

/**
 * USDT 提现：body { chain, to, usdt: "100", password, code }。从 USDT 余额扣 usdt，扣手续费后到账。
 * 要输入登录密码和邮箱验证码（必须先绑定邮箱），防止登录状态被盗用后直接把钱转走。
 * 验证码在其他条件都通过后才校验（verify），金额、地址填错不会用掉验证码。
 */
app.post('/api/me/withdraw', authMiddleware, async (req, res) => {
  if (rateLimited(`withdraw:${req.user.id}`)) return res.status(429).json({ error: '操作太频繁，请稍后再试' });
  const { chain, to, usdt, password } = req.body || {};
  if (!req.user.emailVerified || !req.user.email) return res.status(400).json({ error: '提现需要邮箱验证，请先绑定邮箱', needEmail: true });
  if (!verifyPassword(String(password || ''), req.user.salt, req.user.hash)) return res.status(400).json({ error: '登录密码不正确' });
  const units = usdtToUnits(usdt);
  if (units == null) return res.status(400).json({ error: '数量格式不对' });
  try {
    const r = await withdraw.request(req.user.id, { chain, to, units }, { verify: (w) => mail.checkWithdrawCode(req.user.id, req.body?.code, w.scope) });
    if (r.error) return res.status(400).json(r);
    res.json({ ...r, user: lobby.publicUser(db.getUser(req.user.id)) });
  } catch (e) {
    logger('withdraw').error('提现失败', { uid: req.user.id, err: e });
    res.status(500).json({ error: '提现申请提交失败，请稍后在提现记录里查看' });
  }
});

/** 推荐页：我的推荐码、直接上级、我的团队（直属伙伴、二级伙伴）、返佣流水 */
app.get('/api/me/referral', authMiddleware, (req, res) => res.json(referral.view(req.user.id)));

/**
 * USDT 余额兑换趣豆：body { usdt: "12.5" }（最多 3 位小数，多余的舍去）或 { all: true }（全部兑换）。
 * 不依赖 gwallet 是否开启（已有的余额随时能兑换）。
 */
app.post('/api/me/exchange', authMiddleware, async (req, res) => {
  if (rateLimited(`exchange:${req.user.id}`)) return res.status(429).json({ error: '操作太频繁，请稍后再试' });
  const units = req.body?.all ? (db.getUser(req.user.id)?.usdt || 0) : usdtToUnits(req.body?.usdt);
  if (units == null) return res.status(400).json({ error: '数量格式不对' });
  try {
    const r = await recharge.exchange(req.user.id, units);
    if (r.error) return res.status(400).json(r);
    res.json({ ...r, user: lobby.publicUser(db.getUser(req.user.id)) });
  } catch (e) {
    logger('exchange').error('兑换失败', { uid: req.user.id, err: e });
    res.status(500).json({ error: '兑换失败，请稍后再试' });
  }
});

/**
 * 趣豆兑换回 USDT 余额：body { beans: 2500 }（整数）或 { all: true }（钱包里的全部趣豆）。
 * 1000 趣豆 = 1 USDT；换回的 USDT 和充值的一样可以提现。
 */
app.post('/api/me/exchange/usdt', authMiddleware, async (req, res) => {
  if (rateLimited(`exchange:${req.user.id}`)) return res.status(429).json({ error: '操作太频繁，请稍后再试' });
  const beans = req.body?.all ? (db.getUser(req.user.id)?.coins || 0) : Number(req.body?.beans);
  if (!Number.isSafeInteger(beans)) return res.status(400).json({ error: '数量格式不对，请输入整数' });
  try {
    const r = await recharge.exchangeToUsdt(req.user.id, beans);
    if (r.error) return res.status(400).json(r);
    res.json({ ...r, user: lobby.publicUser(db.getUser(req.user.id)) });
  } catch (e) {
    logger('exchange').error('兑换失败', { uid: req.user.id, err: e });
    res.status(500).json({ error: '兑换失败，请稍后再试' });
  }
});

/**
 * 内部接口：给 poker-admin 后台服务用（封禁、实时在线状态、提现审核……），需要 INTERNAL_API_KEY。
 * 单独监听 INTERNAL_HOST:INTERNAL_PORT（默认 127.0.0.1:4010），不挂在对外的端口上：
 * 外网连不到，密钥泄露了也调不了。后台的 GAME_SERVER_URL 指向这个端口。
 */
const INTERNAL_PORT = Number(process.env.INTERNAL_PORT) || 4010;
const INTERNAL_HOST = process.env.INTERNAL_HOST || '127.0.0.1';
const internalApp = express();
internalApp.use(accessLog);
internalApp.use(express.json({ limit: '64kb' }));
internalApp.use('/internal', createInternalRouter({
  key: process.env.INTERNAL_API_KEY, db, lobby, notices, notifier, withdraw, recharge, tickets, logDir: LOG_DIR,
  kick: (uid) => io.in(`user:${uid}`).disconnectSockets(true),
}));
const internalServer = process.env.INTERNAL_API_KEY ? http.createServer(internalApp) : null;

/** 系统公告（后台发布，最多 10 条）：前端启动时取一次，之后通过 socket 事件 'announcements' 实时更新 */
app.get('/api/announcements', (_req, res) => res.json({ list: notices.announcements() }));

/** 小喇叭：花 200 趣豆全服广播一条消息，每天最多 5 次（规则见 notices.js） */
app.post('/api/me/horn', authMiddleware, (req, res) => {
  if (rateLimited(`horn:${req.user.id}`)) return res.status(429).json({ error: '操作太频繁，请稍后再试' });
  const r = notices.sendHorn(req.user.id, req.body?.text);
  if (r.error) return res.status(400).json({ error: r.error });
  res.json({ ok: true, left: r.left, user: lobby.publicUser(db.getUser(req.user.id)) });
});

/** 游戏列表 */
app.get('/api/games', (_req, res) => res.json({ games: GAMES }));
/** 排行榜：财富榜（按趣豆）、今日赢豆榜、总赢豆榜，各最多 10 人 */
app.get('/api/leaderboard', (_req, res) => res.json(lobby.rankings())); // 缓存 10 秒
/** 健康检查（部署时给负载均衡/监控用） */
app.get('/api/health', (_req, res) => res.json({ ok: true }));

/** 网站根地址（canonical、sitemap 用）：env SITE_URL，没设置就按请求的域名拼 https:// */
const siteOrigin = (req) => (process.env.SITE_URL || `https://${req.get('host')}`).replace(/\/+$/, '');

// 搜索引擎：robots.txt、sitemap.xml（见 seo.js）
app.get('/robots.txt', (req, res) => res.type('text/plain').set('Cache-Control', 'public, max-age=3600').send(robotsTxt(siteOrigin(req))));
app.get('/sitemap.xml', (req, res) => res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(sitemapXml(siteOrigin(req))));

// 生产环境：如果前端已构建，托管静态文件；非 API 路径都返回 index.html，交给前端路由处理
if (fs.existsSync(CLIENT_DIST)) {
  // assets/ 下的文件名带内容哈希，内容变了文件名就变，可以长期缓存
  app.use('/assets', express.static(path.join(CLIENT_DIST, 'assets'), { immutable: true, maxAge: '365d', index: false, fallthrough: false }));
  app.use(express.static(CLIENT_DIST, { index: false, maxAge: '1d' }));
  // index.html 按修改时间缓存在内存里：只改前端的部署不重启服务（换 dist 目录），文件变了要重新读
  let page = { mtime: 0, html: '' };
  const indexHtml = () => {
    const file = path.join(CLIENT_DIST, 'index.html');
    const { mtimeMs } = fs.statSync(file);
    if (mtimeMs !== page.mtime) page = { mtime: mtimeMs, html: fs.readFileSync(file, 'utf8') };
    return page.html;
  };
  app.get(/^\/(?!api|internal|socket\.io).*/, (req, res) => {
    // 只有首页能被收录；按 ?lang= 输出对应语言的标题、简介、hreflang 和静态正文（seo.js）
    if (!indexable(req.path)) res.set('X-Robots-Tag', 'noindex');
    const games = GAMES.filter((g) => !g.hidden && !lobby.isHidden(g.key)).map((g) => g.key);
    res.set('Cache-Control', 'no-cache').type('html')
      .send(renderIndex(indexHtml(), { lang: String(req.query.lang || ''), origin: siteOrigin(req), games }));
  });
}

// ======================================================================
// Socket.IO 实时通信
// ======================================================================

/** 连接鉴权：握手时必须带有效令牌（socket.handshake.auth.token），否则拒绝连接 */
io.use((socket, next) => {
  const payload = verifyToken(socket.handshake.auth?.token, SECRET);
  const user = payload && db.getUser(payload.uid);
  if (!user || user.banned || !tokenCurrent(payload, user)) return next(new Error('UNAUTHORIZED'));
  socket.data.uid = user.id;
  socket.data.v = user.pwdVer ?? 0; // 改密码后据此踢掉旧连接
  socket.data.sess = user.sess; // 在别的设备登录后据此踢掉旧连接
  next();
});

/** 这些事件很频繁，只在 LOG_LEVEL=debug 时记录 */
const NOISY_EVENTS = new Set(['table:action', 'table:chat', 'table:sync', 'lobby:join', 'lobby:leave', 'lobby:watch']);

io.on('connection', (socket) => {
  const uid = socket.data.uid;
  const ip = sockIp(socket);
  sockLog.info('连接', { uid, ip, sid: socket.id });
  seeIp(uid, ip);
  socket.join(`user:${uid}`); // 加入该用户的私人房间
  lobby.connect(uid);
  if (lobby.connections.get(uid) === 1) lobby.announceVipLobby(uid); // 星钻以上进大厅：全服广播（30 分钟内一次）
  socket.emit('me', lobby.publicUser(db.getUser(uid)));

  /**
   * 包装事件处理函数：捕获异常，并把返回值通过 ack 回调发给客户端。
   * 客户端 emit(事件, 参数, 回调) 时，回调会收到 { ok } 或 { error }。
   */
  const handler = (fn) => function onEvent(payload, ack) {
    const ev = this?.ev; // 事件名（on() 注册时绑定，见下面的 on）
    let res;
    try {
      res = fn(payload || {});
    } catch (e) {
      sockLog.error('处理事件出错', { uid, ev, err: e });
      res = { error: '服务器错误' };
    }
    // 入座、离桌、开机器人局等记 info；出牌、聊天、同步太频繁，记 debug
    const fields = { uid, ev, game: payload?.game, table: payload?.tableId, seat: payload?.seat, type: payload?.type, error: res?.error };
    if (NOISY_EVENTS.has(ev)) sockLog.debug(ev, fields);
    else sockLog.info(ev, fields);
    if (typeof ack === 'function') ack(res);
  };
  /** 注册事件，并把事件名告诉 handler（用于日志） */
  const on = (ev, fn) => socket.on(ev, fn.bind({ ev }));

  // 进入大厅：订阅大厅数据，并立即发一份当前快照
  on('lobby:join', handler(() => {
    socket.join('lobby');
    socket.emit('lobby:state', lobby.lobbySummary());
    return { ok: true };
  }));
  on('lobby:leave', handler(() => { socket.leave('lobby'); return { ok: true }; }));
  // 大厅里看某个游戏的桌子列表：只订阅这一个游戏（换游戏时退订上一个），并立即发一份
  on('lobby:watch', handler((p) => {
    const game = typeof p?.game === 'string' && lobby.tables[p.game] ? p.game : null;
    if (socket.data.watch && socket.data.watch !== game) socket.leave(`lobby:${socket.data.watch}`);
    socket.data.watch = game;
    if (!game) return { ok: true };
    socket.join(`lobby:${game}`);
    socket.emit('lobby:tables', { game, tables: lobby.gameTables(game) });
    return { ok: true };
  }));
  on('table:sit', handler((p) => lobby.sit(uid, p.game, p.tableId, p.seat, p.code))); // 入座（好友房要带邀请码 code）
  // 好友房：生成邀请码；顺便带上我的推荐码，邀请链接里的新用户注册时自动绑定推荐关系
  on('table:invite', handler(() => {
    const r = lobby.invite(uid);
    return r.ok ? { ...r, ref: referral.codeOf(uid) } : r;
  }));
  on('table:quick', handler((p) => lobby.quickJoin(uid, p.game, p.tier))); // 快速开始（不带 tier 时按余额自动选场次）
  on('table:leave', handler(() => lobby.leave(uid))); // 离桌
  on('table:ready', handler(() => lobby.ready(uid))); // 准备
  on('table:action', handler((p) => lobby.act(uid, p))); // 游戏操作
  on('table:chat', handler((p) => lobby.chat(uid, p.text))); // 聊天
  on('table:auto', handler((p) => lobby.setAuto(uid, !!p?.on))); // 托管 / 取消托管
  on('table:sync', handler(() => { lobby.sync(uid); return { ok: true }; })); // 重新获取牌桌状态
  on('table:removeBot', handler((p) => lobby.removeBot(uid, p.seat))); // 移除机器人
  on('table:fillBots', handler(() => lobby.fillBots(uid))); // 机器人一次坐满空位并开局（只有自己一个真人时）
  on('table:botGame', handler((p) => lobby.botGame(uid, p.game))); // 人机对战：开一桌自己 + 机器人

  socket.on('disconnect', (reason) => {
    sockLog.info('断开', { uid, sid: socket.id, reason });
    lobby.disconnect(uid);
  });
});

server.listen(PORT, () => {
  log.info(`🎮 游戏服务已启动: http://localhost:${PORT}`, { logDir: LOG_DIR || 'off' });
  if (!internalServer) log.info('🔒 内部接口未开启（未设置 INTERNAL_API_KEY）');
  log.info(gw ? `💰 USDT 充值已开启（gwallet: ${GWALLET_URL}）` : '💰 USDT 充值未开启（未设置 GWALLET_* 环境变量）');
});

internalServer?.listen(INTERNAL_PORT, INTERNAL_HOST, () => {
  log.info(`🔒 内部接口（后台用）: http://${INTERNAL_HOST}:${INTERNAL_PORT}/internal`);
});

// 对账：推送是主要的通知方式，这里每分钟用 afterId 拉一遍充值、查一遍没结束的提现，补上漏掉的推送
if (gw) {
  const syncDeposits = () => recharge.sync()
    .then((n) => n && logger('recharge').info(`对账补入账 ${n} 笔`))
    .catch((e) => logger('recharge').error('对账失败', e))
    .then(() => withdraw.sync())
    .then((n) => n && logger('withdraw').info(`对账更新 ${n} 笔提现结果`))
    .catch((e) => logger('withdraw').error('对账失败', e));
  setTimeout(syncDeposits, 5_000);
  setInterval(syncDeposits, 60_000);
}

// 客服回复后玩家 7 天没回应的工单自动结束
setInterval(() => { try { tickets.sweep(); } catch (e) { logger('ticket').error('自动结束工单失败', e); } }, 60_000).unref();

// 数据保留：战绩和 rounds 保留 HISTORY_KEEP_DAYS 天（默认 180）、私信 CHAT_KEEP_DAYS（默认 180）、系统消息 SYS_MSG_KEEP_DAYS（默认 365），
// 0 = 不删。这几张表按月分区，过期的整个分区 DROP，并提前建好后面几个月的分区（src/partitions.js）。
// 启动 1 分钟后维护一次，之后每 6 小时一次。
const keepDays = (name, def) => Number(process.env[name] ?? def);
const KEEP = { historyDays: keepDays('HISTORY_KEEP_DAYS', 180), chatDays: keepDays('CHAT_KEEP_DAYS', 180), sysDays: keepDays('SYS_MSG_KEEP_DAYS', 365) };
const maintain = () => db.maintain(KEEP)
  .then((r) => r.purged && logger('history').info(`清理了 ${r.purged} 条 ${KEEP.historyDays} 天前的战绩`))
  .catch((e) => logger('partition').error('数据维护失败', e));
setTimeout(maintain, 60_000).unref();
setInterval(maintain, 6 * 3600e3).unref();

// 收到退出信号时，先把内存中的数据写盘 / 写进 MySQL 再退出，避免丢失最近的修改
let exiting = false;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    if (exiting) return;
    exiting = true;
    log.info(`收到 ${sig}，退回牌桌上的趣豆、保存数据后退出`);
    try {
      lobby.shutdown();
    } catch (e) {
      log.error('关服退回押桌趣豆失败（下次启动按 held 补退）', e);
    }
    try {
      await db.close();
    } catch (e) {
      log.error('退出前保存数据失败', e);
    }
    await flushLogs();
    process.exit(0);
  });
}
