-- 032 客服工单的往来消息（只插入不更新）
--
-- sender：user 玩家 / admin 客服（admin 列记管理员用户名，玩家那边只显示“客服”）/ system 系统（如超时自动结束）
CREATE TABLE IF NOT EXISTS ticket_messages (
  id         BIGINT UNSIGNED  NOT NULL               COMMENT '消息 ID（服务端生成，递增）',
  ticket_id  BIGINT UNSIGNED  NOT NULL,
  uid        INT UNSIGNED     NOT NULL               COMMENT '工单所属的玩家',
  sender     VARCHAR(8)       NOT NULL               COMMENT 'user / admin / system',
  admin      VARCHAR(32)      NULL                   COMMENT '回复的管理员（sender = admin 时）',
  text       VARCHAR(2000)    NOT NULL,
  created_at DATETIME(3)      NOT NULL,
  PRIMARY KEY (id),
  KEY idx_ticket_id (ticket_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='客服工单消息';
