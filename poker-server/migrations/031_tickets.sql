-- 031 客服工单：玩家遇到问题提交一个工单，客服在后台回复、结束（规则见 src/tickets.js）
--
-- 每个玩家同一时间最多一个没结束的工单（status <> 'closed'）；没结束的工单启动时读进内存，结束后不再修改。
-- id 由服务端生成（毫秒时间 × 1000 + 序号，递增）。往来消息在 ticket_messages（032）。
CREATE TABLE IF NOT EXISTS tickets (
  id          BIGINT UNSIGNED  NOT NULL               COMMENT '工单号（服务端生成，递增）',
  uid         INT UNSIGNED     NOT NULL               COMMENT '提交的玩家',
  category    VARCHAR(16)      NOT NULL               COMMENT '类型：recharge / withdraw / game / account / suggest / other',
  title       VARCHAR(100)     NOT NULL,
  status      VARCHAR(12)      NOT NULL               COMMENT 'open 等客服处理 / replied 客服已回复、等玩家 / closed 已结束',
  msgs        INT UNSIGNED     NOT NULL DEFAULT 0     COMMENT '消息条数',
  user_msgs   INT UNSIGNED     NOT NULL DEFAULT 0     COMMENT '其中玩家发的条数（有上限）',
  last_from   VARCHAR(8)       NOT NULL               COMMENT '最后一条消息是谁发的：user / admin / system',
  created_at  DATETIME(3)      NOT NULL,
  updated_at  DATETIME(3)      NOT NULL               COMMENT '最后一条消息的时间',
  closed_at   DATETIME(3)      NULL,
  closed_by   VARCHAR(32)      NULL                   COMMENT '谁结束的：user 玩家自己 / auto 超时自动结束 / 管理员用户名',
  PRIMARY KEY (id),
  KEY idx_uid_id (uid, id),
  KEY idx_status_updated (status, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='客服工单';
