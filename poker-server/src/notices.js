/**
 * @file 全服广播：系统公告（后台发布，最多 10 条）和小喇叭（玩家花趣豆发）
 *
 * 系统公告：存在 meta.announcements（新的在前），每条 { id, text, level: info|warn, at, by }。
 *   增删改都会向所有连接推送 'announcements' { list, added? }：大厅顶部轮流显示，
 *   新发布的那条（added）在客户端另外弹一次提示，牌桌上的玩家也能看到。
 *   老版本只有一条公告（meta.announcement），启动时自动转成列表。
 *
 * 小喇叭：玩家花趣豆发一条全服消息，次数和价格按 VIP 等级（shared/vip.js 的 hornQuota：普通玩家每天 1 次、200 趣豆，传奇 8 次、免费），
 *   每条最多 HORN_MAX_LEN（50）字。推送 'horn' { id, uid, name, avatar, text, at }，所有页面顶部滚动显示。
 *   最近 50 条存在 meta.horns，后台可以查看、撤回（推送 'horn:remove' { id }，不退趣豆）。
 *   用户字段 hornDay（最近一次发的日期）、hornCount（那天发了几次）。
 *   敏感词（badwords.js：内置词 + 后台加的 meta.hornWords）命中就拒发，不扣趣豆。
 *   禁言：用户字段 hornMute { until: 毫秒 | null（永久）, reason, by, at }，期间不能发小喇叭（不影响玩游戏）。
 */
import crypto from 'node:crypto';
import { logger } from './logger.js';
import { findBadWord, cleanWords, BUILTIN } from './badwords.js';
import { checkinDay, HORN_MAX_LEN, ANNOUNCE_MAX, ANNOUNCE_MAX_LEN } from '../../shared/currency.js';
import { hornQuota } from '../../shared/vip.js';

const log = logger('notice');
const HORN_KEEP = 50;

/** 去掉换行、连续空白，首尾空格 */
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
/** 按字符（不是 UTF-16 单元）计长度，emoji 算一个字 */
const len = (s) => [...s].length;
const newId = () => crypto.randomBytes(6).toString('hex');
/** 北京时间 YYYY-MM-DD HH:mm（提示文字用） */
const bjTime = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');

/** 禁言是否还有效 */
export const hornMuted = (u, now = Date.now()) => !!u?.hornMute && (u.hornMute.until == null || u.hornMute.until > now);
/** 禁言天数选项（0 = 永久） */
export const MUTE_DAYS = [1, 3, 7, 30, 0];

export class NoticeService {
  /**
   * @param {object} deps
   * @param {object} deps.db
   * @param {import('./lobby.js').Lobby} deps.lobby
   * @param {(event:string, data:any) => void} [deps.emit] 推给所有连接
   * @param {() => number} [deps.now]
   */
  constructor({ db, lobby, emit = () => {}, now = Date.now }) {
    Object.assign(this, { db, lobby, emit, now });
    // 老数据：单条公告 → 列表
    const old = db.getMeta('announcement');
    if (db.getMeta('announcements') == null && old?.text) {
      db.setMeta('announcements', [{ id: newId(), text: old.text, level: old.level === 'warn' ? 'warn' : 'info', at: old.at || now(), by: old.by || '' }]);
      db.setMeta('announcement', null);
    }
  }

  // ---------- 系统公告 ----------

  /** 当前公告（新的在前） */
  announcements() {
    return this.db.getMeta('announcements') || [];
  }

  saveAnnouncements(list, added) {
    this.db.setMeta('announcements', list);
    this.emit('announcements', added ? { list, added } : { list });
    return list;
  }

  /** 检查公告内容 */
  static checkAnnouncement(text, level) {
    const t = oneLine(text);
    if (!t) return { error: '请填写公告内容' };
    if (len(t) > ANNOUNCE_MAX_LEN) return { error: `公告最多 ${ANNOUNCE_MAX_LEN} 字` };
    return { text: t, level: level === 'warn' ? 'warn' : 'info' };
  }

  /** 发布一条（放在最前面） */
  addAnnouncement({ text, level, by = '' }) {
    const c = NoticeService.checkAnnouncement(text, level);
    if (c.error) return c;
    const list = this.announcements();
    if (list.length >= ANNOUNCE_MAX) return { error: `最多同时 ${ANNOUNCE_MAX} 条公告，请先删掉旧的` };
    const a = { id: newId(), text: c.text, level: c.level, at: this.now(), by };
    this.saveAnnouncements([a, ...list], a);
    log.warn('发布公告', { id: a.id, text: a.text, style: a.level, admin: by });
    return { ok: true, announcement: a, list: this.announcements() };
  }

  /** 修改一条（不重新弹提示） */
  updateAnnouncement(id, { text, level, by = '' }) {
    const c = NoticeService.checkAnnouncement(text, level);
    if (c.error) return c;
    const list = this.announcements();
    const i = list.findIndex((a) => a.id === id);
    if (i < 0) return { error: '公告不存在', status: 404 };
    const a = { ...list[i], text: c.text, level: c.level, updatedAt: this.now(), by: by || list[i].by };
    const next = list.slice();
    next[i] = a;
    this.saveAnnouncements(next);
    log.warn('修改公告', { id, text: a.text, style: a.level, admin: by });
    return { ok: true, announcement: a, list: next };
  }

