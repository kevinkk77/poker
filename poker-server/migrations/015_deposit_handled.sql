-- 015 充值记录：后台人工处理（未入账的充值补入账 / 标记为已处理不入账）记下处理人和备注
ALTER TABLE deposits
  ADD COLUMN handled_by VARCHAR(32) NULL COMMENT '人工处理的管理员' AFTER credited_at,
  ADD COLUMN handle_note VARCHAR(255) NULL COMMENT '人工处理备注' AFTER handled_by;
