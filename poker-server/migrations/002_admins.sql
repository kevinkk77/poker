-- 002 后台管理员账号（poker-admin 使用，和玩家账号分开）
--
-- 账号用 poker-admin 的 npm run admin:create 创建；密码用 scrypt 加盐哈希。
-- 这张表只由 poker-admin 读写，游戏服务（poker-server）不读。
CREATE TABLE IF NOT EXISTS admins (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  username      VARCHAR(32)  NOT NULL                COMMENT '登录名（不区分大小写唯一）',
  salt          CHAR(32)     NOT NULL                COMMENT '密码盐',
  hash          CHAR(128)    NOT NULL                COMMENT 'scrypt 密码哈希',
  disabled      TINYINT(1)   NOT NULL DEFAULT 0      COMMENT '是否停用',
  created_at    DATETIME(3)  NOT NULL                COMMENT '创建时间',
  last_login_at DATETIME(3)  NULL                    COMMENT '最近登录时间',
  PRIMARY KEY (id),
  UNIQUE KEY uk_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='后台管理员';
