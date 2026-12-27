-- 010 USDT 流水：充值、提现以外的 USDT 余额变动（推荐返佣、USDT 换趣豆、趣豆换回 USDT）
--
-- 充值在 deposits、提现在 withdrawals，后台的“USDT 记录”把三张表合起来按时间显示。
-- 每次变动一行，只插入不更新，不定期删除。上线前的兑换、返佣在服务启动时从用户记录里补一次（balance 为空）。
CREATE TABLE IF NOT EXISTS usdt_log (
  id         BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
  uid        INT UNSIGNED     NOT NULL               COMMENT '用户 ID',
  kind       VARCHAR(16)      NOT NULL               COMMENT '类型：commission 返佣 / exchange USDT 换趣豆 / redeem 趣豆换回 USDT',
  delta      BIGINT           NOT NULL               COMMENT 'USDT 变化（0.001 USDT 单位），扣为负',
  balance    BIGINT           NULL                   COMMENT '变动后 USDT 余额（0.001 USDT 单位）；补的老记录为空',
  note       VARCHAR(100)     NULL                   COMMENT '说明',
  created_at DATETIME(3)      NOT NULL,
  PRIMARY KEY (id),
  KEY idx_uid_time (uid, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='USDT 流水（充值、提现以外）';
