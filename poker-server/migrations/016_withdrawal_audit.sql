-- 016 提现审核：命中审核规则的提现先停在 audit（平台审核中），管理员通过后才提交 gwallet
ALTER TABLE withdrawals
  ADD COLUMN audit_reason VARCHAR(255) NULL COMMENT '进入审核的原因（命中的规则）' AFTER refunded,
  ADD COLUMN audit_by VARCHAR(32) NULL COMMENT '审核的管理员' AFTER audit_reason,
  ADD COLUMN audit_at DATETIME(3) NULL COMMENT '审核时间' AFTER audit_by;
