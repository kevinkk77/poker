/**
 * @file 邮箱：个人中心绑定（要验证码）、忘记密码（发验证码到绑定的邮箱后重设密码）
 *
 * 用户字段：email（小写）、emailVerified（是否通过验证码验证过；MySQL 存在 extra 列）。
 *   - 注册时不填邮箱；注册后在个人中心“设置”里绑定 / 更换：先发验证码到新邮箱，填对才保存，emailVerified = true
 *   - 已绑定的邮箱全服唯一：别人已经绑定的邮箱不能再绑定
 *   - 忘记密码：只认绑定（验证过）的邮箱。填用户名 + 邮箱，两者对得上才发码（为了不泄露“某用户名用的是哪个邮箱”，
 *     对不上也提示“已发送”，并且照样按用户名限频）；填对验证码后设新密码（同样的密码规则），pwdVer + 1 让其他设备上的登录失效
 *
 *   - 提现：验证码发到绑定（验证过）的邮箱，没绑定的要先绑定；邮件里写明网络、地址、数量，验证码只对这一笔有效
 *     （scope = 网络 + 地址 + 数量，改了要重新获取）；提现申请时校验（sendWithdrawCode / checkWithdrawCode）
 *
 * 验证码：6 位数字，10 分钟有效，最多试 5 次；同一个账号 60 秒内只能发一次，每天最多 10 封。只存在内存里（重启后失效）。
 */
import crypto from 'node:crypto';
import { passwordProblem } from '../../shared/password.js';
import { hashPassword } from './auth.js';
import { logger } from './logger.js';

const log = logger('mail');

export const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const CODE_TTL = 10 * 60e3;
const RESEND_MS = 60e3;
const DAILY_MAX = 10;
const MAX_TRIES = 5;

/** 统一成小写、去空格；格式不对返回 null */
export function normalizeEmail(s) {
  const e = String(s ?? '').trim().toLowerCase();
  return e.length <= 100 && EMAIL_RE.test(e) ? e : null;
}

/** 打码显示：ab***@qq.com */
export const maskEmail = (e) => (e ? e.replace(/^(.{1,2})[^@]*(@.*)$/, (_, a, b) => `${a}***${b}`) : null);

