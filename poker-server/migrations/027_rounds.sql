-- 027 每一局一行（只记有真人、不是人机对战的局）：同局玩家的战绩 game_history.round_id 指向这里
--   每个玩家结算时累加（MySqlDB.queueAdd）：players 真人数、rake 服务费合计、vol 输赢绝对值合计（服务费前）。
--   按 started_at 月分区，和战绩一起按 HISTORY_KEEP_DAYS 删过期分区（src/partitions.js）。
CREATE TABLE IF NOT EXISTS rounds (
  id         BIGINT UNSIGNED NOT NULL               COMMENT '局号（毫秒 × 1000 + 序号，递增）',
  game       VARCHAR(16)     NOT NULL,
  table_no   INT UNSIGNED    NULL                   COMMENT '桌号',
  tier       VARCHAR(8)      NOT NULL DEFAULT 'normal',
  players    INT UNSIGNED    NOT NULL DEFAULT 0     COMMENT '真人数',
  rake       BIGINT          NOT NULL DEFAULT 0     COMMENT '服务费合计',
  vol        BIGINT          NOT NULL DEFAULT 0     COMMENT '输赢绝对值合计（服务费前）',
  started_at DATETIME(3)     NOT NULL               COMMENT '开局时间',
  ended_at   DATETIME(3)     NOT NULL               COMMENT '结算时间',
  PRIMARY KEY (id, started_at),
  KEY idx_game_started (game, started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='对局'
  PARTITION BY RANGE COLUMNS (started_at) (
    PARTITION p20261201 VALUES LESS THAN ('2026-12-01'),
    PARTITION pmax VALUES LESS THAN (MAXVALUE)
  );
