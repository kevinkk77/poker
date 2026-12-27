/**
 * @file 按月分区的表的维护：提前建好后面几个月的分区，按保留天数整个 DROP 过期分区
 *
 * 分区表（迁移 022~024、027）：按时间列 RANGE COLUMNS 分区，分区名 p<YYYYMMDD> 表示“早于这一天”，
 * 最后一个是 pmax（MAXVALUE）。每次维护：
 *   - 从 pmax 里拆出到“本月 + ahead 个月”为止的月分区（REORGANIZE PARTITION pmax，pmax 里还没有这些月的数据时很快）；
 *   - 上界不晚于“现在 − 保留天数”的分区（里面全是过期数据）直接 DROP，比 DELETE 快得多、不产生大量 binlog。
 * 只删“整个分区都过期”的，所以实际保留时间在保留天数到多一个月之间。
 * 日期按本机时区（和 mysql2 写 DATETIME 用的时区一致）。
 */
import { logger } from './logger.js';

const log = logger('partition');

/** 某个日期所在月的 1 号（本地时区） */
const monthStart = (d) => new Date(d.getFullYear(), d.getMonth(), 1);
const addMonths = (d, n) => new Date(d.getFullYear(), d.getMonth() + n, 1);
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const nameOf = (d) => `p${ymd(d).replace(/-/g, '')}`;
/** p20270101 → Date；不是这个格式的（pmax 等）返回 null */
const boundOf = (name) => {
  const m = /^p(\d{4})(\d{2})(\d{2})$/.exec(name || '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};

/**
 * 算出要做的分区变更（纯函数，方便测试）。
 * @param {string[]} names 现有分区名（含 pmax）
 * @param {{now:Date, keepDays:number, ahead?:number}} opt keepDays ≤ 0 表示不删
 * @returns {{add: Date[], drop: string[]}} add：要从 pmax 拆出来的分区上界（升序）；drop：要删的分区
 */
export function planPartitions(names, { now, keepDays, ahead = 2 }) {
  const bounds = names.map(boundOf).filter(Boolean).sort((a, b) => a - b);
  const last = bounds.at(-1) || null;
  const add = [];
  if (names.includes('pmax')) {
    // 需要的上界：下个月 1 号 … 本月 + ahead + 1 个月的 1 号
    for (let k = 1; k <= ahead + 1; k++) {
      const b = addMonths(monthStart(now), k);
      if (!last || b > last) add.push(b);
    }
  }
  const drop = [];
  if (keepDays > 0) {
    const cutoff = new Date(now.getTime() - keepDays * 86400e3);
    // 至少留一个有上界的分区（MySQL 不允许删光；也留着给“老数据”兜底）
    for (const b of bounds.slice(0, -1)) if (b <= cutoff) drop.push(nameOf(b));
  }
  return { add, drop };
}

/**
 * 维护一张分区表。表没分区（老库还没跑迁移）时什么都不做。
 * @param {import('mysql2/promise').Pool} pool
 * @param {{table:string, keepDays:number}} spec
 * @param {{now?:Date, ahead?:number}} [opt]
 * @returns {Promise<{partitioned:boolean, added:string[], dropped:string[]}>}
 */
export async function maintainTable(pool, { table, keepDays }, { now = new Date(), ahead = 2 } = {}) {
  const [rows] = await pool.query(
    `SELECT PARTITION_NAME AS name FROM information_schema.PARTITIONS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND PARTITION_NAME IS NOT NULL`, [table]);
  const names = rows.map((r) => r.name);
  if (!names.length) return { partitioned: false, added: [], dropped: [] };
  const { add, drop } = planPartitions(names, { now, keepDays, ahead });
  if (add.length) {
    const parts = add.map((b) => `PARTITION ${nameOf(b)} VALUES LESS THAN ('${ymd(b)}')`);
    await pool.query(`ALTER TABLE \`${table}\` REORGANIZE PARTITION pmax INTO (${parts.join(', ')}, PARTITION pmax VALUES LESS THAN (MAXVALUE))`);
    log.info('新建分区', { table, parts: add.map(nameOf).join(',') });
  }
  if (drop.length) {
    await pool.query(`ALTER TABLE \`${table}\` DROP PARTITION ${drop.join(', ')}`);
    log.warn('删除过期分区', { table, parts: drop.join(','), keepDays });
  }
  return { partitioned: true, added: add.map(nameOf), dropped: drop };
}

/**
 * 维护所有分区表。某张表失败只记日志，不影响其他表。
 * @param {import('mysql2/promise').Pool} pool
 * @param {{historyDays:number, chatDays:number, sysDays:number}} keep 各类数据保留天数（≤ 0 不删）
 * @param {{now?:Date, ahead?:number}} [opt]
 */
export async function maintainPartitions(pool, { historyDays, chatDays, sysDays }, opt = {}) {
  const specs = [
    { table: 'game_history', keepDays: historyDays },
    { table: 'rounds', keepDays: historyDays },
    { table: 'chat_messages', keepDays: chatDays },
    { table: 'sys_messages', keepDays: sysDays },
  ];
  const out = {};
  for (const spec of specs) {
    try {
      out[spec.table] = await maintainTable(pool, spec, opt);
    } catch (e) {
      log.error('分区维护失败', { table: spec.table, err: e });
    }
  }
  return out;
}