export class EmailService {
  /**
   * @param {object} deps
   * @param {import('./mysql-db.js').MySqlDB} deps.db
   * @param {ReturnType<import('./mailer.js').createMailer>} deps.mailer
   * @param {() => number} [deps.now]
   * @param {() => string} [deps.genCode] 测试用
   */
  constructor({ db, mailer, notifier = null, now = Date.now, genCode }) {
    this.db = db;
    /** 通知邮件（Notifier）：换绑邮箱时通知旧邮箱、找回密码后通知 */
    this.notifier = notifier;
    this.mailer = mailer;
    this.now = now;
    this.genCode = genCode || (() => String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'));
    this.codes = new Map(); // `${purpose}:${uid}` → { code, email, expires, tries }
    this.sent = new Map(); // uid → 发送时间列表（限频）
  }

  get enabled() {
    return this.mailer.enabled;
  }

  /** 邮箱是否已被别的账号验证绑定 */
  taken(email, exceptUid = null) {
    return this.db.usersByEmail(email).some((u) => u.id !== exceptUid && u.emailVerified && u.email === email);
  }

  /** 限频检查，通过就记一次（key：绑定用用户 id，找回密码用 reset:用户名） */
  throttle(uid) {
    const t = this.now();
    const list = (this.sent.get(uid) || []).filter((x) => t - x < 86400e3);
    if (list.length && t - list[list.length - 1] < RESEND_MS) {
      return `发送太频繁，请 ${Math.ceil((RESEND_MS - (t - list[list.length - 1])) / 1000)} 秒后再试`;
    }
    if (list.length >= DAILY_MAX) return '今天发送的验证码太多了，明天再试';
    list.push(t);
    this.sent.set(uid, list);
    return null;
  }

  /**
   * @param {{scope?:string, detail?:string, tail?:string}} [opt] scope：验证码只对这个范围有效（提现绑定网络 + 地址 + 数量）；
   *   detail：邮件里附带的操作详情；tail：替换默认的结尾提示；title：邮件标题里的用途（默认同 what）
   */
  async sendCode(purpose, uid, email, what, { scope = null, detail = '', tail = '', title = what } = {}) {
    const code = this.genCode();
    this.codes.set(`${purpose}:${uid}`, { code, email, scope, expires: this.now() + CODE_TTL, tries: 0 });
    await this.mailer.send({
      to: email,
      subject: `【趣玩游戏大厅】${title}验证码 ${code}`,
      text: `你正在${what}，验证码是 ${code}，10 分钟内有效。\n\n${detail ? `${detail}\n\n` : ''}${tail || '如果不是你本人操作，请忽略这封邮件，不要把验证码告诉任何人。'}`,
    });
  }

  /** 校验验证码；对了就作废（只能用一次）。scope 要和发码时的一样（没有 scope 的用途都是 null） */
  checkCode(purpose, uid, email, code, scope = null) {
    const key = `${purpose}:${uid}`;
    const c = this.codes.get(key);
    if (!c || c.email !== email || this.now() > c.expires) return '验证码不对或已过期，请重新获取';
    if ((c.scope ?? null) !== scope) return '提现信息和获取验证码时不一致（网络、地址或数量改过），请重新获取验证码';
    if (++c.tries > MAX_TRIES) { this.codes.delete(key); return '错误次数太多，请重新获取验证码'; }
    if (String(code ?? '').trim() !== c.code) return '验证码不对';
    this.codes.delete(key);
    return null;
  }

  /** 绑定 / 更换邮箱：第一步，发验证码到新邮箱 */
  async sendBindCode(uid, raw) {
    if (!this.enabled) return { error: '邮件服务未开启，请联系管理员' };
    const email = normalizeEmail(raw);
    if (!email) return { error: '邮箱格式不对' };
    const u = this.db.getUser(uid);
    if (u.emailVerified && u.email === email) return { error: '已经绑定了这个邮箱' };
    if (this.taken(email, uid)) return { error: '这个邮箱已被其他账号绑定' };
    const slow = this.throttle(uid);
    if (slow) return { error: slow };
    try {
      await this.sendCode('bind', uid, email, '绑定邮箱');
    } catch (e) {
      log.error('验证码邮件发送失败', e);
      return { error: '验证码发送失败，请检查邮箱地址或稍后再试' };
    }
    return { ok: true };
  }

  /** 绑定 / 更换邮箱：第二步，填验证码 */
  bind(uid, raw, code) {
    const email = normalizeEmail(raw);
    if (!email) return { error: '邮箱格式不对' };
    const bad = this.checkCode('bind', uid, email, code);
    if (bad) return { error: bad };
    if (this.taken(email, uid)) return { error: '这个邮箱已被其他账号绑定' };
    const old = this.db.getUser(uid);
    const oldEmail = old.emailVerified && old.email !== email ? old.email : null;
    const user = this.db.updateUser(uid, { email, emailVerified: true });
    if (oldEmail) this.notifier?.emailChanged(uid, oldEmail, email); // 发到旧邮箱：不是本人换的能及时发现
    return { user };
  }

  /**
   * 提现：发验证码到已绑定的邮箱，邮件里写明这笔提现的网络、地址、数量。验证码只对这一笔有效（scope）。
   * 没绑定（或没验证）的返回 needEmail，前端引导去绑定。
   * @param {number} uid
   * @param {{scope:string, chainName:string, to:string, amount:string, fee:string, net:string}} w 提现信息（数量是格式化好的 USDT）
   */
  async sendWithdrawCode(uid, w) {
    if (!this.enabled) return { error: '邮件服务未开启，暂时无法提现，请联系客服' };
    const u = this.db.getUser(uid);
    if (!u?.emailVerified || !u.email) return { error: '提现需要邮箱验证，请先绑定邮箱', needEmail: true };
    const slow = this.throttle(uid);
    if (slow) return { error: slow };
    try {
      await this.sendCode('withdraw', uid, u.email, '申请提现', {
        title: '提现',
        scope: w.scope,
        detail: `提现信息：\n  网络：${w.chainName}\n  收款地址：${w.to}\n  提现数量：${w.amount} USDT（手续费 ${w.fee} USDT，实际到账 ${w.net} USDT）\n\n`
          + '请核对以上信息。验证码只能用于这一笔提现，改了网络、地址或数量需要重新获取。',
        tail: '如果不是你本人操作，说明你的账号可能已经被盗：不要把验证码告诉任何人，并立即修改登录密码。',
      });
    } catch (e) {
      log.error('验证码邮件发送失败', e);
      return { error: '验证码发送失败，请稍后再试' };
    }
    return { ok: true, email: maskEmail(u.email) };
  }

  /**
   * 提现：校验邮箱验证码（对了就作废）。提现的其他条件都通过后才调用，免得因为金额填错白白用掉验证码。
   * @returns {string|null} 错误信息
   */
  checkWithdrawCode(uid, code, scope) {
    const u = this.db.getUser(uid);
    if (!u?.emailVerified || !u.email) return '提现需要邮箱验证，请先绑定邮箱';
    if (!String(code ?? '').trim()) return '请输入邮箱验证码';
    return this.checkCode('withdraw', uid, u.email, code, scope);
  }

  /** 忘记密码：第一步。用户名和邮箱对得上才真的发；对不上也返回 ok（不泄露账号的邮箱） */
  async sendResetCode(username, raw) {
    if (!this.enabled) return { error: '邮件服务未开启，请联系管理员找回密码' };
    const email = normalizeEmail(raw);
    if (!email) return { error: '邮箱格式不对' };
    const name = String(username || '').trim().toLowerCase();
    if (!name) return { error: '请填写用户名' };
    // 按用户名限频，不管对不对得上（否则“对上了才限频”会暴露邮箱是否正确）
    const slow = this.throttle(`reset:${name}`);
    if (slow) return { error: slow };
    const u = this.db.findByUsername(name);
    if (!u || u.bot || !u.emailVerified || u.email !== email) return { ok: true };
    try {
      await this.sendCode('reset', u.id, email, '找回密码');
    } catch (e) {
      log.error('验证码邮件发送失败', e);
      return { error: '验证码发送失败，请稍后再试' };
    }
    return { ok: true };
  }

  /** 忘记密码：第二步，验证码 + 新密码 */
  reset(username, raw, code, password) {
    // 先查新密码（不消耗验证码，也不会因为账号对不上而给出不同的提示）
    const pw = passwordProblem(password, String(username || '').trim());
    if (pw) return { error: `新${pw}` };
    const email = normalizeEmail(raw);
    const u = this.db.findByUsername(String(username || '').trim());
    if (!email || !u || u.bot || !u.emailVerified || u.email !== email) return { error: '验证码不对或已过期，请重新获取' };
    const bad = this.checkCode('reset', u.id, email, code);
    if (bad) return { error: bad };
    const { salt, hash } = hashPassword(password);
    const user = this.db.updateUser(u.id, { salt, hash, pwdVer: (u.pwdVer ?? 0) + 1 });
    this.notifier?.passwordChanged(u.id, 'reset');
    return { user };
  }
}
