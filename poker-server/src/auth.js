/**
 * @file 账号安全：密码哈希与登录令牌
 *
 * 只用 Node 内置的 crypto 模块，不依赖第三方库：
 *   - 密码：scrypt 加随机盐哈希后保存，数据库中不保存明文密码；
 *   - 令牌：类似 JWT 的格式 “base64url(载荷).base64url(HMAC-SHA256 签名)”，
 *           载荷中带过期时间，服务端用密钥验证签名，无需在服务器保存会话。
 */
import crypto from 'node:crypto';

/** 令牌有效期：7 天 */
const TOKEN_TTL_MS = 7 * 24 * 3600 * 1000;

/**
 * 计算密码哈希。
 * @param {string} password 明文密码
 * @param {string} [salt] 盐（16 字节随机数的十六进制）；不传则随机生成（注册时）
 * @returns {{salt:string, hash:string}} 两者都需要保存到数据库
 */
export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

/**
 * 校验密码。使用 timingSafeEqual 做恒定时间比较，防止通过响应时间猜测哈希。
 * @returns {boolean} 密码是否正确
 */
export function verifyPassword(password, salt, hash) {
  const h = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return h.length === expected.length && crypto.timingSafeEqual(h, expected);
}

/** 字符串 → base64url 编码 */
const b64 = (s) => Buffer.from(s).toString('base64url');

/**
 * 签发令牌。
 * @param {object} payload 载荷，如 { uid: 1 }；会自动加上过期时间 exp
 * @param {string} secret 签名密钥
 * @returns {string} 令牌字符串
 */
export function signToken(payload, secret) {
  const body = b64(JSON.stringify({ ...payload, exp: Date.now() + TOKEN_TTL_MS }));
  const sig = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${sig}`;
}

/**
 * 验证令牌：签名正确且未过期才返回载荷。
 * @param {string} token 令牌
 * @param {string} secret 签名密钥
 * @returns {object|null} 载荷；无效、被篡改或已过期返回 null
 */
export function verifyToken(token, secret) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', secret).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * 令牌是否还有效：
 *   - 版本 v = 用户的 pwdVer：改密码时 pwdVer +1，之前签发的令牌全部失效；
 *   - 会话 s = 用户的 sess：每次登录（注册、登录、重设密码）换一个新的 sess，同一账号只保留最后登录的那个设备，
 *     别的设备上的令牌随之失效（单点登录）。用户还没有 sess（上线这个功能前登录的）时不检查。
 * @returns {boolean} 令牌载荷是否属于这个用户的当前版本和当前会话
 */
export const tokenCurrent = (payload, user) => (payload.v ?? 0) === (user.pwdVer ?? 0) && (!user.sess || payload.s === user.sess);

/** 新的登录会话号（存到用户字段 sess、写进令牌的 s） */
export const newSession = () => crypto.randomBytes(8).toString('hex');

/** 用户名规则：3-20 位字母、数字或下划线 */
export const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;
