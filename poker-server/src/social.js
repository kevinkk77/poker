/**
 * @file 消息中心：系统消息、好友、玩家私信
 *
 * 系统消息：Notifier 在充值到账、提现结果、密码修改等时候调 system() 发一条（同时按需发邮件），
 *   存在 sys_messages 表；未读数在用户字段 sysUnread，打开系统消息时清零（sysReadAt 记下打开时间）。
 *
 * 好友：要对方同意才算（双向）。用户字段
 *   friends    好友 ID 列表（双方各存一份）
 *   friendIn   收到的好友申请 [{uid, at, text}]（最多 FRIEND_IN_MAX 条，旧的丢掉）
 *   friendOut  我发出、对方还没处理的申请（对方 ID 列表）
 *   对方也申请过我时，再申请直接成为好友。
 *
 * 私信：存在 chat_messages 表；会话列表在用户字段 chats：{ [对方 ID]: { sent, recv, unread, last: {text, at, from} } }
 *   （最多 CHATS_MAX 个会话，最久没说话的先丢）。发送规则：
 *   - 好友之间随便发；
 *   - 不是好友：对方回复过我（recv > 0）就能继续发，否则只能发一条（sent 0 → 1）；
 *   - 机器人、封禁的账号不能发也不能收；内容过小喇叭同一套敏感词（广告、联系方式、辱骂）。
 *
 * 推送（socket，经 lobby.emitToUser）：'msg:sys' 新系统消息、'msg:chat' 新私信、'friend' 好友申请 / 通过 / 删除。
 * 未读数（publicUser.unread）随 'me' 推送，顶栏角标用它。
 */
import { findBadWord } from './badwords.js';
import { logger } from './logger.js';

const log = logger('social');

/** 好友上限 */
export const FRIENDS_MAX = 200;
/** 收到的好友申请最多保留几条 */
export const FRIEND_IN_MAX = 50;
/** 会话列表最多几个 */
export const CHATS_MAX = 100;
/** 私信最多几个字 */
export const CHAT_MAX_LEN = 200;
/** 私信限频：每分钟最多几条 */
const CHAT_PER_MIN = 20;
/** 好友申请限频：每天最多几次 */
const FRIEND_REQ_PER_DAY = 30;

/** 按字符（emoji 算一个）计长度 */
const len = (s) => [...s].length;

/** 把用户转成别人能看到的样子（不含任何隐私） */
export const brief = (u) => (u ? { id: u.id, nickname: u.nickname, avatar: u.avatar, vip: u.vip || 0 } : null);

/** 未读数：系统消息、私信、待处理的好友申请（publicUser 用，随 'me' 推送） */
export function unreadOf(u) {
  const chat = Object.values(u?.chats || {}).reduce((n, c) => n + (c.unread || 0), 0);
  return { sys: u?.sysUnread || 0, chat, friend: (u?.friendIn || []).length };
}

export class SocialService {
  /**
   * @param {object} deps
   * @param {import('./mysql-db.js').MySqlDB} deps.db
   * @param {import('./lobby.js').Lobby} deps.lobby 推送、在线状态
   * @param {() => string[]} [deps.extraWords] 后台加的敏感词（和小喇叭共用）
   * @param {() => number} [deps.now]
   */
  constructor({ db, lobby, extraWords = () => [], now = Date.now }) {
    this.db = db;
    this.lobby = lobby;
    this.extraWords = extraWords;
    this.now = now;
    this.lastId = 0;
    /** 限频：key → 时间列表 */
    this.hits = new Map();
  }

  /** 递增的消息 ID：毫秒时间 × 1000 + 序号（重启后时间更大，不会重复） */
  nextId() {
    this.lastId = Math.max(this.now() * 1000, this.lastId + 1);
    return this.lastId;
  }

  /** 限频：windowMs 内最多 max 次；通过就记一次 */
  limited(key, max, windowMs) {
    const t = this.now();
    const list = (this.hits.get(key) || []).filter((x) => t - x < windowMs);
    if (list.length >= max) { this.hits.set(key, list); return true; }
    list.push(t);
    this.hits.set(key, list);
    return false;
  }

