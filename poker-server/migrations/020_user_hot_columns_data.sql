-- 020 把 019 新增列的数据从 extra 搬过来，并从 extra 里删掉这些键
UPDATE users SET
  usdt      = CAST(NULLIF(extra->>'$.usdt', 'null') AS SIGNED),
  bonus     = CAST(NULLIF(extra->>'$.bonus', 'null') AS SIGNED),
  vip       = CAST(NULLIF(extra->>'$.vip', 'null') AS UNSIGNED),
  vip_flow  = CAST(NULLIF(extra->>'$.vipFlow', 'null') AS SIGNED),
  vip_paid  = CAST(NULLIF(extra->>'$.vipPaid', 'null') AS SIGNED),
  total_net = CAST(NULLIF(extra->>'$.totalNet', 'null') AS SIGNED),
  day_net   = extra->'$.dayNet',
  tasks     = extra->'$.tasks',
  held      = extra->'$.held',
  chats     = extra->'$.chats',
  email     = NULLIF(extra->>'$.email', 'null'),
  last_ip   = NULLIF(extra->>'$.lastIp', 'null'),
  referrer  = CAST(NULLIF(extra->>'$.referrer', 'null') AS UNSIGNED),
  extra     = JSON_REMOVE(extra, '$.usdt', '$.bonus', '$.vip', '$.vipFlow', '$.vipPaid', '$.totalNet', '$.dayNet',
                          '$.tasks', '$.held', '$.chats', '$.email', '$.lastIp', '$.referrer')
WHERE extra IS NOT NULL;
