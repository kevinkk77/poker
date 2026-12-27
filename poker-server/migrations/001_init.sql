-- 001 初始表结构：users、deposits、meta
--
-- 用 CREATE TABLE IF NOT EXISTS：迁移系统上线前已经建过表的库也能安全执行。
-- 已执行过的迁移文件不要再改；要改表结构请新建迁移：npm run migrate:new -- 名称

-- 用户（真人和机器人）
CREATE TABLE IF NOT EXISTS users (
  id                INT UNSIGNED     NOT NULL                COMMENT '用户 ID（服务端分配，自增）',
  username          VARCHAR(32)      NOT NULL                COMMENT '登录名（不区分大小写唯一）；机器人以 # 开头',
  nickname          VARCHAR(32)      NOT NULL DEFAULT ''     COMMENT '昵称',
  salt              CHAR(32)         NULL                    COMMENT '密码盐（机器人没有密码）',
  hash              CHAR(128)        NULL                    COMMENT 'scrypt 密码哈希',
  avatar            TINYINT UNSIGNED NOT NULL DEFAULT 0      COMMENT '头像编号',
  coins             BIGINT           NOT NULL DEFAULT 0      COMMENT '趣豆余额',
  role              VARCHAR(16)      NULL                    COMMENT 'admin = 管理员',
  banned            TINYINT(1)       NOT NULL DEFAULT 0      COMMENT '是否封禁',
  bot               TINYINT(1)       NOT NULL DEFAULT 0      COMMENT '是否机器人',
  stats             JSON             NULL                    COMMENT '各游戏战绩 { game: { played, won } }',
  deposit_addresses JSON             NULL                    COMMENT 'gwallet 充值地址缓存 { eth, bsc, tron }',
  last_relief       VARCHAR(10)      NULL                    COMMENT '最近领救济金的日期 YYYY-MM-DD（UTC）',
  created_at        DATETIME(3)      NULL                    COMMENT '注册时间',
  extra             JSON             NULL                    COMMENT '其他字段（以后新增的用户字段先放这里）',
  PRIMARY KEY (id),
  UNIQUE KEY uk_username (username),
  KEY idx_coins (coins)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用户';

-- USDT 充值记录（来自 gwallet，按 depositId 去重）
CREATE TABLE IF NOT EXISTS deposits (
  deposit_id  BIGINT UNSIGNED NOT NULL  COMMENT 'gwallet 的 depositId',
  uid         INT UNSIGNED    NULL      COMMENT '入账的用户 ID；找不到用户时为空',
  user_id     VARCHAR(128)    NOT NULL DEFAULT '' COMMENT 'gwallet 推送里的 userId 原文',
  chain       VARCHAR(16)     NULL      COMMENT 'eth / bsc / tron',
  token       VARCHAR(16)     NULL      COMMENT 'USDT / USDC',
  amount      VARCHAR(80)     NULL      COMMENT '金额（代币单位，十进制字符串）',
  amount_raw  VARCHAR(80)     NULL      COMMENT '链上最小单位整数',
  tx_hash     VARCHAR(100)    NULL,
  log_index   INT             NULL,
  from_addr   VARCHAR(64)     NULL,
  to_addr     VARCHAR(64)     NULL,
  block_time  VARCHAR(40)     NULL      COMMENT '区块时间（gwallet 原文）',
  beans       BIGINT          NOT NULL DEFAULT 0 COMMENT '加的趣豆',
  status      VARCHAR(32)     NOT NULL  COMMENT 'credited 已入账；其他为未入账原因',
  received_at DATETIME(3)     NULL      COMMENT '收到时间',
  credited_at DATETIME(3)     NULL      COMMENT '入账时间',
  PRIMARY KEY (deposit_id),
  KEY idx_uid (uid),
  KEY idx_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='USDT 充值记录';

-- 杂项键值（比如 gwalletCursor 充值对账进度）
CREATE TABLE IF NOT EXISTS meta (
  k VARCHAR(64) NOT NULL,
  v JSON        NULL,
  PRIMARY KEY (k)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='杂项键值';