  /** 能互动的真人账号（不是机器人、没封禁） */
  human(uid) {
    const u = this.db.getUser(uid);
    return u && !u.bot && !u.banned ? u : null;
  }

  isFriend(a, b) {
    return (this.db.getUser(a)?.friends || []).includes(b);
  }

  /** 改了用户字段后推一次 'me'（未读数） */
  touch(uid) {
    this.lobby.markDirty(uid);
  }

  // ====================================================================
  // 系统消息
  // ====================================================================

  /**
   * 发一条系统消息
   * @param {number} uid
   * @param {string} kind
   * @param {string} title
   * @param {string} body
   */
  system(uid, kind, title, body) {
    const u = this.db.getUser(uid);
    if (!u || u.bot) return null;
    const m = { id: this.nextId(), uid, kind, title, body, at: this.now() };
    this.db.addSysMessage(m);
    this.db.updateUser(uid, { sysUnread: (u.sysUnread || 0) + 1 });
    this.touch(uid);
    this.lobby.emitToUser(uid, 'msg:sys', { id: m.id, kind, title, body, at: m.at });
    return m;
  }

  /** 系统消息列表（新的在前）。readAt：上次打开的时间，比它新的是“新消息” */
  async sysList(uid, { before } = {}) {
    const u = this.db.getUser(uid);
    const list = await this.db.getSysMessages(uid, { before: Number(before) || null, limit: 20 });
    return { list, readAt: u?.sysReadAt || 0, more: list.length === 20 };
  }

  /** 系统消息全部已读 */
  sysRead(uid) {
    const u = this.db.getUser(uid);
    if (!u) return;
    this.db.updateUser(uid, { sysUnread: 0, sysReadAt: this.now() });
    this.touch(uid);
  }

  // ====================================================================
  // 好友
  // ====================================================================

  /**
   * 按用户名找人（加好友、发私信用）；只返回昵称头像。
   * 不支持按数字 ID 找：ID 是递增的，能按 ID 查就能试出平台有多少用户（界面上也不显示 ID）。
   */
  find(me, q) {
    const s = String(q ?? '').trim();
    if (!s) return { error: '请输入对方的用户名' };
    const u = this.db.findByUsername(s);
    if (!u || u.bot) return { error: '找不到这个玩家' };
    if (u.id === me) return { error: '这是你自己' };
    return { user: { ...brief(u), friend: this.isFriend(me, u.id), online: this.lobby.isOnline(u.id) } };
  }

  /** 好友页的数据：好友（在线的在前）、收到的申请、我发出的申请 */
  friends(uid) {
    const u = this.db.getUser(uid);
    const view = (id) => {
      const f = this.db.getUser(id);
      return f ? { ...brief(f), online: this.lobby.isOnline(id) } : null;
    };
    const friends = (u.friends || []).map(view).filter(Boolean)
      .sort((a, b) => Number(b.online) - Number(a.online) || a.nickname.localeCompare(b.nickname, 'zh'));
    const incoming = (u.friendIn || []).map((r) => ({ ...view(r.uid), at: r.at, text: r.text || '' })).filter((r) => r.id);
    const outgoing = (u.friendOut || []).map(view).filter(Boolean);
    return { friends, incoming, outgoing, max: FRIENDS_MAX };
  }

