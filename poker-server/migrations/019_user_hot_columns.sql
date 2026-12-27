-- 019 用户表：把每局都会变、后台常查的字段从 extra JSON 拆成独立列
--   拆出来以后每局结算只写变了的列（不再整行重写 extra），后台排序、统计也不用再解析 JSON。
--   都允许 NULL（NULL = 没有这个字段，和原来 extra 里没有一致）。数据搬迁见 020。
ALTER TABLE users
  ADD COLUMN usdt      BIGINT           NULL COMMENT 'USDT 余额（0.001 USDT 单位）' AFTER coins,
  ADD COLUMN bonus     BIGINT           NULL COMMENT '余额里赠送的部分（不能换回 USDT）' AFTER usdt,
  ADD COLUMN vip       TINYINT UNSIGNED NULL COMMENT 'VIP 等级' AFTER bonus,
  ADD COLUMN vip_flow  BIGINT           NULL COMMENT 'VIP 累计游戏流水（趣豆）' AFTER vip,
  ADD COLUMN vip_paid  BIGINT           NULL COMMENT 'VIP 累计充值（0.001 USDT 单位）' AFTER vip_flow,
  ADD COLUMN total_net BIGINT           NULL COMMENT '总输赢（总赢豆榜）' AFTER vip_paid,
  ADD COLUMN day_net   JSON             NULL COMMENT '当日输赢 { day, net }（今日赢豆榜）' AFTER total_net,
  ADD COLUMN tasks     JSON             NULL COMMENT '每日任务进度' AFTER day_net,
  ADD COLUMN held      JSON             NULL COMMENT '押在牌桌上的趣豆 { 游戏:桌号: 数额 }，崩溃后启动时退回' AFTER tasks,
  ADD COLUMN chats     JSON             NULL COMMENT '私信会话索引和未读数' AFTER held,
  ADD COLUMN email     VARCHAR(128)     NULL COMMENT '绑定的邮箱' AFTER chats,
  ADD COLUMN last_ip   VARCHAR(45)      NULL COMMENT '最近一次登录 / 连接的 IP' AFTER email,
  ADD COLUMN referrer  INT UNSIGNED     NULL COMMENT '直属推荐人 ID' AFTER last_ip,
  ADD KEY idx_referrer (referrer),
  ADD KEY idx_vip (vip);
