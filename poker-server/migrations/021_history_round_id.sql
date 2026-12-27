-- 021 战绩记上局号：同一局的所有玩家的战绩 round_id 相同，对应 rounds 表（027）
ALTER TABLE game_history
  ADD COLUMN round_id BIGINT UNSIGNED NULL COMMENT '局号（rounds.id；老数据为空）' AFTER id,
  ADD KEY idx_round (round_id);
