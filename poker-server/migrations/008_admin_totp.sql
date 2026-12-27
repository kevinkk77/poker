-- 008 后台管理员两步验证（认证器 App 的 6 位验证码）：存 TOTP 密钥（Base32），NULL = 还没绑定
--
-- 没绑定的管理员登录时必须先扫码绑定；用 npm run admin:create 重置密码时会一起清掉，用于手机丢了的情况。
ALTER TABLE admins ADD COLUMN totp_secret VARCHAR(64) NULL COMMENT 'TOTP 密钥（Base32），NULL = 未绑定' AFTER hash;
