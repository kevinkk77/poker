/**
 * @file 日志系统（不依赖第三方库）
 *
 * 用法：
 *   import { logger } from './logger.js';
 *   const log = logger('withdraw');           // 模块名，写进每条日志的 mod 字段
 *   log.info('提交提现', { uid: 3, amount: 100 });
 *   log.error('对账失败', err);               // 第二个参数可以直接是 Error
 *   log.warn('结果不确定', { requestId, err });
 *
 * 输出：
 *   - 控制台（pm2 会收进 ~/.pm2/logs）：`2026-12-04 16:11:35 INFO  [withdraw] 提交提现 uid=3 amount=100`
 *   - 文件（调用 configureLogger({ dir }) 之后）：每天一个文件，一行一条 JSON，方便 grep / jq：
 *       <dir>/app-2026-12-04.log     所有 ≥ level 的日志
 *       <dir>/error-2026-12-04.log   只有 warn、error（出问题先看这个）
 *     例：{"t":"2026-12-04T08:11:35.120Z","level":"info","mod":"withdraw","msg":"提交提现","uid":3,"amount":100}
 *     超过 keepDays 天的旧文件在启动时和每天换文件时自动删除。
 *
 * 字段名不要用 t、level、mod、msg（日志自带的字段），用了会被改名成 _level 这样。
 *
 * 敏感字段一律写成 "***"：字段名是 code、key、hash、salt、pass、pwd、cookie、authorization，
 * 或以 password、secret、token、apiKey 结尾（不分大小写）。只看字段名不看值，所以不要用这些名字记录非敏感内容，
 * 也不要把敏感内容拼进 msg。
 *
 * 没调用 configureLogger 时（比如跑测试）只往控制台输出 warn 以上，测试输出保持安静。
 */
import fs from 'node:fs';
import path from 'node:path';
import { inspect } from 'node:util';

export const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

const cfg = {
  level: LEVELS.warn, // 未配置时只输出 warn、error
  console: true,
  dir: null,
  keepDays: 30,
};

/** 当前打开的文件（按日期切换） */
const files = { day: '', app: null, error: null };

/** 每条日志自带的字段，调用方传的同名字段会被改名 */
const RESERVED = ['t', 'level', 'mod', 'msg'];

/** 字段名命中就打码 */
const SENSITIVE = /^(.*password|pass|pwd|.*secret|.*token|key|.*apikey|api_?key|code|hash|salt|authorization|cookie)$/i;

/**
 * 配置日志。服务启动时调用一次。
 * @param {{level?:string, dir?:string|null, console?:boolean, keepDays?:number}} opts
 */
export function configureLogger(opts = {}) {
  if (opts.level) cfg.level = LEVELS[opts.level] ?? LEVELS.info;
  if (opts.console !== undefined) cfg.console = !!opts.console;
  if (opts.keepDays) cfg.keepDays = Math.max(1, Number(opts.keepDays) || 30);
  if (opts.dir !== undefined) {
    closeFiles();
    cfg.dir = opts.dir || null;
    if (cfg.dir) {
      fs.mkdirSync(cfg.dir, { recursive: true });
      cleanup();
    }
  }
}

/** 本地日期 YYYY-MM-DD（跟着服务器时区，和 pm2 日志的时间一致） */
function localDay(d) {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60e3);
  return z.toISOString().slice(0, 10);
}
/** 控制台用的本地时间 YYYY-MM-DD HH:mm:ss */
function localTime(d) {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60e3);
  return z.toISOString().slice(0, 19).replace('T', ' ');
}

function closeFiles() {
  files.app?.end();
  files.error?.end();
  files.app = files.error = null;
  files.day = '';
}

/** 删除超过 keepDays 天的日志文件 */
function cleanup() {
  if (!cfg.dir) return;
  const cutoff = localDay(new Date(Date.now() - cfg.keepDays * 86400e3));
  let names = [];
  try { names = fs.readdirSync(cfg.dir); } catch { return; }
  for (const f of names) {
    const m = /^(app|error)-(\d{4}-\d{2}-\d{2})\.log$/.exec(f);
    if (m && m[2] < cutoff) {
      try { fs.unlinkSync(path.join(cfg.dir, f)); } catch { /* 删不掉下次再删 */ }
    }
  }
}

