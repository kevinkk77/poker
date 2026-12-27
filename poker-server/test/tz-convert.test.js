/**
 * @file 数据库时区转换（scripts/convert-tz.js、src/tz-convert.js）
 *
 * - 换算规则（纯函数）：太平洋时间 → 新加坡，冬天 +16 小时、夏天 +15 小时，夏令时切换前后
 * - 真实执行（需要 MySQL，设置 MYSQL_TEST_HOST 等才跑，用并清空 quwan_tz_test 库）：DATETIME 换算、
 *   user_game_daily 按新日期重新汇总（流水按比例分摊、合计不变）、没有战绩的老汇总行保留日期、不能重复执行
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import mysql from 'mysql2/promise';
import { offsetMinutes, shiftTable, shiftWall, shiftSql, convertTimezone } from '../src/tz-convert.js';
import { migrate, connOptions } from '../src/migrate.js';
import { mysqlConfigFromEnv } from '../src/mysql-db.js';

const LA = 'America/Los_Angeles';
const SG = 'Asia/Singapore';

test('时区偏移：太平洋冬天 -480、夏天 -420，新加坡 +480', () => {
  assert.equal(offsetMinutes(LA, Date.UTC(2026, 0, 15)), -480);
  assert.equal(offsetMinutes(LA, Date.UTC(2026, 6, 15)), -420);
  assert.equal(offsetMinutes(SG, Date.UTC(2026, 6, 15)), 480);
});

test('换算表：2026 年太平洋 → 新加坡，3/8 03:00 起 +15，11/1 01:00 起 +16', () => {
  const t = shiftTable(LA, SG, '2026-01-01 00:00:00', '2026-12-31 00:00:00');
  assert.deepEqual(t, [
    { start: null, minutes: 960 },
    { start: '2026-03-08 03:00:00', minutes: 900 },
    { start: '2026-11-01 01:00:00', minutes: 960 },
  ]);
  assert.equal(shiftWall(t, '2026-01-15 10:00:00.123'), '2026-01-16 02:00:00.123');
  assert.equal(shiftWall(t, '2026-03-08 01:59:59'), '2026-03-08 17:59:59'); // 切换前一秒（PST）
  assert.equal(shiftWall(t, '2026-03-08 03:00:00'), '2026-03-08 18:00:00'); // 切换后（PDT），同一时刻 +1 秒
  assert.equal(shiftWall(t, '2026-07-01 12:00:00'), '2026-07-02 03:00:00');
  assert.equal(shiftWall(t, '2026-11-01 02:00:00'), '2026-11-01 18:00:00');
  assert.match(shiftSql(t, '`c`'), /CASE WHEN `c` >= '2026-11-01 01:00:00' THEN 960 WHEN `c` >= '2026-03-08 03:00:00' THEN 900 ELSE 960 END/);
  // 两边都没有夏令时：只有一段
  assert.deepEqual(shiftTable('Asia/Shanghai', SG, '2020-01-01 00:00:00', '2026-12-31 00:00:00'), [{ start: null, minutes: 0 }]);
});

const BASE = mysqlConfigFromEnv({
  MYSQL_HOST: process.env.MYSQL_TEST_HOST, MYSQL_PORT: process.env.MYSQL_TEST_PORT, MYSQL_USER: process.env.MYSQL_TEST_USER,
  MYSQL_PASSWORD: process.env.MYSQL_TEST_PASSWORD, MYSQL_DATABASE: 'quwan_tz_test',
});

test('MySQL：DATETIME 换算、每日汇总按新日期重建、不能重复执行', { skip: !BASE && '没有设置 MYSQL_TEST_HOST' }, async () => {
  const admin = await mysql.createConnection(connOptions(BASE));
  await admin.query('DROP DATABASE IF EXISTS quwan_tz_test');
  await admin.end();
  await migrate(BASE, {});
  const conn = await mysql.createConnection({ ...connOptions(BASE), database: BASE.database, dateStrings: true });
  try {
    // 同一个玩家玩幸运7：冬天两局跨新加坡的午夜，夏天两局也跨
    const rows = [
      ['2026-01-10 07:00:00.000', -100, 0], // → 01-10 23:00
      ['2026-01-10 09:00:00.000', 300, 0], // → 01-11 01:00
      ['2026-07-10 08:30:00.000', -50, 0], // → 07-10 23:30（夏令时 +15）
      ['2026-07-10 09:30:00.000', 0, 0], // → 07-11 00:30，输赢为 0
    ];
    for (const [at, delta, rake] of rows) {
      await conn.query('INSERT INTO game_history (uid, game, won, delta, rake, practice, played_at) VALUES (1, \'slots\', ?, ?, ?, 0, ?)', [delta > 0 ? 1 : 0, delta, rake, at]);
    }
    const daily = 'INSERT INTO user_game_daily (day, uid, game, tier, practice, rounds, wins, delta, rake, turnover, last_at) VALUES (?, ?, \'slots\', \'normal\', 0, ?, ?, ?, 0, ?, ?)';
    await conn.query(daily, ['2026-01-10', 1, 2, 1, 200, 1000, '2026-01-10 09:00:00']);
    await conn.query(daily, ['2026-07-10', 1, 2, 0, -50, 500, '2026-07-10 09:30:00']);
    await conn.query(daily, ['2025-01-01', 2, 5, 2, 10, 99, '2025-01-01 10:00:00']); // 战绩已经删掉的老汇总

    const preview = await convertTimezone(conn, { from: LA, to: SG });
    assert.equal(preview.applied, false);
    const [[same]] = await conn.query('SELECT MIN(played_at) AS t FROM game_history');
    assert.equal(same.t, '2026-01-10 07:00:00.000', '预览不修改');

    const r = await convertTimezone(conn, { from: LA, to: SG, apply: true });
    assert.equal(r.applied, true);
    const [h] = await conn.query('SELECT played_at AS t FROM game_history ORDER BY id');
    assert.deepEqual(h.map((x) => x.t), ['2026-01-10 23:00:00.000', '2026-01-11 01:00:00.000', '2026-07-10 23:30:00.000', '2026-07-11 00:30:00.000']);

    const [d] = await conn.query('SELECT day, uid, rounds, wins, delta, turnover, last_at FROM user_game_daily ORDER BY day, uid');
    assert.deepEqual(d.map((x) => [x.day, x.uid, x.rounds, x.wins, Number(x.delta), Number(x.turnover), x.last_at]), [
      ['2025-01-01', 2, 5, 2, 10, 99, '2025-01-02 02:00:00.000'], // 没有战绩：日期不动，last_at 换算
      ['2026-01-10', 1, 1, 0, -100, 250, '2026-01-10 23:00:00.000'], // 流水 1000 按 |输赢| 100 : 300 分摊
      ['2026-01-11', 1, 1, 1, 300, 750, '2026-01-11 01:00:00.000'],
      ['2026-07-10', 1, 1, 0, -50, 500, '2026-07-10 23:30:00.000'],
      ['2026-07-11', 1, 1, 0, 0, 0, '2026-07-11 00:30:00.000'],
    ]);
    assert.deepEqual(r.daily.after, { ...r.daily.before, n: 5 });

    await assert.rejects(convertTimezone(conn, { from: LA, to: SG, apply: true }), /已经转换过/);
  } finally {
    await conn.end();
  }
});