  /**
   * 申请加好友（对方也申请过我的话直接成为好友）
   * @returns {{ok:true, friend?:true}|{error:string}}
   */
  requestFriend(me, target, text = '') {
    const u = this.human(me);
    if (!u) return { error: '账号不可用' };
    const t = this.human(Number(target));
    if (!t) return { error: '找不到这个玩家' };
    if (t.id === me) return { error: '不能加自己为好友' };
    if ((u.friends || []).includes(t.id)) return { error: '你们已经是好友了' };
    if ((u.friendIn || []).some((r) => r.uid === t.id)) return this.acceptFriend(me, t.id); // 对方也申请过我
    if ((u.friendOut || []).includes(t.id)) return { error: '已经申请过了，等对方同意吧' };
    if ((u.friends || []).length >= FRIENDS_MAX) return { error: `好友最多 ${FRIENDS_MAX} 个` };
    const note = String(text ?? '').trim().replace(/\s+/g, ' ');
    if (len(note) > 30) return { error: '附言最多 30 个字' };
    if (note) {
      const bad = findBadWord(note, this.extraWords());
      if (bad) return { error: `附言包含不允许发送的词语「${bad}」` };
    }
    if (this.limited(`freq:${me}`, FRIEND_REQ_PER_DAY, 86400e3)) return { error: '今天发出的好友申请太多了，明天再试' };
    const inList = [{ uid: me, at: this.now(), text: note }, ...(t.friendIn || []).filter((r) => r.uid !== me)].slice(0, FRIEND_IN_MAX);
    this.db.updateUser(t.id, { friendIn: inList });
    this.db.updateUser(me, { friendOut: [...(u.friendOut || []), t.id].slice(-FRIEND_IN_MAX) });
    this.touch(t.id);
    this.lobby.emitToUser(t.id, 'friend', { type: 'request', user: brief(u), text: note });
    log.info('好友申请', { uid: me, to: t.id });
    return { ok: true };
  }

  /** 同意好友申请 */
  acceptFriend(me, from) {
    const u = this.human(me);
    const f = this.human(Number(from));
    if (!u) return { error: '账号不可用' };
    if (!f || !(u.friendIn || []).some((r) => r.uid === f.id)) {
      this.dropRequest(me, Number(from));
      return { error: '申请已失效' };
    }
    if ((u.friends || []).length >= FRIENDS_MAX) return { error: `你的好友已经满 ${FRIENDS_MAX} 个了` };
    if ((f.friends || []).length >= FRIENDS_MAX) return { error: '对方的好友已经满了' };
    const add = (a, b) => {
      const x = this.db.getUser(a);
      this.db.updateUser(a, {
        friends: [...new Set([...(x.friends || []), b])],
        friendIn: (x.friendIn || []).filter((r) => r.uid !== b),
        friendOut: (x.friendOut || []).filter((id) => id !== b),
      });
      this.touch(a);
    };
    add(me, f.id);
    add(f.id, me);
    this.lobby.emitToUser(f.id, 'friend', { type: 'accepted', user: brief(u) });
    log.info('成为好友', { uid: me, friend: f.id });
    return { ok: true, friend: true };
  }

  /** 从收到的申请里去掉（拒绝 / 申请已失效） */
  dropRequest(me, from) {
    const u = this.db.getUser(me);
    if (u) this.db.updateUser(me, { friendIn: (u.friendIn || []).filter((r) => r.uid !== from) });
    const f = this.db.getUser(from);
    if (f) this.db.updateUser(from, { friendOut: (f.friendOut || []).filter((id) => id !== me) });
    this.touch(me);
  }

  /** 拒绝（对方不会收到通知，可以再申请） */
  rejectFriend(me, from) {
    this.dropRequest(me, Number(from));
    return { ok: true };
  }

  /** 删除好友（双方都删；私信记录保留，之后按陌生人规则） */
  removeFriend(me, other) {
    const o = Number(other);
    if (!this.isFriend(me, o)) return { error: '你们不是好友' };
    for (const [a, b] of [[me, o], [o, me]]) {
      const x = this.db.getUser(a);
      if (x) { this.db.updateUser(a, { friends: (x.friends || []).filter((id) => id !== b) }); this.touch(a); }
    }
    this.lobby.emitToUser(o, 'friend', { type: 'removed', user: brief(this.db.getUser(me)) });
    log.info('删除好友', { uid: me, friend: o });
    return { ok: true };
  }

  // ====================================================================
  // 私信
  // ====================================================================

  /**
   * 能不能给对方发私信
   * @returns {{ok:true}|{error:string, need?:'friend'}}
   */
  canSend(me, to) {
    if (!this.human(me)) return { error: '账号不可用' };
    const t = this.human(to);
    if (!t || to === me) return { error: '对方账号不可用' };
    if (this.isFriend(me, to)) return { ok: true };
    const c = this.db.getUser(me).chats?.[to];
    if (c?.recv > 0) return { ok: true }; // 对方回复过（给我发过）
    if (!(c?.sent > 0)) return { ok: true }; // 还没发过：可以发一条
    return { error: '你们还不是好友，对方回复之前只能发一条消息。可以先加对方为好友', need: 'friend' };
  }

