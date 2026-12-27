-- 022 战绩表按月分区（played_at）：过期数据整个分区 DROP，不再一批批 DELETE
--   分区表的主键必须包含分区列，所以主键改成 (id, played_at)。
--   p20261201 放 2026-12-01 之前的全部老数据；之后的月份分区由游戏服务启动后自动从 pmax 拆出来（src/partitions.js），
--   并按 HISTORY_KEEP_DAYS 删掉整个过期的分区。
ALTER TABLE game_history
  DROP PRIMARY KEY, ADD PRIMARY KEY (id, played_at)
  PARTITION BY RANGE COLUMNS (played_at) (
    PARTITION p20261201 VALUES LESS THAN ('2026-12-01'),
    PARTITION pmax VALUES LESS THAN (MAXVALUE)
  );
