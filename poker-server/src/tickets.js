/**
 * @file 客服工单：玩家遇到问题提交一个工单，客服在后台回复、结束
 *
 * 规则：
 *   - 每个玩家同一时间最多一个没结束的工单（用户字段 ticket = 这个工单的 id）；结束了才能提交新的。
 *   - 状态：open 等客服处理 → 客服回复后 replied → 玩家再回复又变回 open；任何时候都可以 closed（结束后不能再改）。
 *   - 结束的方式：玩家自己点“问题已解决”（closedBy = 'user'）；客服处理完结束（closedBy = 管理员用户名）；
 *     客服回复后玩家 TICKET_AUTO_CLOSE_DAYS 天没回应，自动结束（closedBy = 'auto'，sweep() 每分钟检查一次）。
 *   - 玩家那边看不到是哪个管理员回复的，只显示“客服”。
 *   - 限频：每人 24 小时内最多提交 CREATE_PER_DAY 个工单；回复每分钟最多 REPLY_PER_MIN 条；
 *     一个工单里玩家最多 TICKET_USER_MSGS_MAX 条消息。
 *
 * 存储：没结束的工单在内存里（db.openTicket / putTicket），改动都是同步的；结束的只在库里（tickets 表），
 *   消息在 ticket_messages 表（db.addTicketMessage / getTicketMessages）。
 * 通知：客服回复、结束时给玩家发一条站内系统消息（kind 'ticket'），并推 socket 'ticket' {id, status}。
 */
import {
  TICKET_CATEGORIES, TICKET_TITLE_MIN, TICKET_TITLE_MAX, TICKET_TEXT_MIN, TICKET_TEXT_MAX, TICKET_ADMIN_TEXT_MAX,
  TICKET_USER_MSGS_MAX, TICKET_AUTO_CLOSE_DAYS,
} from '../../shared/tickets.js';
import { logger } from './logger.js';

const log = logger('ticket');

/** 每人 24 小时内最多提交几个工单 */
const CREATE_PER_DAY = 5;
/** 回复限频：每分钟最多几条 */
const REPLY_PER_MIN = 10;
/** 玩家“我的工单”里最多列几个 */
const LIST_MAX = 20;

/** 按字符（emoji 算一个）计长度 */
const len = (s) => [...s].length;

/** 整理输入：统一换行、去掉首尾空白、连续空行最多留一个 */
const clean = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** 给玩家看的发送方：管理员一律显示成“客服”（staff），不暴露用户名 */
const whoFor = (sender) => (sender === 'admin' ? 'staff' : sender);

/** 给玩家看的工单 */
export function ticketView(t) {
  if (!t) return null;
  return {
    id: t.id, category: t.category, title: t.title, status: t.status, msgs: t.msgs, lastFrom: whoFor(t.lastFrom),
    createdAt: t.createdAt, updatedAt: t.updatedAt, closedAt: t.closedAt ?? null,
    closedBy: t.closedBy == null ? null : (t.closedBy === 'user' || t.closedBy === 'auto' ? t.closedBy : 'staff'),
  };
}

export class TicketService {
  /**
   * @param {object} deps
   * @param {import('./mysql-db.js').MySqlDB} deps.db
   * @param {import('./lobby.js').Lobby} deps.lobby 推送（emitToUser）
   * @param {import('./social.js').SocialService} [deps.social] 站内系统消息
   * @param {() => number} [deps.now]
   */
  constructor({ db, lobby, social = null, now = Date.now }) {
    this.db = db;
    this.lobby = lobby;
    this.social = social;
    this.now = now;
    this.lastId = 0;
    this.hits = new Map();
  }

  /** 递增的 ID：毫秒时间 × 1000 + 序号（重启后时间更大，不会重复） */
  nextId() {
    this.lastId = Math.max(this.now() * 1000, this.lastId + 1);
    return this.lastId;
  }

  /** 限频：windowMs 内最多 max 次；没超就记一次 */
  limited(key, max, windowMs) {
    const t = this.now();
    const list = (this.hits.get(key) || []).filter((x) => t - x < windowMs);
    if (list.length >= max) { this.hits.set(key, list); return true; }
    list.push(t);
    this.hits.set(key, list);
    return false;
  }

