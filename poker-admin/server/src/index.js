/**
 * @file 管理后台服务入口
 *
 * 环境变量（可以写在 poker-admin/server/.env 里，见 .env.example；真实环境变量优先）：
 *   PORT              监听端口，默认 4100
 *   ADMIN_HOST        监听地址，默认本机回环 127.0.0.1 和 ::1（只有本机能访问，通过 SSH 隧道 / VPN / 内网反向代理用）；
 *                     确实要让局域网直接访问时设成内网 IP 或 0.0.0.0（再用防火墙限制来源）
 *   MYSQL_HOST / MYSQL_PORT / MYSQL_USER / MYSQL_PASSWORD / MYSQL_DATABASE / MYSQL_SSL / MYSQL_SSL_CA
 *                     和游戏服务同一个库（默认 quwan），必填
 *   GAME_SERVER_URL   游戏服务内部接口地址（INTERNAL_PORT），默认 http://127.0.0.1:4010
 *   INTERNAL_API_KEY  游戏服务内部接口的密钥，和 poker-server 配置同一个值
 *   ADMIN_SECRET      后台登录令牌的签名密钥；不设则自动生成并保存在 data/secret.key
 */
import './env.js'; // 必须第一个
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { AdminDB, mysqlConfigFromEnv } from './db.js';
import { createGameApi } from './game-api.js';
import { createApp } from './app.js';
import { configureLogger, logger, flushLogs } from '../../../shared/logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4100);
/** 没设 ADMIN_HOST 时监听本机的两个回环地址（127.0.0.1 和 ::1，浏览器打开 localhost 可能走 IPv6） */
const HOSTS = process.env.ADMIN_HOST ? [process.env.ADMIN_HOST] : ['127.0.0.1', '::1'];
const DATA_DIR = path.join(__dirname, '..', 'data');
/** 日志：控制台 + 每天一个 JSON 文件（poker-admin/server/logs/，LOG_DIR=off 不写文件），默认保留 90 天 */
const LOG_DIR = process.env.LOG_DIR === 'off' ? null : process.env.LOG_DIR || path.join(__dirname, '..', 'logs');
configureLogger({ level: process.env.LOG_LEVEL || 'info', dir: LOG_DIR, keepDays: Number(process.env.LOG_KEEP_DAYS) || 90 });
const log = logger('admin');
const WEB_DIST = path.join(__dirname, '..', '..', 'web', 'dist');

/** 令牌密钥：优先环境变量，否则生成一个保存在 data/secret.key（重启后已登录的管理员不掉线） */
function loadSecret() {
  if (process.env.ADMIN_SECRET) return process.env.ADMIN_SECRET;
  const f = path.join(DATA_DIR, 'secret.key');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return fs.readFileSync(f, 'utf8').trim();
}

const cfg = mysqlConfigFromEnv();
if (!cfg) {
  log.error('❌ 没有配置 MySQL：请在 poker-admin/server/.env 里设置 MYSQL_HOST 等（参考 .env.example）');
  await flushLogs();
  process.exit(1);
}
let db;
try {
  db = await AdminDB.open(cfg);
} catch (e) {
  log.error(`❌ 连接 MySQL 失败（${cfg.user}@${cfg.host}:${cfg.port}/${cfg.database}）：${e.message}`);
  await flushLogs();
  process.exit(1);
}

const gameUrl = process.env.GAME_SERVER_URL || 'http://127.0.0.1:4010';
const game = createGameApi({ baseUrl: gameUrl, key: process.env.INTERNAL_API_KEY });
const app = createApp({ db, game, secret: loadSecret(), webDist: WEB_DIST, trustProxy: process.env.TRUST_PROXY === '1', logDir: LOG_DIR });

let started = false;
for (const host of HOSTS) {
  const server = app.listen(PORT, host, async () => {
    log.info(`🛠️  管理后台已启动: http://${host.includes(':') ? `[${host}]` : host}:${PORT}${process.env.ADMIN_HOST ? '' : '（只有本机能访问，见 ADMIN_HOST）'}`);
    if (started) return;
    started = true;
    log.info(`🗄️  数据库：MySQL ${cfg.host}:${cfg.port}/${cfg.database}`);
    log.info(`🎮 游戏服务：${gameUrl}${process.env.INTERNAL_API_KEY ? '' : '（⚠ 没设置 INTERNAL_API_KEY，在线状态和封禁不可用）'}`);
    if (!(await db.countAdmins())) log.warn('⚠ 还没有管理员账号，请运行：npm run admin:create');
  });
  // 本机没有 IPv6 时 ::1 监听失败，有 127.0.0.1 就够了
  server.on('error', (e) => {
    if (host === '::1' && !process.env.ADMIN_HOST) log.warn(`监听 [::1]:${PORT} 失败（${e.code}），只用 127.0.0.1`);
    else { log.error(`监听 ${host}:${PORT} 失败`, e); flushLogs().finally(() => process.exit(1)); }
  });
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    log.info(`收到 ${sig}，退出`);
    await db.close().catch(() => {});
    await flushLogs();
    process.exit(0);
  });
}
