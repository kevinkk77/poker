/**
 * @file 数据库迁移命令（MySQL 连接信息从 poker-server/.env 读取）
 *
 *   npm run migrate                    建库（没有时）+ 按顺序执行还没执行的迁移
 *   npm run migrate:status             查看哪些迁移执行过、哪些还没执行（不做任何修改）
 *   npm run migrate:new -- 名称        新建迁移文件，比如 npm run migrate:new -- add_user_phone
 */
import '../src/env.js';
import path from 'node:path';
import { mysqlConfigFromEnv } from '../src/mysql-db.js';
import { migrate, createMigration } from '../src/migrate.js';

const [cmd = 'up', ...args] = process.argv.slice(2);

try {
  if (cmd === 'new') {
    const file = createMigration(args.join('_'));
    console.log(`✔ 已新建 ${path.relative(process.cwd(), file)}，写好 SQL 后运行 npm run migrate`);
    process.exit(0);
  }

  const cfg = mysqlConfigFromEnv();
  if (!cfg) {
    console.error('没有配置 MySQL：请在 poker-server/.env 里设置 MYSQL_HOST、MYSQL_USER、MYSQL_PASSWORD、MYSQL_DATABASE（参考 poker-server/.env.example，或先运行 npm run db:create-user）');
    process.exit(1);
  }
  const where = `${cfg.user}@${cfg.host}:${cfg.port}/${cfg.database}`;

  if (cmd === 'status') {
    const r = await migrate(cfg, { dryRun: true, log: (m) => console.log(m) });
    console.log(`数据库：${where}${r.noDatabase ? '（还没创建）' : ''}`);
    for (const f of r.done) console.log(`  ✔ ${f.file}`);
    for (const f of r.pending) console.log(`  … ${f.file}（未执行）`);
    console.log(r.pending.length ? `还有 ${r.pending.length} 个迁移没执行，运行 npm run migrate` : '已是最新');
  } else if (cmd === 'up') {
    console.log(`数据库：${where}`);
    const r = await migrate(cfg, { log: (m) => console.log(m) });
    console.log(r.applied.length ? `完成，本次执行了 ${r.applied.length} 个迁移` : '已是最新，没有要执行的迁移');
  } else {
    console.error(`不认识的命令：${cmd}（可用：up、status、new <名称>）`);
    process.exit(1);
  }
} catch (e) {
  console.error(`❌ ${e.message}`);
  process.exit(1);
}
