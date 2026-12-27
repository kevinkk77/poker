/**
 * @file 数据库时区转换（迁移服务器时用一次，脚本见 scripts/convert-tz.js）
 *
 * 数据库里的 DATETIME 是“写入时服务器本地时区的墙上时间”（mysql2 按进程时区写、MySQL NOW() 按库的时区）。
 * 换时区（如美国太平洋时间 → 新加坡）时，要把每个 DATETIME 从旧时区的墙上时间换算成新时区的墙上时间。
 * 旧时区有夏令时，差值不是固定的（太平洋 → 新加坡：冬天 +16 小时、夏天 +15 小时），所以先算出
 * “旧时区墙上时间的区间 → 差多少分钟”的表，再拼成一条 SQL 的 CASE 表达式，不依赖 MySQL 的时区表。
 *
 * 夏令时结束那一小时（如太平洋时间 11 月第一个周日 01:00~02:00）墙上时间出现两次，无法区分，按标准时间算（可能差 1 小时）。
 */

const FORMATS = new Map();
const formatOf = (tz) => {
  if (!FORMATS.has(tz)) {
    FORMATS.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  return FORMATS.get(tz);
};

/** 某个时区在某个时刻比 UTC 快多少分钟 */
export function offsetMinutes(tz, ms) {
  const parts = Object.fromEntries(formatOf(tz).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((wall - Math.floor(ms / 1000) * 1000) / 60000);
}

/** 毫秒（按 UTC 解读的墙上时间）→ 'YYYY-MM-DD HH:MM:SS' */
const fmt = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
/** 'YYYY-MM-DD HH:MM:SS' → 毫秒（按 UTC 解读） */
const parse = (s) => Date.parse(`${String(s).slice(0, 19).replace(' ', 'T')}Z`);

/**
 * 算出旧时区墙上时间每一段要加多少分钟。
 * @param {string} from 旧时区，如 America/Los_Angeles
 * @param {string} to 新时区，如 Asia/Singapore
 * @param {string|Date} minWall 数据里最早的时间（旧时区墙上时间）
 * @param {string|Date} maxWall 数据里最晚的时间
 * @returns {{start:string|null, minutes:number}[]} 按 start 升序；第一段 start 为 null（更早的都按它算）。
 *   某个值 v 用“start ≤ v 的最后一段”的 minutes
 */
export function shiftTable(from, to, minWall, maxWall) {
  const lo = parse(minWall instanceof Date ? fmt(minWall.getTime()) : minWall) - 3 * 86400e3;
  const hi = parse(maxWall instanceof Date ? fmt(maxWall.getTime()) : maxWall) + 3 * 86400e3;
  const out = [];
  let prev = null;
  // 两个时区的切换都在整点（世界上现行时区的夏令时切换都在整点或半点，这里按半小时扫）
  for (let t = Math.floor(lo / 1800e3) * 1800e3; t <= hi; t += 1800e3) {
    const fromOff = offsetMinutes(from, t);
    const minutes = offsetMinutes(to, t) - fromOff;
    if (minutes !== prev) {
      out.push({ start: out.length ? fmt(t + fromOff * 60e3) : null, minutes });
      prev = minutes;
    }
  }
  return out;
}

/**
 * 换算一个旧时区墙上时间（JS 版，测试和核对用；和 shiftSql 的结果一致）
 * @param {string} wall 'YYYY-MM-DD HH:MM:SS(.mmm)'
 */
export function shiftWall(table, wall) {
  let m = table[0].minutes;
  for (const seg of table) if (seg.start == null || seg.start <= String(wall).slice(0, 19)) m = seg.minutes;
  const ms = String(wall).length > 19 ? String(wall).slice(19) : '';
  return fmt(parse(wall) + m * 60e3) + ms;
}

/**
 * 拼出 SQL：col + INTERVAL (CASE …) MINUTE
 * @param {string} col 列名（已经加好反引号）
 */
export function shiftSql(table, col) {
  if (table.length === 1) return `${col} + INTERVAL ${table[0].minutes} MINUTE`;
  const whens = table.slice(1).reverse().map((s) => `WHEN ${col} >= '${s.start}' THEN ${s.minutes}`).join(' ');
  return `${col} + INTERVAL (CASE ${whens} ELSE ${table[0].minutes} END) MINUTE`;
}

const q = (name) => `\`${String(name).replace(/`/g, '')}\``;
const DAILY_KEYS = ['uid', 'game', 'tier', 'practice'];

