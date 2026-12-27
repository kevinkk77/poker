/**
 * @file 管理员密码哈希与登录令牌（只用 Node 内置 crypto）
 *
 *   - 密码：scrypt 加随机盐，和游戏服务的玩家密码同一种算法
 *   - 令牌："base64url(载荷).base64url(HMAC-SHA256 签名)"，载荷带过期时间；
 *     用后台自己的密钥（ADMIN_SECRET）签名，和游戏服务的玩家令牌互不通用
 */
import crypto from 'node:crypto';

/** 令牌有效期：12 小时（后台权限大，比玩家的 7 天短） */
const TOKEN_TTL_MS = 12 * 3600 * 1000;

/** 管理员用户名：3-32 位字母、数字或下划线 */
export const ADMIN_NAME_RE = /^[a-zA-Z0-9_]{3,32}$/;

/** 计算密码哈希；不传 salt 时随机生成 */
export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') };
}

/** 校验密码（恒定时间比较） */
export function verifyPassword(password, salt, hash) {
  const h = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return h.length === expected.length && crypto.timingSafeEqual(h, expected);
}

/** 签发令牌（ttl 默认 12 小时） */
export function signToken(payload, secret, now = Date.now(), ttl = TOKEN_TTL_MS) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: now + ttl })).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

/** 验证令牌：签名正确且没过期才返回载荷，否则 null */
export function verifyToken(token, secret, now = Date.now()) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const a = Buffer.from(sig || '');
  const b = Buffer.from(crypto.createHmac('sha256', secret).update(body).digest('base64url'));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    return payload.exp >= now ? payload : null;
  } catch {
    return null;
  }
}
