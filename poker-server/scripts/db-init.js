/**
 * @file 把原来的 JSON 数据（DATA_DIR/db.json）导入 MySQL（会先执行 npm run migrate 建库建表）
 *
 * 用法（在项目根目录）：npm run db:init
 *
 * - MySQL 连接信息从环境变量 / poker-server/.env 读取（MYSQL_HOST、MYSQL_PORT、MYSQL_USER、MYSQL_PASSWORD、MYSQL_DATABASE）
 * - 可重复执行：表已存在不会重建；users 表里已经有数据时不再导入，避免覆盖
 * - 导入时去掉已经废弃的字段（趣币 qucoins、coinLog 等）
 */
import '../src/env.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MySqlDB, mysqlConfigFromEnv } from '../src/mysql-db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const JSON_FILE = path.join(DATA_DIR, 'db.json');
/** 不再使用的用户字段 / meta 键 */
const OBSOLETE_USER_FIELDS = ['qucoins', 'lastRelief'];
const OBSOLETE_META = ['coinUnitVersion'];

const cfg = mysqlConfigFromEnv();
if (!cfg) {
  console.error('没有配置 MySQL：请在 poker-server/.env 里设置 MYSQL_HOST、MYSQL_USER、MYSQL_PASSWORD（参考 poker-server/.env.example）');
  process.exit(1);
}

let db;
try {
  db = await MySqlDB.open(cfg, { log: (m) => console.log(m) }); // 会先执行迁移（建库建表）
} catch (e) {
  console.error(`连接 MySQL 失败（${cfg.user}@${cfg.host}:${cfg.port}）：${e.message}`);
  process.exit(1);
}
console.log(`✔ 数据库 ${cfg.database} 已是最新结构`);

const existing = db.userCount();
if (existing > 0) {
  console.log(`users 表里已经有 ${existing} 个用户，跳过导入`);
} else if (!fs.existsSync(JSON_FILE)) {
  console.log(`没有找到 ${JSON_FILE}，不需要导入`);
} else {
  const data = JSON.parse(fs.readFileSync(JSON_FILE, 'utf8'));
  const users = Object.values(data.users || {});
  for (const u of users) {
    const clean = { ...u };
    for (const k of OBSOLETE_USER_FIELDS) delete clean[k];
    // 老 db.json 里的战绩在用户记录的 history 字段里，直接进 game_history 表
    if (Array.isArray(clean.history)) {
      for (const h of clean.history.slice().reverse()) db.addHistory(clean.id, h);
      delete clean.history;
    }
    db.data.users[clean.id] = clean;
    db.dirty.users.add(clean.id);
  }
  // JSON 文件新格式：战绩在单独的 history 表里
  for (const [uid, list] of Object.entries(data.history || {})) {
    for (const h of list.slice().reverse()) db.addHistory(Number(uid), h);
  }
  db.data.nextId = Number(data.nextId) || 1;
  db.rebuildIndexes(); // 直接写了 db.data.users，重建索引（顺便修正 nextId）
  const deposits = Object.values(data.deposits || {});
  for (const d of deposits) db.putDeposit(d);
  const metaKeys = Object.keys(data.meta || {}).filter((k) => !OBSOLETE_META.includes(k));
  for (const k of metaKeys) db.setMeta(k, data.meta[k]);
  await db.flush();
  console.log(`✔ 已从 ${JSON_FILE} 导入：${users.length} 个用户（其中机器人 ${users.filter((u) => u.bot).length} 个）、${deposits.length} 条充值记录、${metaKeys.length} 个 meta`);
  console.log('  原文件保留不动；确认没问题后可以自己删除或备份');
}

await db.close();
