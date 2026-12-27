-- 012 系统消息：充值到账、提现结果、密码修改、返佣到账等站内通知（每个玩家自己的收件箱）
--
-- id 由服务端生成（毫秒时间 × 1000 + 序号，递增），只插入不更新；已读状态在用户记录里（sysReadAt / sysUnread）。
CREATE TABLE IF NOT EXISTS sys_messages (
  id         BIGINT UNSIGNED  NOT NULL               COMMENT '消息 ID（服务端生成，递增）',
  uid        INT UNSIGNED     NOT NULL               COMMENT '收件人',
  kind       VARCHAR(16)      NOT NULL               COMMENT '类型：deposit / withdraw / password / email / ban / referral',
  title      VARCHAR(100)     NOT NULL,
  body       TEXT             NULL,
  created_at DATETIME(3)      NOT NULL,
  PRIMARY KEY (id),
  KEY idx_uid_id (uid, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='系统消息';
