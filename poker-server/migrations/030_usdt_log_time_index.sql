-- 030 USDT 流水按时间查（后台收益报表按天汇总推荐返佣）
ALTER TABLE usdt_log ADD KEY idx_time_kind (created_at, kind);
