/**
 * @file 修改昵称 / 头像的规则
 *
 *   - 昵称、头像各自 7 天内只能改一次（VIP 黄金起 3 天、星钻起 1 天，shared/vip.js 的 profileCooldownMs）（注册时设定的不算；改成和现在一样的不算）
 *   - 昵称可以和别人重名（用户名才是唯一的），不能为空，最长 12 个字
 *
 * 用户字段 nickChangedAt / avatarChangedAt 记最近一次修改的时间（MySQL 存在 extra 列）。
 */
import { profileCooldownMs, vipPerks } from '../../shared/vip.js';

export const NICK_MAX = 12;
export const AVATAR_COUNT = 12;

/** 还要等多久（错误提示用，不依赖时区）：“3 天 5 小时”、“5 小时”、“20 分钟” */
function wait(ms) {
  const m = Math.ceil(ms / 60e3);
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d) return h ? `${d} 天 ${h} 小时` : `${d} 天`;
  return h ? `${h} 小时` : `${m} 分钟`;
}

/** 注册时的昵称：去掉首尾空格，最长 12 个字；没填就用用户名 */
export const registerNickname = (nickname, username) => String(nickname ?? '').trim().slice(0, NICK_MAX) || String(username).slice(0, NICK_MAX);

/**
 * 修改昵称 / 头像。
 * @param {import('./mysql-db.js').MySqlDB} db
 * @param {number} uid
 * @param {{nickname?:string, avatar?:number}} body
 * @param {number} [now]
 * @returns {{user:object}|{error:string}}
 */
export function updateProfile(db, uid, body, now = Date.now()) {
  const u = db.getUser(uid);
  if (!u) return { error: '用户不存在' };
  const patch = {};
  const gap = profileCooldownMs(u.vip || 0); // 普通玩家 7 天，VIP 更短
  const days = vipPerks(u.vip || 0).profileDays;
  if (body.nickname !== undefined) {
    const nick = String(body.nickname ?? '').trim();
    if (!nick) return { error: '昵称不能为空' };
    if ([...nick].length > NICK_MAX) return { error: `昵称最多 ${NICK_MAX} 个字` };
    if (nick !== u.nickname) {
      const next = (u.nickChangedAt || 0) + gap;
      if (u.nickChangedAt && now < next) return { error: `昵称 ${days} 天内只能修改一次，${wait(next - now)}后可以再改` };
      Object.assign(patch, { nickname: nick, nickChangedAt: now });
    }
  }
  if (body.avatar !== undefined) {
    const a = body.avatar;
    if (!Number.isInteger(a) || a < 0 || a >= AVATAR_COUNT) return { error: '头像不存在' };
    if (a !== u.avatar) {
      const next = (u.avatarChangedAt || 0) + gap;
      if (u.avatarChangedAt && now < next) return { error: `头像 ${days} 天内只能修改一次，${wait(next - now)}后可以再改` };
      Object.assign(patch, { avatar: a, avatarChangedAt: now });
    }
  }
  return { user: Object.keys(patch).length ? db.updateUser(uid, patch) : u };
}
