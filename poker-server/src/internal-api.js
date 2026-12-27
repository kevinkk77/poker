/**
 * @file 内部接口（挂在 /internal 下，给 poker-admin 后台服务调用，不给浏览器用）
 *
 * 为什么需要：游戏服务把玩家数据缓存在内存里，定时整行写回数据库。后台如果直接改 users 表，
 * 会被游戏服务下一次写回覆盖，游戏服务也不知道要把被封的人踢下线。所以：
 *   - 后台查列表、统计：直接读 MySQL
 *   - 后台要改玩家数据、要看实时状态、要管游戏和公告：调这里
 *
 * 接口一览（都要 X-Internal-Key）：
 *   GET  /internal/live                     在线用户 id、每个人所在的牌桌
 *   GET  /internal/users/:id                玩家详情（内存里的最新数据：余额、邮箱、推荐、打卡、在线、所在牌桌）
 *   POST /internal/users/:id/ban            封禁 / 解封 { banned }：封禁时离桌、踢下线
 *   POST /internal/users/:id/kick           踢下线（不封禁）
 *   POST /internal/users/:id/coins          调整趣豆 { delta, reason, admin }
 *   POST /internal/users/:id/password       重置密码，返回临时密码（只返回这一次），踢掉所有登录
 *   POST /internal/users/:id/email/unbind   解绑邮箱
 *   GET  /internal/games                    游戏列表：上下架、桌数、在玩人数
 *   POST /internal/games/:key               上架 / 下架 { hidden }
 *   GET  /internal/games/:key/tables        某游戏有人的桌子
 *   GET  /internal/rake                     各场次服务费基础费率 { rates, max, freeBelow }
 *   POST /internal/rake                     修改服务费费率 { rates: {normal, mid, high, vip} }
 *   POST /internal/rake-free                修改免服务费门槛 { freeBelow }（趣豆少于它的赢家不收服务费，0 = 不免）
 *   POST /internal/game-order               调整大厅游戏顺序 { order: ['guandan', …] }
 *   POST /internal/tables/:game/:id/dismiss 解散牌桌（不罚款、不判负）
 *   GET  /internal/announcements            系统公告列表（最多 10 条）
 *   POST /internal/announcements            发布 { text, level: info|warn }
 *   POST /internal/announcements/:id        修改 { text, level }
 *   POST /internal/announcements/:id/delete 删除
 *   GET  /internal/horns                    最近 50 条小喇叭
 *   POST /internal/horns/:id/delete         撤回小喇叭（不退趣豆）
 *   GET  /internal/horn-words               小喇叭敏感词：{ builtin 内置, custom 后台加的 }
 *   POST /internal/horn-words               替换后台加的词 { words: string[] | 一行一个 }
 *   POST /internal/users/:id/horn-mute      小喇叭禁言 { days: 1|3|7|30|0(永久), reason }，days 为 null = 解除
 *   POST /internal/users/:id/withdraw-audit 标记 / 取消“这个玩家的提现都要审核” { on }
 *   GET  /internal/withdraw-audit           提现审核规则 { rules }
 *   GET  /internal/chains                   开放的充提网络 { chains: ['tron', …] }（开放的链充值、提现都开放）
 *   POST /internal/chains                   修改开放的网络 { chains: ['tron', …] }，至少一条（关掉的链上的充值照常入账）
 *   POST /internal/withdraw-audit           修改提现审核规则 { rules: {on, minUsdt, newDays, dailyCount, first} }
 *   GET  /internal/withdraw-fees            各段位提现手续费 { fees: {normal: 5, …, legend: 1}, defaults }
 *   POST /internal/withdraw-fees            修改各段位提现手续费 { fees }（推荐返佣也按充值人的这个费率 6:2:2 分）
 *   POST /internal/withdrawals/:rid/approve 审核通过（提交 gwallet 出款）
 *   POST /internal/withdrawals/:rid/reject  审核拒绝（退回余额）{ reason }
 *   POST /internal/deposits/:id/resolve     人工处理未入账的充值 { action: credit|ignore, uid?, usdt?, note }
 *   POST /internal/tickets/:id/reply        客服回复工单 { text, close? }（close = true 回复后直接结束）
 *   POST /internal/tickets/:id/close        客服结束工单（不回复）
 *   GET  /internal/logs/dates               有错误日志的日期（新的在前）
 *   GET  /internal/logs?date&level&q&page&size  某天的错误日志（warn / error，新的在前，分页；见 shared/log-viewer.js）
 * 工单列表、详情后台直接读库（tickets / ticket_messages 表）；这两个接口写完先 flush 再返回，后台刷新马上能看到。
 * 公告、小喇叭的变化都立即推给所有在线玩家（notices.js）。
 * 游戏服务始终是玩家数据唯一的写入方。
 *
 * 认证：请求头 X-Internal-Key 必须等于环境变量 INTERNAL_API_KEY（两边配置同一个值）。
 * 没设置 INTERNAL_API_KEY 时整个 /internal 关闭（返回 404）。
 * 建议只在内网 / 本机开放，反向代理不要把 /internal 转发到公网。
 */
