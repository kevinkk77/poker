-- 009 趣豆流水：对局输赢以外的趣豆变动（注册赠送、入座费、打卡、任务、后台调整、小喇叭、和 USDT 互换）
--
-- 对局输赢在 game_history 里，后台的“趣豆记录”把两张表合起来按时间显示。
-- 每次变动一行，只插入不更新，不定期删除。
CREATE TABLE IF NOT EXISTS coin_log (
  id         BIGINT UNSIGNED  NOT NULL AUTO_INCREMENT,
  uid        INT UNSIGNED     NOT NULL               COMMENT '用户 ID（只记真人）',
  kind       VARCHAR(16)      NOT NULL               COMMENT '类型：register / fee / checkin / task / admin / horn / exchange（USDT 换趣豆）/ redeem（趣豆换 USDT）',
  delta      BIGINT           NOT NULL               COMMENT '趣豆变化，扣为负',
  balance    BIGINT           NOT NULL               COMMENT '变动后余额',
  note       VARCHAR(100)     NULL                   COMMENT '说明，如桌号、任务名、调整原因、兑换的 USDT 数',
  created_at DATETIME(3)      NOT NULL,
  PRIMARY KEY (id),
  KEY idx_uid_time (uid, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='趣豆流水（对局以外）';
