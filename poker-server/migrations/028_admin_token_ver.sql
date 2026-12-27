-- 028 管理员令牌版本：改密码、清认证器、停用、“退出所有设备”时 +1，之前签发的登录令牌全部失效
ALTER TABLE admins
  ADD COLUMN token_ver INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '登录令牌版本（令牌里的 v 不等于它就失效）' AFTER totp_secret;