import crypto from 'node:crypto';
import express from 'express';
import { logger } from './logger.js';
import { hashPassword } from './auth.js';
import { ANNOUNCE_MAX } from '../../shared/currency.js';
import { RAKE_MAX } from '../../shared/rake.js';
import { chainsOpen, setChainsOpen } from './recharge.js';
import { withdrawFees, setWithdrawFees } from './withdraw.js';
import { WITHDRAW_FEE_DEFAULT } from '../../shared/vip.js';
import { listDates, queryErrors } from '../../shared/log-viewer.js';

const log = logger('admin');

/** 临时密码：10 位，字母数字混合（去掉容易看错的 0/O/1/l/I） */
function tempPassword() {
  const chars = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (;;) {
    const pw = Array.from(crypto.randomBytes(10), (b) => chars[b % chars.length]).join('');
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw) && /\d/.test(pw)) return pw;
  }
}

/** 常量时间比较，避免按响应时间猜密钥 */
function sameKey(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

/**
 * 创建内部接口路由
 * @param {object} deps
 * @param {string|undefined} deps.key INTERNAL_API_KEY
 * @param {object} deps.db 数据库（MySqlDB）
 * @param {import('./lobby.js').Lobby} deps.lobby
 * @param {(uid:number) => void} deps.kick 把某用户的所有连接踢下线
 * @param {import('./notices.js').NoticeService} deps.notices 系统公告、小喇叭
 * @param {string|null} [deps.logDir] 日志目录（错误日志查看用；null = 没写日志文件）
 */
/** 操作号去重的保留时间 */
export const OP_KEEP_MS = 10 * 60_000;
/** 相同操作号的请求最多等上一次处理多久 */
const OP_WAIT_MS = 30_000;

/**
 * 写操作去重：后台每次操作带一个操作号（请求头 X-Op-Id），超时重试时用同一个。
 * 同一个操作号只执行一次，之后（10 分钟内）再来直接返回第一次的结果；第一次还在处理时等它处理完。
 * 防止“其实已经执行了、只是响应慢了”时后台重试，把趣豆加两次、充值入账两次。
 */
export function idempotent({ now = Date.now } = {}) {
  const ops = new Map(); // 操作号 → { at, done, status, body, wait, resolve }
  return (req, res, next) => {
    const id = req.method === 'POST' ? String(req.get('x-op-id') || '') : '';
    if (!id || id.length > 64) return next();
    const t = now();
    for (const [k, o] of ops) if (o.done && t - o.at > OP_KEEP_MS) ops.delete(k);
    const old = ops.get(id);
    if (old) {
      const reply = () => (old.done ? res.status(old.status).json(old.body) : res.status(409).json({ error: '同一个操作还在处理中，请稍后刷新查看结果' }));
      if (old.done) return reply();
      return Promise.race([old.wait, new Promise((ok) => setTimeout(ok, OP_WAIT_MS).unref?.())]).then(reply);
    }
    const rec = { at: t, done: false };
    rec.wait = new Promise((ok) => { rec.resolve = ok; });
    ops.set(id, rec);
    const json = res.json.bind(res);
    res.json = (body) => {
      if (!rec.done) Object.assign(rec, { done: true, status: res.statusCode, body, at: now() });
      rec.resolve();
      return json(body);
    };
    next();
  };
}

export function createInternalRouter({ key, db, lobby, kick, notices, notifier = null, withdraw = null, recharge = null, tickets = null, logDir = null }) {
  const r = express.Router();
  r.use((req, res, next) => {
    if (!key) return res.status(404).end();
    if (!sameKey(req.get('x-internal-key') || '', key)) return res.status(401).json({ error: 'bad internal key' });
    next();
  });
  r.use(idempotent());

  /** 实时状态：在线用户 id、每个人所在的牌桌 */
  r.get('/live', (_req, res) => {
    const online = [...lobby.connections.entries()].filter(([, n]) => n > 0).map(([uid]) => uid);
    const tables = {};
    for (const [uid, t] of lobby.userTable) tables[uid] = { game: t.game, id: t.id };
    res.json({ online, tables });
  });

  /** 路径里的用户（真人）；找不到时已经回了 404，返回 null */
  const userOf = (req, res) => {
    const u = db.getUser(Number(req.params.id));
    if (!u || u.bot) { res.status(404).json({ error: '用户不存在' }); return null; }
    return u;
  };
  /** 操作人（后台管理员用户名，记日志用） */
  const who = (req) => String(req.body?.admin || req.get('x-admin') || '').slice(0, 32);

  /** 玩家详情：内存里的最新数据（MySQL 最多晚 300ms，这里是准的） */
  r.get('/users/:id', (req, res) => {
    const u = userOf(req, res);
    if (!u) return;
    const t = lobby.userTable.get(u.id);
    const up = u.referrer != null ? db.getUser(u.referrer) : null;
    res.json({
      user: {
        id: u.id, username: u.username, nickname: u.nickname, avatar: u.avatar, coins: u.coins ?? 0, usdt: u.usdt || 0,
        bonus: u.bonus || 0, redeemable: lobby.redeemable(u), // 余额里送的趣豆、能换回 USDT 的趣豆
        banned: !!u.banned, createdAt: u.createdAt || null,
        email: u.email || null, emailVerified: !!u.emailVerified,
        refCode: u.refCode || null, referrer: up ? { id: up.id, username: up.username, nickname: up.nickname } : null,
        downlines: db.downlinesOf(u.id).length, refEarned: u.refEarned || 0,
        checkinStreak: u.checkinStreak || 0, checkinDays: u.checkinDays || 0, lastCheckin: u.lastCheckin || null,
        totalNet: u.totalNet || 0, dayNet: u.dayNet || null, stats: u.stats || {},
        nickChangedAt: u.nickChangedAt || null,
        hornMute: u.hornMute || null, hornDay: u.hornDay || null, hornCount: u.hornCount || 0,
        regIp: u.regIp || null, lastIp: u.lastIp || null, withdrawAudit: !!u.withdrawAudit,
        online: (lobby.connections.get(u.id) || 0) > 0,
        table: t ? { game: t.game, id: t.id } : null,
      },
    });
  });

  /** 封禁 / 解封：{ banned: true|false }。封禁时先离桌（筹码照常退回），再踢下线 */
  r.post('/users/:id/ban', (req, res) => {
    const u = userOf(req, res);
    if (!u) return;
    const banned = !!req.body?.banned;
    const changed = !!u.banned !== banned;
    db.updateUser(u.id, { banned });
    if (changed) notifier?.banChanged(u.id, banned);
    log.warn(banned ? '封禁用户' : '解封用户', { uid: u.id, username: u.username, admin: who(req), ip: req.ip });
    if (banned) {
      lobby.leave(u.id);
      kick(u.id);
    }
    res.json({ ok: true, user: { id: u.id, banned: !!db.getUser(u.id).banned } });
  });

  /** 踢下线（不封禁；在牌桌上的按掉线处理，能重连回来） */
  r.post('/users/:id/kick', (req, res) => {
    const u = userOf(req, res);
    if (!u) return;
    kick(u.id);
    log.warn('踢下线', { uid: u.id, username: u.username, admin: who(req) });
    res.json({ ok: true });
  });

  /** 调整趣豆：{ delta: 正数加、负数扣, reason } */
  r.post('/users/:id/coins', (req, res) => {
    const u = userOf(req, res);
    if (!u) return;
    const delta = Number(req.body?.delta);
    const reason = String(req.body?.reason || '').trim().slice(0, 100);
    if (!reason) return res.status(400).json({ error: '请填写调整原因' });
    if (!Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > 100_000_000) return res.status(400).json({ error: '数量不对' });
    const r2 = lobby.adjustCoins(u.id, delta, { reason, admin: who(req) });
    if (r2.error) return res.status(400).json(r2);
    res.json(r2);
  });

  /** 重置密码：生成临时密码（只在这次返回），所有登录失效 */
  r.post('/users/:id/password', (req, res) => {
    const u = userOf(req, res);
    if (!u) return;
    const pw = tempPassword();
    const { salt, hash } = hashPassword(pw);
    db.updateUser(u.id, { salt, hash, pwdVer: (u.pwdVer ?? 0) + 1 });
    kick(u.id);
    notifier?.passwordChanged(u.id, 'admin');
    log.warn('重置密码', { uid: u.id, username: u.username, admin: who(req) });
    res.json({ ok: true, tempPassword: pw });
  });

  /** 解绑邮箱（玩家邮箱不能用了、找客服换绑时） */
  r.post('/users/:id/email/unbind', (req, res) => {
    const u = userOf(req, res);
    if (!u) return;
    const oldEmail = u.emailVerified ? u.email : null;
    db.updateUser(u.id, { email: null, emailVerified: false });
    lobby.markDirty(u.id);
    if (oldEmail) notifier?.emailUnbound(u.id, oldEmail);
    log.warn('解绑邮箱', { uid: u.id, username: u.username, admin: who(req) });
    res.json({ ok: true });
  });

  /** 游戏列表 */
  r.get('/games', (_req, res) => res.json({ games: lobby.adminGames() }));

  /** 上架 / 下架 */
  r.post('/games/:key', (req, res) => {
    const hidden = !!req.body?.hidden;
    const r2 = lobby.setHidden(req.params.key, hidden);
    if (r2.error) return res.status(404).json(r2);
    log.warn(hidden ? '下架游戏' : '上架游戏', { game: req.params.key, admin: who(req) });
    res.json({ ok: true, games: lobby.adminGames() });
  });

  /** 服务费基础费率 */
  r.get('/rake', (_req, res) => res.json({ rates: { ...lobby.rakeRates }, max: RAKE_MAX, freeBelow: lobby.rakeFreeBelow }));

  /** 免服务费门槛 */
  r.post('/rake-free', (req, res) => {
    const before = lobby.rakeFreeBelow;
    const r2 = lobby.setRakeFree(req.body?.freeBelow);
    if (r2.error) return res.status(400).json(r2);
    log.warn('修改免服务费门槛', { before, after: r2.freeBelow, admin: who(req) });
    res.json(r2);
  });

  /** 大厅游戏顺序 */
  r.post('/game-order', (req, res) => {
    const before = [...lobby.gameOrder];
    const r2 = lobby.setGameOrder(req.body?.order);
    if (r2.error) return res.status(400).json(r2);
    log.warn('调整游戏顺序', { before, after: r2.order, admin: who(req) });
    res.json({ ...r2, games: lobby.adminGames() });
  });

  /** 修改服务费基础费率（四个场次一起） */
  r.post('/rake', (req, res) => {
    const before = { ...lobby.rakeRates };
    const r2 = lobby.setRakeRates(req.body?.rates);
    if (r2.error) return res.status(400).json(r2);
    log.warn('修改服务费费率', { before, after: r2.rates, admin: who(req) });
    res.json(r2);
  });

  /** 某游戏有人的桌子 */
  r.get('/games/:key/tables', (req, res) => {
    const tables = lobby.adminTables(req.params.key);
    if (!tables) return res.status(404).json({ error: '游戏不存在' });
    res.json({ tables });
  });

  /** 解散牌桌 */
  r.post('/tables/:game/:id/dismiss', (req, res) => {
    const r2 = lobby.dismissTable(req.params.game, Number(req.params.id));
    if (r2.error) return res.status(404).json(r2);
    log.warn('解散牌桌', { game: req.params.game, table: Number(req.params.id), users: r2.users, admin: who(req) });
    res.json(r2);
  });

  /** 系统公告（最多 10 条）：增删改都立即推给所有在线玩家（notices.js） */
  const reply = (res, r2) => (r2.error ? res.status(r2.status || 400).json({ error: r2.error }) : res.json(r2));
  r.get('/announcements', (_req, res) => res.json({ list: notices.announcements(), max: ANNOUNCE_MAX }));
  r.post('/announcements', (req, res) => reply(res, notices.addAnnouncement({ text: req.body?.text, level: req.body?.level, by: who(req) })));
  r.post('/announcements/:id', (req, res) => reply(res, notices.updateAnnouncement(req.params.id, { text: req.body?.text, level: req.body?.level, by: who(req) })));
  r.post('/announcements/:id/delete', (req, res) => reply(res, notices.removeAnnouncement(req.params.id, who(req))));

  /** 小喇叭：最近 50 条、撤回、敏感词、禁言 */
  r.get('/horns', (_req, res) => res.json({ list: notices.horns() }));
  r.post('/horns/:id/delete', (req, res) => reply(res, notices.removeHorn(req.params.id, who(req))));
  r.get('/horn-words', (_req, res) => res.json(notices.wordLists()));
  r.post('/horn-words', (req, res) => reply(res, notices.setHornWords(req.body?.words, who(req))));
  r.post('/users/:id/horn-mute', (req, res) => {
    if (!userOf(req, res)) return;
    reply(res, notices.muteHorn(Number(req.params.id), { days: req.body?.days ?? null, reason: req.body?.reason, by: who(req) }));
  });

  /** 提现审核：规则、单个玩家强制审核、通过 / 拒绝 */
  const noWithdraw = (res) => { if (withdraw) return false; res.status(404).json({ error: '提现服务未启用' }); return true; };
  r.post('/users/:id/withdraw-audit', (req, res) => {
    const u = userOf(req, res);
    if (!u) return;
    const on = !!req.body?.on;
    db.updateUser(u.id, { withdrawAudit: on || undefined });
    log.warn(on ? '标记玩家提现要审核' : '取消玩家提现审核标记', { uid: u.id, admin: who(req) });
    res.json({ ok: true, on });
  });
  r.get('/withdraw-audit', (_req, res) => { if (!noWithdraw(res)) res.json({ rules: withdraw.auditRules() }); });
  r.post('/withdraw-audit', (req, res) => {
    if (noWithdraw(res)) return;
    const before = withdraw.auditRules();
    const r2 = withdraw.setAuditRules(req.body?.rules);
    if (!r2.error) log.warn('修改提现审核规则', { before, after: r2.rules, admin: who(req) });
    reply(res, r2);
  });
  /** 各段位提现手续费：没启用提现服务时也能改（推荐返佣也按它算） */
  r.get('/withdraw-fees', (_req, res) => res.json({ fees: withdrawFees(db), defaults: WITHDRAW_FEE_DEFAULT }));
  r.post('/withdraw-fees', (req, res) => {
    const before = withdrawFees(db);
    const r2 = setWithdrawFees(db, req.body?.fees);
    if (!r2.error) {
      log.warn('修改提现手续费', { before, after: r2.fees, admin: who(req) });
      lobby.flushLobby(); // 马上推给在线玩家（lobby:state 带 withdrawFees）
    }
    reply(res, r2);
  });
  /** 开放的充提网络 */
  r.get('/chains', (_req, res) => res.json({ chains: chainsOpen(db) }));

  /** 错误日志：游戏服务自己的 error-<日期>.log（后台“错误日志”页用） */
  r.get('/logs/dates', (_req, res) => res.json({ dates: listDates(logDir) }));
  r.get('/logs', (req, res) => {
    try {
      const q = req.query;
      res.json(queryErrors(logDir, { date: String(q.date || ''), level: String(q.level || ''), q: String(q.q || ''), page: Number(q.page) || 1, size: Number(q.size) || 20 }));
    } catch (e) {
      if (e.status !== 400) throw e;
      res.status(400).json({ error: e.message });
    }
  });
  r.post('/chains', (req, res) => {
    const before = chainsOpen(db);
    const r2 = setChainsOpen(db, req.body?.chains);
    if (!r2.error) log.warn('修改开放的充提网络', { before, after: r2.chains, admin: who(req) });
    reply(res, r2);
  });
  r.post('/withdrawals/:rid/approve', async (req, res) => {
    if (noWithdraw(res)) return;
    reply(res, await withdraw.approve(req.params.rid, who(req)));
  });
  r.post('/withdrawals/:rid/reject', async (req, res) => {
    if (noWithdraw(res)) return;
    reply(res, await withdraw.reject(req.params.rid, who(req), req.body?.reason));
  });

  /** 人工处理未入账的充值 */
  r.post('/deposits/:id/resolve', async (req, res) => {
    if (!recharge) return res.status(404).json({ error: '充值服务未启用' });
    const b = req.body || {};
    reply(res, await recharge.resolve(Number(req.params.id), { action: b.action, uid: b.uid, usdt: b.usdt, note: b.note, admin: who(req) }));
  });

  /** 客服工单：回复（可同时结束）、结束 */
  const ticketDone = async (res, r2) => {
    if (!r2.error) await db.flush?.().catch((e) => log.error('工单写库失败（稍后自动重试）', e));
    reply(res, r2);
  };
  r.post('/tickets/:id/reply', async (req, res) => {
    if (!tickets) return res.status(404).json({ error: '工单服务未启用' });
    await ticketDone(res, tickets.adminReply(req.params.id, { text: req.body?.text, close: !!req.body?.close, admin: who(req) }));
  });
  r.post('/tickets/:id/close', async (req, res) => {
    if (!tickets) return res.status(404).json({ error: '工单服务未启用' });
    await ticketDone(res, tickets.adminClose(req.params.id, { admin: who(req) }));
  });

  return r;
}
