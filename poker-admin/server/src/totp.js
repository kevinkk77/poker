/**
 * @file 两步验证：TOTP（RFC 6238，30 秒一个 6 位数字，HMAC-SHA1）
 *
 * 和 Google Authenticator、Microsoft Authenticator、1Password、Authy 等通用。
 * 密钥 20 字节随机数，Base32 编码后存在 admins.totp_secret。
 * 校验时允许前后各差一个周期（手机时间差 30 秒以内），
 * 并且同一个管理员用过的周期不能再用（防止验证码被偷看后重放）。
 */
import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_MS = 30_000;

/** Base32 编码（不带 = 填充） */
export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Base32 解码（忽略空格、大小写和 = 填充） */
export function base32Decode(s) {
  const clean = String(s).toUpperCase().replace(/[\s=]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const c of clean) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) throw new Error('密钥格式不对');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** 新密钥（Base32） */
export const newSecret = () => base32Encode(crypto.randomBytes(20));

/** 某个周期的 6 位验证码 */
export function hotp(secret, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const n = (h.readUInt32BE(off) & 0x7fffffff) % 1_000_000;
  return String(n).padStart(6, '0');
}

/** 当前时间的验证码（测试用） */
export const totpNow = (secret, now = Date.now()) => hotp(secret, Math.floor(now / STEP_MS));

/**
 * 校验验证码
 * @returns {number|null} 对上的周期号（用来防重放），对不上返回 null
 */
export function verifyTotp(secret, code, now = Date.now(), window = 1) {
  const c = String(code ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c) || !secret) return null;
  const step = Math.floor(now / STEP_MS);
  for (let d = -window; d <= window; d++) {
    const a = Buffer.from(hotp(secret, step + d));
    if (crypto.timingSafeEqual(a, Buffer.from(c))) return step + d;
  }
  return null;
}

/** 认证器 App 扫码用的地址 */
export function otpauthUrl(secret, account, issuer = '趣玩后台') {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
