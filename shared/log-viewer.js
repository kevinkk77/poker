/**
 * @file 错误日志查看（参考 gwallet 的 src/services/logViewer.js）
 *
 * 读 logger.js 写的 <dir>/error-YYYY-MM-DD.log（只有 warn、error，一行一条 JSON），按天、新的在前、分页查。
 * 游戏服务通过 /internal/logs 提供自己的日志，管理后台直接读自己的日志目录，后台“错误日志”页两边都能看。
 *
 * 安全：
 *   - 文件名只由格式正确的日期拼出来，请求参数变不成任意路径
 *   - 日志写入时已经按字段名脱敏（logger.js 的 SENSITIVE），这里原样展示
 *   - 单个文件只读最后 MAX_READ_BYTES 字节，日志暴涨时也不会把进程拖垮（返回 truncated 提示）
 */
import fs from 'node:fs';
import path from 'node:path';

export const LOG_LEVELS = ['warn', 'error'];
export const MAX_READ_BYTES = 20 * 1024 * 1024;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const FILE_RE = /^error-(\d{4}-\d{2}-\d{2})\.log$/;

/** 参数不对：status 400，错误信息可以直接给前端看 */
const fail = (message) => Object.assign(new Error(message), { status: 400 });

/**
 * 有错误日志的日期（空文件不算），新的在前。日期是写日志那台服务器的本地日期，和文件名一致
 * @param {string|null} dir 日志目录；null（没写文件）返回 []
 */
export function listDates(dir) {
  if (!dir) return [];
  let files;
  try { files = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const dates = [];
  for (const f of files) {
    const m = FILE_RE.exec(f);
    if (!m) continue;
    try { if (fs.statSync(path.join(dir, f)).size > 0) dates.push(m[1]); } catch { /* 刚被清理掉 */ }
  }
  return dates.sort().reverse();
}

/** 读文件的最后 maxBytes 字节；截断时丢掉第一行（很可能只剩半行） */
export function readTail(file, maxBytes = MAX_READ_BYTES) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch (e) { if (e.code === 'ENOENT') return { text: '', truncated: false }; throw e; }
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    let text = buf.toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1);
    return { text, truncated: start > 0 };
  } finally { fs.closeSync(fd); }
}

/** 一行日志 → { t, level, mod, msg, fields（其余字段） }；不是 JSON 的行原样放进 msg */
export function parseLine(line) {
  let o;
  try { o = JSON.parse(line); } catch { o = null; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { t: null, level: 'error', mod: null, msg: line, fields: {} };
  const { t = null, level = null, mod = null, msg = '', ...fields } = o;
  return { t, level, mod, msg: String(msg), fields };
}

/**
 * 查某一天的错误日志，新的在前，分页
 * @param {string|null} dir 日志目录
 * @param {{date:string, level?:string, q?:string, page?:number, size?:number, maxBytes?:number}} opts
 *   q 是关键字，在整行原文里不分大小写地查（模块名、用户 id、错误码、提现单号……都能搜到）
 * @returns {{list:object[], total:number, page:number, size:number, truncated:boolean}}
 */
export function queryErrors(dir, { date, level = '', q = '', page = 1, size = 20, maxBytes = MAX_READ_BYTES } = {}) {
  if (typeof date !== 'string' || !DATE_RE.test(date)) throw fail('日期不对');
  if (level && !LOG_LEVELS.includes(level)) throw fail('级别不对');
  if (typeof q !== 'string' || q.length > 200) throw fail('关键字太长');
  if (!Number.isSafeInteger(page) || page < 1) throw fail('页码不对');
  if (!Number.isSafeInteger(size) || size < 1 || size > 100) throw fail('每页条数不对');
  if (!dir) return { list: [], total: 0, page, size, truncated: false };

  const r = readTail(path.join(dir, `error-${date}.log`), maxBytes);
  const needle = q.trim().toLowerCase();
  const rows = [];
  for (const line of r.text.split('\n')) {
    if (!line.trim()) continue;
    if (needle && !line.toLowerCase().includes(needle)) continue;
    const e = parseLine(line);
    if (level && e.level !== level) continue;
    rows.push(e);
  }
  rows.reverse(); // 文件里按时间先后追加，倒过来就是新的在前
  return { list: rows.slice((page - 1) * size, page * size), total: rows.length, page, size, truncated: r.truncated };
}