  /** 更新一方的会话记录 */
  bumpChat(uid, other, patch, last) {
    const u = this.db.getUser(uid);
    const chats = { ...(u.chats || {}) };
    const c = { sent: 0, recv: 0, unread: 0, ...(chats[other] || {}) };
    for (const [k, v] of Object.entries(patch)) c[k] = (c[k] || 0) + v;
    c.last = last;
    chats[other] = c;
    // 会话太多：丢掉最久没说话的（不丢未读的）
    const keys = Object.keys(chats);
    if (keys.length > CHATS_MAX) {
      keys.filter((k) => !chats[k].unread).sort((a, b) => (chats[a].last?.at || 0) - (chats[b].last?.at || 0))
        .slice(0, keys.length - CHATS_MAX).forEach((k) => delete chats[k]);
    }
    this.db.updateUser(uid, { chats });
    this.touch(uid);
  }

  /**
   * 发私信
   * @returns {{ok:true, message:object}|{error:string, need?:string}}
   */
  send(me, to, raw) {
    to = Number(to);
    const text = String(raw ?? '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!text) return { error: '请输入消息内容' };
    if (len(text) > CHAT_MAX_LEN) return { error: `一条消息最多 ${CHAT_MAX_LEN} 个字` };
    const can = this.canSend(me, to);
    if (can.error) return can;
    const bad = findBadWord(text, this.extraWords());
    if (bad) {
      log.warn('私信敏感词拦截', { uid: me, to, word: bad });
      return { error: `消息包含不允许发送的词语「${bad}」，请修改后再发`, word: bad };
    }
    if (this.limited(`chat:${me}`, CHAT_PER_MIN, 60e3)) return { error: '发得太快了，休息一下再发' };
    const m = { id: this.nextId(), from: me, to, text, at: this.now() };
    this.db.addChatMessage(m);
    const last = { text: text.slice(0, 40), at: m.at, from: me };
    this.bumpChat(me, to, { sent: 1 }, last);
    this.bumpChat(to, me, { recv: 1, unread: 1 }, last);
    this.lobby.emitToUser(to, 'msg:chat', { message: m, user: brief(this.db.getUser(me)) });
    this.lobby.emitToUser(me, 'msg:chat', { message: m, user: brief(this.db.getUser(to)) }); // 自己别的设备也同步
    return { ok: true, message: m };
  }

  /** 会话列表（最近说话的在前） */
  chats(uid) {
    const u = this.db.getUser(uid);
    const friends = new Set(u.friends || []);
    return Object.entries(u.chats || {})
      .map(([id, c]) => {
        const o = this.db.getUser(Number(id));
        return o ? { ...brief(o), online: this.lobby.isOnline(o.id), friend: friends.has(o.id), unread: c.unread || 0, last: c.last || null } : null;
      })
      .filter(Boolean)
      .sort((a, b) => (b.last?.at || 0) - (a.last?.at || 0));
  }

  /**
   * 和某人的聊天记录（新的在前，翻页用 before），同时把这个会话标为已读
   * @returns {Promise<{user:object, list:object[], more:boolean, can:object}|{error:string}>}
   */
  async history(me, other, { before } = {}) {
    other = Number(other);
    const o = this.db.getUser(other);
    if (!o || o.bot || other === me) return { error: '找不到这个玩家' };
    const list = await this.db.getChatMessages(me, other, { before: Number(before) || null, limit: 30 });
    this.read(me, other);
    const can = this.canSend(me, other);
    return {
      user: { ...brief(o), online: this.lobby.isOnline(other), friend: this.isFriend(me, other) },
      list, more: list.length === 30,
      can: can.ok ? { ok: true } : { error: can.error, need: can.need || null },
      requested: (this.db.getUser(me).friendOut || []).includes(other),
    };
  }

  /** 会话已读 */
  read(me, other) {
    const u = this.db.getUser(me);
    const c = u?.chats?.[other];
    if (!c?.unread) return;
    this.db.updateUser(me, { chats: { ...u.chats, [other]: { ...c, unread: 0 } } });
    this.touch(me);
  }
}
