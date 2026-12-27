-- 017 玩家登录 IP：注册、登录、每次连上游戏服务都记一下，后台按 IP 查同一个人的多个账号
CREATE TABLE IF NOT EXISTS user_ips (
  uid      INT UNSIGNED NOT NULL              COMMENT '用户 ID',
  ip       VARCHAR(45)  NOT NULL              COMMENT 'IPv4 / IPv6',
  first_at DATETIME(3)  NOT NULL              COMMENT '第一次出现',
  last_at  DATETIME(3)  NOT NULL              COMMENT '最近一次出现',
  times    INT UNSIGNED NOT NULL DEFAULT 1    COMMENT '出现次数（注册、登录、连接）',
  PRIMARY KEY (uid, ip),
  KEY idx_ip (ip),
  KEY idx_last (last_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='玩家登录 IP';
