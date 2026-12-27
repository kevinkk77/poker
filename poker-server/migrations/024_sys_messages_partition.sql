-- 024 系统消息按月分区（created_at），按 SYS_MSG_KEEP_DAYS 整个分区删掉过期的（见 src/partitions.js）
ALTER TABLE sys_messages
  DROP PRIMARY KEY, ADD PRIMARY KEY (id, created_at)
  PARTITION BY RANGE COLUMNS (created_at) (
    PARTITION p20261201 VALUES LESS THAN ('2026-12-01'),
    PARTITION pmax VALUES LESS THAN (MAXVALUE)
  );
