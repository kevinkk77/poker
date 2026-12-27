/**
 * @file MySQL 数据库迁移
 *
 * 表结构的每一次变化都写成一个 SQL 文件，放在 poker-server/migrations/ 下，文件名是 "三位编号_说明.sql"，
 * 比如 001_init.sql、002_add_user_phone.sql。迁移时：
 *   1. 没有数据库就先建库（默认 quwan，utf8mb4）
 *   2. 建 schema_migrations 表，记录执行过哪些迁移
 *   3. 按编号顺序执行还没执行过的文件，每执行完一个就记一条
 *
 * 注意：
 *   - 已执行过的迁移文件不能再改（会校验内容的 sha256，改了就报错）；要改表结构就新建一个迁移
 *   - MySQL 的 DDL（CREATE / ALTER）不能回滚，一个文件中途失败时前面的语句已经生效。
 *     所以一个迁移文件最好只做一件事，失败时修好文件再重新运行
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';

export const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const FILE_RE = /^(\d{3,})_([A-Za-z0-9_]+)\.sql$/;

/** 连接参数（迁移用的单连接和 MySqlDB 的连接池共用）；cfg 来自 mysqlConfigFromEnv() */
export function connOptions(cfg) {
  const o = { host: cfg.host, port: cfg.port, user: cfg.user, password: cfg.password, charset: 'utf8mb4' };
  if (cfg.ssl) o.ssl = cfg.ssl;
  if (cfg.allowPublicKeyRetrieval) o.allowPublicKeyRetrieval = true;
  return o;
}

/** 库名只允许字母、数字、下划线（要拼进 CREATE DATABASE 语句） */
function checkDbName(name) {
  if (!/^[A-Za-z0-9_]{1,64}$/.test(name)) throw new Error(`MYSQL_DATABASE 只能包含字母、数字、下划线：${name}`);
  return name;
}

/**
 * 读取迁移目录：按编号排序的 [{ version, name, file, sql, checksum }]
 * @param {string} [dir]
 */
export function listMigrations(dir = MIGRATIONS_DIR) {
  const list = [];
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith('.sql')) continue;
    const m = FILE_RE.exec(file);
    if (!m) throw new Error(`迁移文件名不对：${file}（应为 "001_说明.sql"，说明只能用字母、数字、下划线）`);
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    list.push({ version: Number(m[1]), name: m[2], file, sql, checksum: crypto.createHash('sha256').update(sql).digest('hex') });
  }
  for (let i = 1; i < list.length; i++) {
    if (list[i].version === list[i - 1].version) throw new Error(`迁移编号重复：${list[i - 1].file} 和 ${list[i].file}`);
  }
  return list;
}

/**
 * 执行迁移
 * @param {object} cfg mysqlConfigFromEnv() 的返回值（含连接参数）
 * @param {object} [opt]
 * @param {boolean} [opt.dryRun] 只查看状态，不执行
 * @param {string} [opt.dir] 迁移目录（测试用）
 * @param {(msg:string)=>void} [opt.log]
 * @returns {Promise<{applied: object[], pending: object[], done: object[]}>}
 *   applied 本次执行的；pending 还没执行的（dryRun 时）；done 之前已经执行过的
 */
export async function migrate(cfg, { dryRun = false, dir = MIGRATIONS_DIR, log = () => {} } = {}) {
  const name = checkDbName(cfg.database);
  const files = listMigrations(dir);
  const conn = await mysql.createConnection({
    ...connOptions(cfg),
    multipleStatements: true, // 一个迁移文件里有多条语句，整个文件一次发给 MySQL
  });
  try {
    const [[exists]] = await conn.query('SELECT COUNT(*) AS n FROM information_schema.schemata WHERE schema_name = ?', [name]);
    if (!exists.n) {
      if (dryRun) return { applied: [], pending: files, done: [], noDatabase: true };
      await conn.query(`CREATE DATABASE \`${name}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
      log(`✔ 已创建数据库 ${name}`);
    }
    await conn.query(`USE \`${name}\``);
    await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version    INT UNSIGNED NOT NULL COMMENT '迁移编号',
      name       VARCHAR(128) NOT NULL COMMENT '迁移说明（文件名）',
      checksum   CHAR(64)     NOT NULL COMMENT '文件内容 sha256',
      applied_at DATETIME(3)  NOT NULL COMMENT '执行时间',
      PRIMARY KEY (version)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='已执行的数据库迁移'`);

    const [rows] = await conn.query('SELECT version, name, checksum FROM schema_migrations');
    const doneMap = new Map(rows.map((r) => [Number(r.version), r]));
    // 已执行的文件被改过，或者文件被删了：都不安全，停下来让人处理
    for (const f of files) {
      const d = doneMap.get(f.version);
      if (d && d.checksum !== f.checksum) {
        throw new Error(`迁移 ${f.file} 已经执行过，但文件内容被改了。已执行的迁移不能修改，请把改动写成新的迁移（npm run migrate:new -- 名称）`);
      }
    }
    for (const v of doneMap.keys()) {
      if (!files.some((f) => f.version === v)) log(`⚠ 数据库里记录了迁移 ${v}（${doneMap.get(v).name}），但迁移目录里没有这个文件`);
    }

    const done = files.filter((f) => doneMap.has(f.version));
    const pending = files.filter((f) => !doneMap.has(f.version));
    if (dryRun) return { applied: [], pending, done };

    const applied = [];
    for (const f of pending) {
      if (!hasStatements(f.sql)) throw new Error(`迁移 ${f.file} 里没有 SQL 语句（只有注释），请写好再运行`);
      try {
        await conn.query(f.sql);
      } catch (e) {
        throw new Error(`执行迁移 ${f.file} 失败：${e.message}\n（这个文件里在出错语句之前的改动已经生效；修好文件后重新运行 npm run migrate）`);
      }
      await conn.query('INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, NOW(3))',
        [f.version, f.file, f.checksum]);
      applied.push(f);
      log(`✔ ${f.file}`);
    }
    return { applied, pending: [], done };
  } finally {
    await conn.end();
  }
}

/** 去掉注释后还有没有 SQL 语句 */
function hasStatements(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(--|#).*$/gm, '').replace(/[\s;]/g, '').length > 0;
}

/**
 * 新建一个迁移文件（编号 = 现有最大编号 + 1）
 * @param {string} label 说明，比如 add_user_phone
 * @param {string} [dir]
 * @returns {string} 新文件路径
 */
export function createMigration(label, dir = MIGRATIONS_DIR) {
  const clean = String(label || '').trim().replace(/[\s-]+/g, '_');
  if (!/^[A-Za-z0-9_]+$/.test(clean)) throw new Error('请给迁移起个名字（字母、数字、下划线），比如：npm run migrate:new -- add_user_phone');
  const next = Math.max(0, ...listMigrations(dir).map((m) => m.version)) + 1;
  const file = path.join(dir, `${String(next).padStart(3, '0')}_${clean}.sql`);
  fs.writeFileSync(file, `-- ${String(next).padStart(3, '0')} ${clean}
--
-- 写这次要做的表结构改动，比如：
--   ALTER TABLE users ADD COLUMN phone VARCHAR(20) NULL COMMENT '手机号' AFTER nickname;
-- 一个文件最好只做一件事；执行过之后不要再改这个文件。
-- 如果新增的是 users 表的列，还要在 src/mysql-db.js 的 USER_COLS 里加上字段映射。

`);
  return file;
}