  /** 删除一条 */
  removeAnnouncement(id, by = '') {
    const list = this.announcements();
    const a = list.find((x) => x.id === id);
    if (!a) return { error: '公告不存在', status: 404 };
    const next = this.saveAnnouncements(list.filter((x) => x.id !== id));
    log.warn('删除公告', { id, text: a.text, admin: by });
    return { ok: true, list: next };
  }

  // ---------- 小喇叭 ----------

  /** 最近的小喇叭（新的在前，最多 50 条） */
  horns() {
    return this.db.getMeta('horns') || [];
  }

  /**
   * 玩家发小喇叭：按 VIP 等级扣趣豆（星耀以上免费），推给所有在线玩家
   * @returns {{ok:true, horn:object, left:number}|{error:string}}
   */
  sendHorn(uid, rawText) {
    const u = this.db.getUser(uid);
    if (!u || u.bot) return { error: '用户不存在' };
    if (u.banned) return { error: '账号已被封禁' };
    const t = this.now();
    if (hornMuted(u, t)) {
      const m = u.hornMute;
      return { error: `你已被禁止使用小喇叭${m.until == null ? '（永久）' : `，到北京时间 ${bjTime(m.until)}`}${m.reason ? `，原因：${m.reason}` : ''}` };
    }
    const text = oneLine(rawText);
    if (!text) return { error: '请输入要广播的内容' };
    if (len(text) > HORN_MAX_LEN) return { error: `最多 ${HORN_MAX_LEN} 个字` };
    const bad = findBadWord(text, this.hornWords());
    if (bad) {
      log.warn('小喇叭敏感词拦截', { uid, username: u.username, text, word: bad });
      return { error: `内容包含不允许发送的词语「${bad}」，请修改后再发（没有扣趣豆）`, word: bad };
    }
    const day = checkinDay(t);
    const { limit, used, cost } = hornQuota(u, t); // 次数和价格按 VIP 等级
    if (used >= limit) return { error: `今天的 ${limit} 次小喇叭已经用完了，明天再来${limit < 8 ? '（VIP 等级越高次数越多）' : ''}` };
    if ((u.coins ?? 0) < cost) return { error: `趣豆不足：发一次小喇叭需要 ${cost} 趣豆` };

    if (cost > 0) {
      this.lobby.wallet.take(uid, cost); // 余额推送、趣豆流水日志都在钱包里
      this.lobby.useBonus(uid, cost);
      this.lobby.logCoins(uid, 'horn', -cost, text);
    }
    this.db.updateUser(uid, { hornDay: day, hornCount: used + 1 });
    this.lobby.markDirty(uid);
    const horn = { id: newId(), uid, name: u.nickname, avatar: u.avatar, text, at: t };
    this.db.setMeta('horns', [horn, ...this.horns()].slice(0, HORN_KEEP));
    this.emit('horn', horn);
    log.info('小喇叭', { uid, username: u.username, text, cost, count: used + 1 });
    return { ok: true, horn, left: limit - used - 1 };
  }

  // ---------- 敏感词、禁言 ----------

  /** 后台加的敏感词 */
  hornWords() {
    return this.db.getMeta('hornWords') || [];
  }

  /** 内置词 + 后台加的词（后台显示用） */
  wordLists() {
    return { builtin: BUILTIN, custom: this.hornWords() };
  }

  /** 整体替换后台词表（一行一个或逗号分隔；去空、去重） */
  setHornWords(list, by = '') {
    const words = cleanWords(list);
    this.db.setMeta('hornWords', words);
    log.warn('修改小喇叭敏感词', { count: words.length, admin: by });
    return { ok: true, ...this.wordLists() };
  }

  /**
   * 禁言 / 解除：days > 0 禁言几天，days === 0 永久，days == null 解除
   * @returns {{ok:true, hornMute:object|null}|{error:string, status?:number}}
   */
  muteHorn(uid, { days, reason = '', by = '' } = {}) {
    const u = this.db.getUser(uid);
    if (!u || u.bot) return { error: '用户不存在', status: 404 };
    let hornMute = null;
    if (days != null) {
      const d = Number(days);
      if (!MUTE_DAYS.includes(d)) return { error: `禁言天数只能是 ${MUTE_DAYS.filter(Boolean).join(' / ')} 天或永久` };
      const t = this.now();
      hornMute = { until: d === 0 ? null : t + d * 86400e3, reason: oneLine(reason).slice(0, 50), by, at: t };
    }
    this.db.updateUser(uid, { hornMute });
    this.lobby.markDirty(uid); // 推送给本人，喇叭弹窗里显示禁言状态
    log.warn(hornMute ? '小喇叭禁言' : '解除小喇叭禁言', { uid, username: u.username, days, reason: hornMute?.reason, admin: by });
    return { ok: true, hornMute };
  }

  /** 后台撤回一条小喇叭（不退趣豆）：客户端还在排队 / 正在显示的会被拿掉 */
  removeHorn(id, by = '') {
    const list = this.horns();
    const h = list.find((x) => x.id === id);
    if (!h) return { error: '这条小喇叭不存在（只保留最近 50 条）', status: 404 };
    this.db.setMeta('horns', list.filter((x) => x.id !== id));
    this.emit('horn:remove', { id });
    log.warn('撤回小喇叭', { id, uid: h.uid, text: h.text, admin: by });
    return { ok: true };
  }
}
