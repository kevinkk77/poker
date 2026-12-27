-- 006 救济金功能已下线，删掉不再使用的 last_relief 列
ALTER TABLE users DROP COLUMN last_relief;
