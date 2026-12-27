-- 018 真人同桌输赢（防互刷）：每天每对玩家（uid_a < uid_b）同桌了几局、趣豆从 a 流向 b 多少
--   每局结束时把输家输掉的趣豆按赢家赢的比例分给各赢家，算出两两之间的流向（服务费前）；人机对战、和平台对赌的游戏不算
CREATE TABLE IF NOT EXISTS pair_flow (
  day     DATE         NOT NULL               COMMENT '北京时间日期',
  uid_a   INT UNSIGNED NOT NULL               COMMENT 'ID 小的一方',
  uid_b   INT UNSIGNED NOT NULL               COMMENT 'ID 大的一方',
  rounds  INT UNSIGNED NOT NULL DEFAULT 0     COMMENT '同桌局数',
  flow    BIGINT       NOT NULL DEFAULT 0     COMMENT '净流向：正数 = a 输给 b，负数 = b 输给 a',
  vol     BIGINT       NOT NULL DEFAULT 0     COMMENT '两人之间往来总额（两个方向都算正数）',
  last_at DATETIME(3)  NOT NULL               COMMENT '最近一局',
  PRIMARY KEY (day, uid_a, uid_b),
  KEY idx_a (uid_a),
  KEY idx_b (uid_b)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='真人同桌输赢流向（防互刷）';
