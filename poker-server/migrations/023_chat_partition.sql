-- 023 私信按月分区（created_at），按 CHAT_KEEP_DAYS 整个分区删掉过期私信（见 src/partitions.js）
ALTER TABLE chat_messages
  DROP PRIMARY KEY, ADD PRIMARY KEY (id, created_at)
  PARTITION BY RANGE COLUMNS (created_at) (
    PARTITION p20261201 VALUES LESS THAN ('2026-12-01'),
    PARTITION pmax VALUES LESS THAN (MAXVALUE)
  );