  /** 玩家当前没结束的工单（没有返回 null） */
  active(uid) {
    const u = this.db.getUser(uid);
    const t = u?.ticket ? this.db.openTicket(u.ticket) : null;
    return t && t.uid === uid ? t : null;
  }

  /** 加一条消息并更新工单（status 不传则不变） */
  post(t, { sender, admin = null, text, status }) {
    const at = this.now();
    this.db.addTicketMessage({ id: this.nextId(), ticket: t.id, uid: t.uid, sender, admin, text, at });
    t.msgs = (t.msgs || 0) + 1;
    t.lastFrom = sender;
    t.updatedAt = at;
    if (status) t.status = status;
    if (sender === 'user') t.userMsgs = (t.userMsgs || 0) + 1;
  }

  /** 结束工单：移出内存、清掉玩家的 ticket 字段 */
  finish(t, by) {
    t.status = 'closed';
    t.closedAt = this.now();
    t.closedBy = by;
    this.db.putTicket(t);
    if (this.db.getUser(t.uid)?.ticket === t.id) this.db.updateUser(t.uid, { ticket: null });
  }

  /** 通知玩家：站内系统消息 + socket */
  tell(t, title, body) {
    this.social?.system(t.uid, 'ticket', title, body);
    this.lobby?.emitToUser?.(t.uid, 'ticket', { id: t.id, status: t.status });
  }

  // ---------- 玩家 ----------

  /** 我的工单：当前没结束的（active）+ 最近的工单列表（含没结束的） */
  async mine(uid) {
    const list = await this.db.ticketsOf(uid, { limit: LIST_MAX });
    return { active: ticketView(this.active(uid)), list: list.map(ticketView) };
  }

  /** 一个工单的详情和全部消息（只能看自己的） */
  async detail(uid, id) {
    const t = await this.db.getTicket(Number(id));
    if (!t || t.uid !== uid) return { error: '工单不存在' };
    const msgs = await this.db.getTicketMessages(t.id);
    return { ticket: ticketView(t), messages: msgs.map((m) => ({ id: m.id, from: whoFor(m.sender), text: m.text, at: m.at })) };
  }

  /** 提交工单 */
  create(uid, { category, title, text } = {}) {
    const u = this.db.getUser(uid);
    if (!u || u.bot) return { error: '用户不存在' };
    const cur = this.active(uid);
    if (cur) return { error: '你还有一个工单没有结束，请等它处理完（或自己结束）后再提交新的', active: ticketView(cur) };
    if (!TICKET_CATEGORIES.some((c) => c.key === category)) return { error: '请选择问题类型' };
    const ti = clean(title).replace(/\s+/g, ' ');
    const tx = clean(text);
    if (len(ti) < TICKET_TITLE_MIN || len(ti) > TICKET_TITLE_MAX) return { error: `标题 ${TICKET_TITLE_MIN}～${TICKET_TITLE_MAX} 个字` };
    if (len(tx) < TICKET_TEXT_MIN) return { error: `问题描述至少 ${TICKET_TEXT_MIN} 个字，写清楚发生了什么、什么时候、涉及的金额等` };
    if (len(tx) > TICKET_TEXT_MAX) return { error: `问题描述最多 ${TICKET_TEXT_MAX} 个字` };
    if (this.limited(`create:${uid}`, CREATE_PER_DAY, 86400e3)) return { error: '今天提交的工单太多了，明天再试' };
    const at = this.now();
    const t = { id: this.nextId(), uid, category, title: ti, status: 'open', msgs: 0, userMsgs: 0, lastFrom: 'user', createdAt: at, updatedAt: at, closedAt: null, closedBy: null };
    this.post(t, { sender: 'user', text: tx });
    this.db.putTicket(t);
    this.db.updateUser(uid, { ticket: t.id });
    log.info('提交工单', { uid, ticket: t.id, category });
    return { ticket: ticketView(t) };
  }

