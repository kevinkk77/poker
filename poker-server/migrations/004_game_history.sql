-- 004 对局战绩单独成表（原来存在 users.extra 的 history 数组里，每个用户最多 100 条，每次结算都要整行重写）
--
-- 每局一行，只插入不更新。服务启动时会把老数据里 extra.history 的战绩挪进来（见 mysql-db.js 的 load）。
-- 按 HISTORY_KEEP_DAYS（默认 180 天）定期分批删除老记录。
CREATE TABLE IF NOT EXISTS game_history (
  id         BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
  uid        INT UNSIGNED     NOT NULL               COMMENT '用户 ID（只记真人）',
  game       VARCHAR(16)      NOT NULL               COMMENT '游戏 key，如 holdem / guandan',
  table_no   INT UNSIGNED     NULL                   COMMENT '桌号（老虎机是机号）',
  won        TINYINT(1)       NOT NULL DEFAULT 0     COMMENT '是否赢',
  delta      BIGINT           NOT NULL DEFAULT 0     COMMENT '本局趣豆输赢（不含入座费）',
  practice   TINYINT(1)       NOT NULL DEFAULT 0     COMMENT '人机对战（不结算）',
  played_at  DATETIME(3)      NOT NULL               COMMENT '结束时间',
  PRIMARY KEY (id),
  KEY idx_uid (uid),
  KEY idx_uid_game (uid, game),
  KEY idx_played_at (played_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='对局战绩';
