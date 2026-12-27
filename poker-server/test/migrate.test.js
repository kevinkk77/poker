/**
 * @file 数据库迁移测试
 *
 * - 迁移文件读取、新建（不需要 MySQL）
 * - 真实执行（需要 MySQL）：设置 MYSQL_TEST_HOST / MYSQL_TEST_PORT / MYSQL_TEST_USER / MYSQL_TEST_PASSWORD 才会跑，
 *   用单独的 quwan_migrate_test 库，测试前删掉重建
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { listMigrations, createMigration, migrate, connOptions, MIGRATIONS_DIR } from '../src/migrate.js';
import { mysqlConfigFromEnv } from '../src/mysql-db.js';

/** 临时迁移目录 */
function tmpDir(files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
  for (const [f, sql] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), sql);
  return dir;
}

test('项目自带的迁移文件：编号不重复，001 是初始表结构', () => {
  const list = listMigrations(MIGRATIONS_DIR);
  assert.equal(list[0].file, '001_init.sql');
  assert.match(list[0].sql, /CREATE TABLE IF NOT EXISTS users/);
});

test('读取迁移：按编号排序；文件名不对、编号重复都报错', () => {
  const dir = tmpDir({ '002_b.sql': 'SELECT 2;', '001_a.sql': 'SELECT 1;', 'README.md': 'x' });
  assert.deepEqual(listMigrations(dir).map((m) => [m.version, m.name]), [[1, 'a'], [2, 'b']]);
  assert.throws(() => listMigrations(tmpDir({ 'init.sql': '' })), /文件名不对/);
  assert.throws(() => listMigrations(tmpDir({ '001_a.sql': '', '001_b.sql': '' })), /编号重复/);
});

test('新建迁移：编号接着最大的往下排，名字里的空格和横线变成下划线', () => {
  const dir = tmpDir({ '001_init.sql': 'x', '007_y.sql': 'y' });
  const f = createMigration('add user-phone', dir);
  assert.equal(path.basename(f), '008_add_user_phone.sql');
  assert.match(fs.readFileSync(f, 'utf8'), /ALTER TABLE/);
  assert.throws(() => createMigration('', dir), /起个名字/);
  assert.throws(() => createMigration('中文', dir), /起个名字/);
});

const BASE = mysqlConfigFromEnv({
  MYSQL_HOST: process.env.MYSQL_TEST_HOST, MYSQL_PORT: process.env.MYSQL_TEST_PORT, MYSQL_USER: process.env.MYSQL_TEST_USER,
  MYSQL_PASSWORD: process.env.MYSQL_TEST_PASSWORD, MYSQL_DATABASE: 'quwan_migrate_test',
});

test('MySQL 迁移：建库、按顺序执行、只执行一次、改过的文件报错、空文件报错', { skip: !BASE && '没有设置 MYSQL_TEST_HOST' }, async () => {
  const admin = await mysql.createConnection(connOptions(BASE));
  await admin.query('DROP DATABASE IF EXISTS quwan_migrate_test');

  const dir = tmpDir({
    '001_init.sql': fs.readFileSync(path.join(MIGRATIONS_DIR, '001_init.sql'), 'utf8'),
    '002_add_phone.sql': "-- 加手机号; 注释里的分号不影响\nALTER TABLE users ADD COLUMN phone VARCHAR(20) NULL COMMENT '手机号';\nCREATE INDEX idx_phone ON users (phone);",
  });

  // 没有库时 status 不建库
  let r = await migrate(BASE, { dir, dryRun: true });
  assert.equal(r.noDatabase, true);
  assert.equal(r.pending.length, 2);

  r = await migrate(BASE, { dir });
  assert.deepEqual(r.applied.map((f) => f.file), ['001_init.sql', '002_add_phone.sql']);
  const [cols] = await admin.query("SHOW COLUMNS FROM quwan_migrate_test.users LIKE 'phone'");
  assert.equal(cols.length, 1);

  // 再跑一次：什么都不做
  r = await migrate(BASE, { dir });
  assert.equal(r.applied.length, 0);
  assert.equal(r.done.length, 2);

  // 新增迁移只执行新的
  fs.writeFileSync(path.join(dir, '003_more.sql'), 'ALTER TABLE users ADD COLUMN email VARCHAR(100) NULL;');
  r = await migrate(BASE, { dir, dryRun: true });
  assert.deepEqual(r.pending.map((f) => f.file), ['003_more.sql']);
  r = await migrate(BASE, { dir });
  assert.deepEqual(r.applied.map((f) => f.file), ['003_more.sql']);

  // 改了已执行过的文件 → 报错
  fs.appendFileSync(path.join(dir, '002_add_phone.sql'), '\n-- 改一下');
  await assert.rejects(migrate(BASE, { dir }), /已经执行过，但文件内容被改了/);
  fs.writeFileSync(path.join(dir, '002_add_phone.sql'), fs.readFileSync(path.join(dir, '002_add_phone.sql'), 'utf8').replace('\n-- 改一下', ''));

  // 只有注释的新迁移 → 报错，不记录
  createMigration('empty', dir);
  await assert.rejects(migrate(BASE, { dir }), /没有 SQL 语句/);
  // SQL 写错 → 报错，不记录，修好后能继续
  fs.writeFileSync(path.join(dir, '004_empty.sql'), 'ALTER TABLE nope ADD COLUMN x INT;');
  await assert.rejects(migrate(BASE, { dir }), /执行迁移 004_empty.sql 失败/);
  fs.writeFileSync(path.join(dir, '004_empty.sql'), 'ALTER TABLE users ADD COLUMN x INT NULL;');
  r = await migrate(BASE, { dir });
  assert.deepEqual(r.applied.map((f) => f.file), ['004_empty.sql']);

  const [rows] = await admin.query('SELECT version, name FROM quwan_migrate_test.schema_migrations ORDER BY version');
  assert.deepEqual(rows.map((x) => x.version), [1, 2, 3, 4]);
  await admin.query('DROP DATABASE quwan_migrate_test');
  await admin.end();
});
