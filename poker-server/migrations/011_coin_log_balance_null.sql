-- 011 coin_log.balance 允许为空：上线前的兑换记录启动时补进来，当时的余额已经不知道了
ALTER TABLE coin_log MODIFY balance BIGINT NULL COMMENT '变动后余额；补的老记录为空';
