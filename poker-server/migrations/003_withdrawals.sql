-- 003 USDT 提现记录（通过 gwallet 转出，按我们的 requestId 去重）
--
-- 用户发起提现时先扣 USDT 余额、写这张表，再调 gwallet；
-- 只有 gwallet 明确没建单（400）、或结果为 failed / rejected 时才把余额退回（refunded 标记只退一次）。
CREATE TABLE IF NOT EXISTS withdrawals (
  request_id    VARCHAR(64)     NOT NULL               COMMENT '我们的提现单号（gwallet 的幂等键）',
  uid           INT UNSIGNED    NOT NULL               COMMENT '用户 ID',
  chain         VARCHAR(16)     NOT NULL               COMMENT 'eth / bsc / tron',
  token         VARCHAR(16)     NOT NULL DEFAULT 'USDT',
  to_addr       VARCHAR(64)     NOT NULL               COMMENT '收款地址',
  units         BIGINT UNSIGNED NOT NULL               COMMENT '扣除的 USDT 余额（0.001 USDT 单位）',
  fee           BIGINT UNSIGNED NOT NULL               COMMENT '手续费（0.001 USDT 单位）',
  net           BIGINT UNSIGNED NOT NULL               COMMENT '实际到账（0.001 USDT 单位）',
  amount        VARCHAR(40)     NOT NULL               COMMENT '发给 gwallet 的到账金额字符串',
  status        VARCHAR(16)     NOT NULL               COMMENT 'submitting / review / pending / sending / manual / done / failed / rejected / refused',
  withdrawal_id BIGINT UNSIGNED NULL                   COMMENT 'gwallet 的 withdrawalId',
  tx_hash       VARCHAR(100)    NULL,
  reason        VARCHAR(255)    NULL                   COMMENT '失败 / 拒绝原因',
  refunded      TINYINT(1)      NOT NULL DEFAULT 0     COMMENT '是否已退回余额',
  created_at    DATETIME(3)     NOT NULL,
  updated_at    DATETIME(3)     NULL,
  PRIMARY KEY (request_id),
  KEY idx_uid (uid),
  KEY idx_status (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='USDT 提现';