/**
 * 把整个库的 DATETIME 从旧时区换到新时区，并按新时区的日期重新汇总 user_game_daily。全部在一个事务里，失败整体回滚。
 * 做完在 meta 里记 tzConverted，防止重复执行（再执行一次时间会被再加一遍）。
 *
 * user_game_daily：有对应战绩（game_history）的汇总行，按换算后的日期从战绩重新汇总；局数、胜局、输赢、服务费直接加总，
 * 流水（战绩表里没有）把原来那天的流水按每局 |输赢 + 服务费| 的比例分摊（都为 0 时平均分），合计不变（只有四舍五入误差）。
 * 没有对应战绩的汇总行（战绩已过保留期删掉的老数据）保留原来的日期，只换算 last_at。
 *
 * @param {import('mysql2/promise').Connection} conn 连接要开 dateStrings: true
 * @param {{from:string, to:string, apply?:boolean, log?:(msg:string)=>void, now?:Date}} opt apply 为 false 时只出报告不修改
 * @returns {Promise<object>} 报告：columns、table、daily 前后合计
 */
export async function convertTimezone(conn, { from, to, apply = false, log = () => {}, now = new Date() }) {
  const [[done]] = await conn.query("SELECT v FROM meta WHERE k = 'tzConverted'");
  if (done) throw new Error(`这个库已经转换过时区（${JSON.stringify(done.v)}），不能再执行`);
  const [cols] = await conn.query(
    `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND DATA_TYPE = 'datetime' ORDER BY TABLE_NAME, ORDINAL_POSITION`);
  const columns = [];
  let min = null;
  let max = null;
  for (const { t, c } of cols) {
    const [[r]] = await conn.query(`SELECT COUNT(${q(c)}) AS n, MIN(${q(c)}) AS lo, MAX(${q(c)}) AS hi FROM ${q(t)}`);
    columns.push({ table: t, column: c, rows: Number(r.n) });
    if (r.lo && (!min || r.lo < min)) min = r.lo;
    if (r.hi && (!max || r.hi > max)) max = r.hi;
  }
  const report = { from, to, columns, table: [], daily: null, applied: false };
  if (!min) { log('库里没有时间数据，不用转换'); return report; }
  const table = shiftTable(from, to, min, max);
  report.table = table;
  log(`时间范围 ${min} ~ ${max}（${from}），换算规则：${table.map((s) => `${s.start ? `${s.start} 起` : '最早'} +${s.minutes / 60} 小时`).join('；')}`);
  for (const x of columns) log(`  ${x.table}.${x.column}：${x.rows} 行`);

  const [[hasDaily]] = await conn.query(
    "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('user_game_daily', 'game_history')");
  const daily = Number(hasDaily.n) === 2;
  const dailySum = async () => {
    const [[r]] = await conn.query('SELECT COUNT(*) AS n, SUM(rounds) AS rounds, SUM(wins) AS wins, SUM(delta) AS delta, SUM(rake) AS rake, SUM(turnover) AS turnover FROM user_game_daily');
    return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v || 0)]));
  };
  if (daily) report.daily = { before: await dailySum() };
  if (!apply) { log('（只是预览，没有修改；加 --apply 才执行）'); return report; }

  await conn.beginTransaction();
  try {
    if (daily) {
      // 1. 按换算前的日期（old_day）和换算后的日期（new_day）整理战绩
      await conn.query(`CREATE TEMPORARY TABLE tz_h AS
        SELECT uid, game, COALESCE(tier, 'normal') AS tier, practice, won, delta, rake,
               DATE(played_at) AS old_day, DATE(${shiftSql(table, 'played_at')}) AS new_day,
               ${shiftSql(table, 'played_at')} AS new_at, ABS(delta + rake) AS w
          FROM game_history`);
      // 2. 每个旧汇总行对应几局、权重合计
      await conn.query(`CREATE TEMPORARY TABLE tz_w AS
        SELECT old_day, uid, game, tier, practice, SUM(w) AS sw, COUNT(*) AS n FROM tz_h GROUP BY old_day, uid, game, tier, practice`);
      // 3. 按新日期重新汇总（流水按比例分摊原来那天的）
      await conn.query(`CREATE TEMPORARY TABLE tz_new AS
        SELECT h.new_day AS day, h.uid, h.game, h.tier, h.practice,
               COUNT(*) AS rounds, SUM(h.won) AS wins, SUM(h.delta) AS delta, SUM(h.rake) AS rake,
               ROUND(SUM(CASE WHEN d.day IS NULL THEN h.w WHEN w.sw > 0 THEN h.w * d.turnover / w.sw ELSE d.turnover / w.n END)) AS turnover,
               MAX(h.new_at) AS last_at
          FROM tz_h h
          JOIN tz_w w ON w.old_day = h.old_day AND ${DAILY_KEYS.map((k) => `w.${k} = h.${k}`).join(' AND ')}
          LEFT JOIN user_game_daily d ON d.day = h.old_day AND ${DAILY_KEYS.map((k) => `d.${k} = h.${k}`).join(' AND ')}
         GROUP BY h.new_day, h.uid, h.game, h.tier, h.practice`);
      // 4. 删掉有战绩对应的旧汇总行（没有对应战绩的保留）
      await conn.query(`DELETE d FROM user_game_daily d
        JOIN tz_w w ON w.old_day = d.day AND ${DAILY_KEYS.map((k) => `w.${k} = d.${k}`).join(' AND ')}`);
    }
    // 5. 换算所有 DATETIME 列（分区表的行会自动挪到对应的分区）
    const byTable = new Map();
    for (const x of columns) if (x.rows) byTable.set(x.table, [...(byTable.get(x.table) || []), x.column]);
    for (const [t, cs] of byTable) {
      const [r] = await conn.query(`UPDATE ${q(t)} SET ${cs.map((c) => `${q(c)} = ${shiftSql(table, q(c))}`).join(', ')}`);
      log(`  ✔ ${t}（${cs.join(', ')}）：${r.affectedRows} 行`);
    }
    if (daily) {
      // 6. 写入按新日期汇总的行（和保留下来的老行同一天时累加）
      await conn.query(`INSERT INTO user_game_daily (day, uid, game, tier, practice, rounds, wins, delta, rake, turnover, last_at)
        SELECT n.day, n.uid, n.game, n.tier, n.practice, n.rounds, n.wins, n.delta, n.rake, n.turnover, n.last_at FROM tz_new n
        ON DUPLICATE KEY UPDATE rounds = user_game_daily.rounds + n.rounds, wins = user_game_daily.wins + n.wins,
          delta = user_game_daily.delta + n.delta, rake = user_game_daily.rake + n.rake,
          turnover = user_game_daily.turnover + n.turnover, last_at = GREATEST(user_game_daily.last_at, n.last_at)`);
      await conn.query('DROP TEMPORARY TABLE tz_h, tz_w, tz_new');
      report.daily.after = await dailySum();
    }
    await conn.query("INSERT INTO meta (k, v) VALUES ('tzConverted', ?)", [JSON.stringify({ from, to, at: now.toISOString() })]);
    await conn.commit();
    report.applied = true;
  } catch (e) {
    await conn.rollback();
    throw e;
  }
  return report;
}