/** 拿到当天的文件流；跨天时换新文件并清理旧文件 */
function streams(now) {
  const day = localDay(now);
  if (day !== files.day) {
    closeFiles();
    files.day = day;
    const open = (kind) => {
      const s = fs.createWriteStream(path.join(cfg.dir, `${kind}-${day}.log`), { flags: 'a' });
      s.on('error', (e) => process.stderr.write(`[logger] 写日志文件失败：${e.message}\n`));
      return s;
    };
    files.app = open('app');
    files.error = open('error');
    cleanup();
  }
  return files;
}

/** Error 转成可以 JSON 化的对象 */
function errorInfo(e) {
  const o = { name: e.name, message: e.message };
  if (e.code !== undefined) o.errCode = e.code;
  if (e.status !== undefined) o.status = e.status;
  if (e.stack) o.stack = e.stack;
  return o;
}

/** 字段整理：打码、Error 展开、去掉 undefined */
function clean(fields, depth = 0) {
  if (fields instanceof Error) return errorInfo(fields);
  if (!fields || typeof fields !== 'object' || depth > 3) return fields;
  if (Array.isArray(fields)) return fields.map((v) => clean(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    if (SENSITIVE.test(k) && v !== null && v !== '') out[k] = '***';
    else out[k] = v instanceof Error ? errorInfo(v) : clean(v, depth + 1);
  }
  return out;
}

/** 控制台一行：时间 级别 [模块] 消息 k=v ...（错误另起一行打印堆栈） */
function consoleLine(rec, now) {
  const { t, level, mod, msg, err, ...rest } = rec;
  const kv = Object.entries(rest).map(([k, v]) => `${k}=${typeof v === 'string' ? v : inspect(v, { breakLength: Infinity, depth: 3 })}`);
  let line = `${localTime(now)} ${level.toUpperCase().padEnd(5)} [${mod}] ${msg}${kv.length ? ` ${kv.join(' ')}` : ''}`;
  if (err) line += err.stack ? `\n${err.stack}` : ` err=${err.message}`;
  return line;
}

function write(level, mod, msg, fields) {
  if (LEVELS[level] < cfg.level) return;
  const now = new Date();
  let extra = fields instanceof Error ? { err: fields } : fields;
  extra = clean(extra) || {};
  if (typeof extra !== 'object' || Array.isArray(extra)) extra = { data: extra };
  // 字段名和日志本身的 t / level / mod / msg 撞了：改名成 _level 这样，不能覆盖（否则级别变成数字，输出时会抛异常）
  for (const k of RESERVED) {
    if (k in extra) {
      extra[`_${k}`] = extra[k];
      delete extra[k];
    }
  }
  const rec = { t: now.toISOString(), level, mod, msg: String(msg), ...extra };

  if (cfg.console) {
    const line = consoleLine(rec, now);
    if (LEVELS[level] >= LEVELS.warn) process.stderr.write(`${line}\n`);
    else process.stdout.write(`${line}\n`);
  }
  if (cfg.dir) {
    let json;
    try { json = JSON.stringify(rec); } catch { json = JSON.stringify({ t: rec.t, level, mod, msg: rec.msg, note: '字段无法序列化' }); }
    const s = streams(now);
    s.app.write(`${json}\n`);
    if (LEVELS[level] >= LEVELS.warn) s.error.write(`${json}\n`);
  }
}

/**
 * 取一个模块的日志对象。
 * @param {string} mod 模块名，如 'http'、'auth'、'coins'、'withdraw'
 */
export function logger(mod) {
  return {
    debug: (msg, fields) => write('debug', mod, msg, fields),
    info: (msg, fields) => write('info', mod, msg, fields),
    warn: (msg, fields) => write('warn', mod, msg, fields),
    error: (msg, fields) => write('error', mod, msg, fields),
  };
}

/** 退出前把文件缓冲写完 */
export function flushLogs() {
  return new Promise((resolve) => {
    const list = [files.app, files.error].filter(Boolean);
    if (!list.length) return resolve();
    let n = list.length;
    for (const s of list) s.end(() => { if (--n === 0) resolve(); });
    files.app = files.error = null;
    files.day = '';
  });
}
