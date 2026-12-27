-- 029 趣豆流水按时间查（后台收益报表按天汇总小喇叭、赠送、后台调整）：原来只有 (uid, created_at)，按时间查要扫全表
ALTER TABLE coin_log ADD KEY idx_time_kind (created_at, kind);
