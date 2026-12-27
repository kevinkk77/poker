-- 025 每人每天每个游戏的对局汇总：后台概况、趋势、游戏统计、服务费、收益报表都从这里查，不再扫 game_history。
--   日期是数据库时区（和 game_history.played_at 的 DATE() 一致）。每局结算时累加（MySqlDB.queueAdd），长期保留。
CREATE TABLE IF NOT EXISTS user_game_daily (
  day      DATE             NOT NULL               COMMENT '日期（数据库时区）',
  uid      INT UNSIGNED     NOT NULL,
  game     VARCHAR(16)      NOT NULL,
  tier     VARCHAR(8)       NOT NULL DEFAULT 'normal' COMMENT '场次',
  practice TINYINT(1)       NOT NULL DEFAULT 0     COMMENT '人机对战（不结算）',
  rounds   INT UNSIGNED     NOT NULL DEFAULT 0     COMMENT '局数',
  wins     INT UNSIGNED     NOT NULL DEFAULT 0     COMMENT '赢的局数',
  delta    BIGINT           NOT NULL DEFAULT 0     COMMENT '净输赢（扣完服务费）',
  rake     BIGINT           NOT NULL DEFAULT 0     COMMENT '服务费',
  turnover BIGINT           NOT NULL DEFAULT 0     COMMENT '流水（输赢绝对值；和平台对赌的按下注额）',
  last_at  DATETIME(3)      NOT NULL               COMMENT '最近一局',
  PRIMARY KEY (day, uid, game, tier, practice),
  KEY idx_uid_day (uid, day),
  KEY idx_game_day (game, day)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='每人每天每游戏对局汇总';
