/**
 * @file 数据库时区转换（只在换服务器时区时用一次，如从美国太平洋时间的机器迁到新加坡的云服务器）
 *
 * 用法（在项目根目录，游戏服务和后台都必须是停着的）：
 *   npm run db:convert-tz -- --from America/Los_Angeles --to Asia/Singapore           先预览（不修改）
 *   npm run db:convert-tz -- --from America/Los_Angeles --to Asia/Singapore --apply   执行
 *
 * 做什么（详见 src/tz-convert.js）：
 *   - 所有 DATETIME 列从旧时区的墙上时间换算成新时区的（考虑夏令时），分区表的行自动挪到对应分区；
 *   - user_game_daily 按新时区的日期重新汇总（后台概况、趋势、收益报表的“每天”）；
 *   - 在 meta 里记 tzConverted，防止重复执行。全部在一个事务里，失败整体回滚。
 * 执行前请先备份（mysqldump）；执行后启动服务前，把 poker-server/.env 和 poker-admin/server/.env 的 TZ 设成新时区，
 * MySQL（Cloud SQL）的 default_time_zone 也改成新时区的偏移（新加坡 +08:00）。
 */
import '../src/env.js';
import mysql from 'mysql2/promise';
import { mysqlConfigFromEnv } from '../src/mysql-db.js';
import { connOptions } from '../src/migrate.js';
import { convertTimezone } from '../src/tz-convert.js';

const args = process.argv.slice(2);
const arg = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };
const from = arg('from');
const to = arg('to');
const apply = args.includes('--apply');

const validTz = (tz) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };
if (!from || !to || !validTz(from) || !validTz(to) || from === to) {
  console.error('用法：npm run db:convert-tz -- --from <旧时区> --to <新时区> [--apply]\n例如：--from America/Los_Angeles --to Asia/Singapore');
  process.exit(1);
}
const cfg = mysqlConfigFromEnv();
if (!cfg) {
  console.error('没有配置 MySQL：请在 poker-server/.env 里设置 MYSQL_*');
  process.exit(1);
}

const conn = await mysql.createConnection({ ...connOptions(cfg), database: cfg.database, dateStrings: true });
try {
  console.log(`数据库 ${cfg.database}（${cfg.host}:${cfg.port}）：${from} → ${to}${apply ? '' : '（预览）'}`);
  const r = await convertTimezone(conn, { from, to, apply, log: (m) => console.log(m) });
  if (r.daily) {
    console.log('user_game_daily 合计（换算前）：', r.daily.before);
    if (r.daily.after) console.log('user_game_daily 合计（换算后）：', r.daily.after, '（局数、胜局、输赢、服务费应该不变，流水只有四舍五入误差）');
  }
  if (r.applied) console.log(`✔ 完成。启动服务前把两个 .env 的 TZ 设成 ${to}，数据库的 default_time_zone 也改成 ${to} 的偏移。`);
} catch (e) {
  console.error(`✖ ${e.message}`);
  process.exitCode = 1;
} finally {
  await conn.end();
}
