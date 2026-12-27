-- 007 后台操作日志（poker-admin 读写，游戏服务不碰）：谁在什么时候对谁做了什么
CREATE TABLE IF NOT EXISTS admin_logs (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  admin_id    INT UNSIGNED    NOT NULL               COMMENT '操作的管理员 ID',
  admin_name  VARCHAR(32)     NOT NULL               COMMENT '操作的管理员用户名（冗余，管理员改名 / 删除后也能看）',
  action      VARCHAR(32)     NOT NULL               COMMENT '操作，如 ban / coins / game_hidden / announcement',
  target      VARCHAR(64)     NULL                   COMMENT '对象，如 user:12 / game:gomoku / table:gomoku:3',
  detail      JSON            NULL                   COMMENT '细节（数量、原因等）',
  ip          VARCHAR(64)     NULL,
  created_at  DATETIME(3)     NOT NULL,
  PRIMARY KEY (id),
  KEY idx_created (created_at),
  KEY idx_target (target),
  KEY idx_admin (admin_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='后台操作日志';
