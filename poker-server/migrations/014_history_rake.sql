-- 014 对局服务费：赢家按净盈利收的服务费，和这局所在的场次（后台按场次统计服务费用）
--
-- delta 从这次起是扣完服务费后的净输赢；rake 是服务费（输家、人机对战、和平台对赌的游戏为 0）。
-- 入座费同时取消，老数据里的入座费在 coin_log（kind = fee）。
ALTER TABLE game_history
  ADD COLUMN rake BIGINT NOT NULL DEFAULT 0 COMMENT '服务费（趣豆，赢家按净盈利收）' AFTER delta,
  ADD COLUMN tier VARCHAR(8) NULL COMMENT '场次 normal / mid / high / vip（老数据为空）' AFTER table_no;