  /** 玩家补充 / 回复 */
  reply(uid, id, text) {
    const t = this.db.openTicket(Number(id));
    if (!t || t.uid !== uid) return { error: '工单不存在或已经结束' };
    const tx = clean(text);
    if (!tx) return { error: '请输入内容' };
    if (len(tx) > TICKET_TEXT_MAX) return { error: `最多 ${TICKET_TEXT_MAX} 个字` };
    if ((t.userMsgs || 0) >= TICKET_USER_MSGS_MAX) return { error: `这个工单的消息已经太多了，请等客服回复；问题不一样的话可以结束它再提交新的` };
    if (this.limited(`reply:${uid}`, REPLY_PER_MIN, 60_000)) return { error: '发送太频繁，请稍后再试' };
    this.post(t, { sender: 'user', text: tx, status: 'open' });
    this.db.putTicket(t);
    return { ticket: ticketView(t) };
  }

  /** 玩家自己结束（问题已解决 / 不需要了） */
  close(uid, id) {
    const t = this.db.openTicket(Number(id));
    if (!t || t.uid !== uid) return { error: '工单不存在或已经结束' };
    this.finish(t, 'user');
    log.info('玩家结束工单', { uid, ticket: t.id });
    return { ticket: ticketView(t) };
  }

  // ---------- 客服（后台经 /internal 调用） ----------

  /**
   * 客服回复；close = true 时回复后直接结束
   * @param {number} id
   * @param {{text:string, admin:string, close?:boolean}} opt
   */
  adminReply(id, { text, admin, close = false } = {}) {
    const t = this.db.openTicket(Number(id));
    if (!t) return { error: '工单不存在或已经结束', status: 404 };
    const tx = clean(text);
    if (!tx) return { error: '请输入回复内容' };
    if (len(tx) > TICKET_ADMIN_TEXT_MAX) return { error: `最多 ${TICKET_ADMIN_TEXT_MAX} 个字` };
    const by = String(admin || 'admin').slice(0, 32);
    this.post(t, { sender: 'admin', admin: by, text: tx, status: 'replied' });
    if (close) {
      this.finish(t, by);
      this.tell(t, '你的工单已处理完毕', `工单「${t.title}」客服已回复并结束：\n\n${tx}\n\n如果问题还没解决，可以在「个人中心 · 客服」重新提交。`);
    } else {
      this.db.putTicket(t);
      this.tell(t, '客服回复了你的工单', `工单「${t.title}」有新回复，到「个人中心 · 客服」查看和回复。`);
    }
    log.info(close ? '客服回复并结束工单' : '客服回复工单', { ticket: t.id, uid: t.uid, admin: by });
    return { ticket: { ...t } };
  }

  /** 客服直接结束（不回复） */
  adminClose(id, { admin } = {}) {
    const t = this.db.openTicket(Number(id));
    if (!t) return { error: '工单不存在或已经结束', status: 404 };
    const by = String(admin || 'admin').slice(0, 32);
    this.finish(t, by);
    this.tell(t, '你的工单已结束', `工单「${t.title}」已由客服结束。如果问题还没解决，可以在「个人中心 · 客服」重新提交。`);
    log.info('客服结束工单', { ticket: t.id, uid: t.uid, admin: by });
    return { ticket: { ...t } };
  }

  /** 客服回复后玩家 TICKET_AUTO_CLOSE_DAYS 天没回应的工单自动结束（index.js 每分钟调一次） */
  sweep() {
    const limit = this.now() - TICKET_AUTO_CLOSE_DAYS * 86400e3;
    let n = 0;
    for (const t of this.db.openTickets()) {
      if (t.status !== 'replied' || t.updatedAt > limit) continue;
      this.post(t, { sender: 'system', text: `客服回复后 ${TICKET_AUTO_CLOSE_DAYS} 天没有收到你的回复，工单自动结束。` });
      this.finish(t, 'auto');
      this.tell(t, '你的工单已自动结束', `工单「${t.title}」客服回复后 ${TICKET_AUTO_CLOSE_DAYS} 天没有收到你的回复，已自动结束。如果问题还没解决，可以在「个人中心 · 客服」重新提交。`);
      n++;
    }
    if (n) log.info('自动结束工单', { n });
    return n;
  }
}
