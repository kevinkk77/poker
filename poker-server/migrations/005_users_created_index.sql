-- 005 后台用户列表按注册时间倒序分页（WHERE bot = 0 ORDER BY created_at DESC），加索引避免十万级用户时全表排序
ALTER TABLE users ADD KEY idx_bot_created (bot, created_at);
