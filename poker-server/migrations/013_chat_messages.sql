-- 013 玩家私信（好友之间；陌生人在对方回复前只能发一条，规则见 src/social.js）
--
-- pair = 两个用户 ID 小的在前，如 "3:17"，一次查出两人之间的全部消息。只插入不更新；未读数在用户记录里（chats）。
CREATE TABLE IF NOT EXISTS chat_messages (
  id         BIGINT UNSIGNED  NOT NULL               COMMENT '消息 ID（服务端生成，递增）',
  pair       VARCHAR(24)      NOT NULL               COMMENT '会话：小 ID:大 ID',
  from_uid   INT UNSIGNED     NOT NULL,
  to_uid     INT UNSIGNED     NOT NULL,
  text       VARCHAR(1000)    NOT NULL,
  created_at DATETIME(3)      NOT NULL,
  PRIMARY KEY (id),
  KEY idx_pair_id (pair, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='玩家私信';
