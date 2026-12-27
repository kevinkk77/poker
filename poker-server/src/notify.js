/**
 * @file 给玩家的通知：站内系统消息 + 通知邮件（资金变动、账号安全、封禁）
 *
 * 每条通知都发一条站内系统消息（SocialService.system，消息中心里能看到）。
 * 通知邮件默认关闭（目前只发站内消息），环境变量 NOTIFY_EMAIL=1 才发；开了以后只发给绑定并验证过邮箱的玩家，
 * 没开邮件服务（SMTP）也不发。推荐返佣始终只发站内消息。验证码邮件不受这个开关影响（在 email-auth.js）。
 * 发送是“发了就不管”：不 await，不影响充值、提现、改密码这些操作本身，发送失败只记一条日志。
 * 邮件里不放密码、验证码这类敏感内容；涉及安全的都附一句“不是本人操作请立即……”。
 *
 * 要加新的通知：在 Notifier 里加一个方法，组好标题和正文后调 this.send(...)。
 */
import { formatUsdt, refFromText, DEPOSIT_MIN_USDT } from '../../shared/currency.js';
import { REF_RATES_OLD } from './referral.js';
import { maskEmail } from './email-auth.js';
import { logger } from './logger.js';

const log = logger('notify');

const SITE = '趣玩游戏大厅';
const CHAIN_NAMES = { eth: 'Ethereum (ERC20)', bsc: 'BNB Smart Chain (BEP20)', tron: 'TRON (TRC20)' };
const chainName = (c) => CHAIN_NAMES[c] || c || '-';

/** 北京时间 YYYY-MM-DD HH:mm:ss */
export const bjTime = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');

/** 提现失败的状态 → 给玩家看的说法 */
const FAIL_TEXT = { failed: '转账失败', rejected: '审核未通过', refused: '提现申请未被受理' };

export class Notifier {
  /**
   * @param {object} deps
   * @param {import('./mysql-db.js').MySqlDB} deps.db
   * @param {ReturnType<import('./mailer.js').createMailer>} deps.mailer
   * @param {import('./social.js').SocialService} [deps.social] 站内系统消息；不传就只发邮件
   * @param {boolean} [deps.email] 是否同时发通知邮件（默认不发，只发站内消息；index.js 按 NOTIFY_EMAIL=1 打开）
   * @param {() => number} [deps.now]
   */
  constructor({ db, mailer, social = null, email = false, now = Date.now }) {
    this.db = db;
    this.mailer = mailer;
    this.email = email;
    this.social = social;
    this.now = now;
  }

  /**
   * 发一条通知：站内系统消息，打开了通知邮件（this.email）时再发邮件。邮件的 to 不传就发到用户已验证的邮箱；没有就只发站内消息。
   * @param {number} uid
   * @param {string} subject 标题（邮件会加上【趣玩游戏大厅】前缀）
   * @param {string[]} lines 正文（每个元素一行；空字符串是空行）
   * @param {{to?:string, kind?:string, email?:boolean}} [opt] kind：消息类型；email: false 只发站内消息
   * @returns {Promise<boolean>} 邮件是否发出（测试用；业务代码不用等它）
   */
  send(uid, subject, lines, { to, kind = '', email: withEmail = true } = {}) {
    this.social?.system(uid, kind, subject, lines.join('\n').replace(/\n{3,}/g, '\n\n').trim());
    if (!withEmail || !this.email || !this.mailer?.enabled) return Promise.resolve(false);
    const u = this.db.getUser(uid);
    if (!u || u.bot) return Promise.resolve(false);
    const email = to || (u.emailVerified ? u.email : null);
    if (!email) return Promise.resolve(false);
    const text = [
      `${u.nickname || u.username}，你好：`, '',
      ...lines, '',
      `时间：北京时间 ${bjTime(this.now())}`,
      `账号：${u.username}`, '',
      `—— ${SITE}（系统邮件，请勿直接回复）`,
    ].join('\n');
    return this.mailer.send({ to: email, subject: `【${SITE}】${subject}`, text })
      .then(() => {
        log.info('通知邮件已发送', { uid, kind, email: maskEmail(email) });
        return true;
      }, (e) => {
        log.error('通知邮件发送失败', { uid, kind, email: maskEmail(email), err: e.message });
        return false;
      });
  }

  // ---------- 资金 ----------

  /** 充值到账（rec：deposits 的一条，已入账） */
  depositCredited(rec) {
    const u = this.db.getUser(rec.uid);
    return this.send(rec.uid, `充值到账 ${formatUsdt(rec.beans)} USDT`, [
      '你的 USDT 充值已到账。', '',
      `到账金额：${formatUsdt(rec.beans)} USDT`,
      `充值网络：${chainName(rec.chain)}`,
      `交易哈希：${rec.txHash || '-'}`,
      `当前 USDT 余额：${formatUsdt(u?.usdt)}`, '',
      '可以在「个人中心 · 财富」里把 USDT 兑换成趣豆，也能查看 USDT 流水。',
    ], { kind: 'deposit' });
  }

  /** 充值低于最低金额（DEPOSIT_MIN_USDT），没入账 */
  depositBelowMin(rec) {
    return this.send(rec.uid, `充值 ${rec.amount} USDT 低于最低充值金额，未入账`, [
      `你的这笔 USDT 充值金额是 ${rec.amount} USDT，低于最低充值金额 ${DEPOSIT_MIN_USDT} USDT，按规则不入账。`, '',
      `充值网络：${chainName(rec.chain)}`,
      `交易哈希：${rec.txHash || '-'}`, '',
      `以后请每笔至少充值 ${DEPOSIT_MIN_USDT} USDT，有疑问请联系客服。`,
    ], { kind: 'deposit' });
  }

  /** 提现申请已提交（扣了余额，等 gwallet 出款） */
  withdrawSubmitted(rec) {
    return this.send(rec.uid, `提现申请已提交 ${formatUsdt(rec.units)} USDT`, [
      rec.status === 'audit' ? '你的 USDT 提现申请已提交，需要平台审核，审核通过后出款，到账后会再通知你。' : '你的 USDT 提现申请已提交，正在处理中，到账后会再通知你。', '',
      `提现金额：${formatUsdt(rec.units)} USDT（已从余额扣除）`,
      `手续费：${formatUsdt(rec.fee)} USDT`,
      `实际到账：${formatUsdt(rec.net)} USDT`,
      `提现网络：${chainName(rec.chain)}`,
      `收款地址：${rec.to}`, '',
      '如果这不是你本人的操作，请立即修改登录密码并联系客服。',
    ], { kind: 'withdraw' });
  }

  /** 提现结束：done 到账；failed / rejected / refused 没转出，余额已退回 */
  withdrawFinished(rec) {
    if (rec.status === 'done') {
      return this.send(rec.uid, `提现已到账 ${formatUsdt(rec.net)} USDT`, [
        '你的 USDT 提现已转出到你的地址。', '',
        `到账金额：${formatUsdt(rec.net)} USDT（提现 ${formatUsdt(rec.units)}，手续费 ${formatUsdt(rec.fee)}）`,
        `提现网络：${chainName(rec.chain)}`,
        `收款地址：${rec.to}`,
        `交易哈希：${rec.txHash || '-'}`, '',
        '链上确认可能需要几分钟，可以用交易哈希在区块浏览器里查询。',
      ], { kind: 'withdraw' });
    }
    const u = this.db.getUser(rec.uid);
    return this.send(rec.uid, `提现未成功，${formatUsdt(rec.units)} USDT 已退回余额`, [
      `你的 USDT 提现没有成功（${FAIL_TEXT[rec.status] || rec.status}），资金没有转出。`, '',
      `提现金额：${formatUsdt(rec.units)} USDT（已全部退回 USDT 余额，手续费不收）`,
      `收款地址：${rec.to}`,
      ...(rec.reason ? [`原因：${rec.reason}`] : []),
      `当前 USDT 余额：${formatUsdt(u?.usdt)}`, '',
      '可以检查地址和网络后重新提交，有疑问请联系客服。',
    ], { kind: 'withdraw' });
  }

  /** 推荐返佣到账（e：refLog 的一条）：只发站内消息 */
  commission(uid, e) {
    return this.send(uid, `推荐返佣到账 ${formatUsdt(e.amount)} USDT`, [
      `你的${refFromText(e)}充值了 ${formatUsdt(e.deposit)} USDT，你获得 ${e.rate ?? REF_RATES_OLD[e.level - 1] ?? '?'}% 返佣。`, '',
      `返佣金额：${formatUsdt(e.amount)} USDT（已加到 USDT 余额）`,
      `当前 USDT 余额：${formatUsdt(this.db.getUser(uid)?.usdt)}`,
    ], { kind: 'referral', email: false });
  }

  // ---------- 账号安全 ----------

  /** 登录密码改了。how：self 自己改 / reset 邮箱找回 / admin 客服重置 */
  passwordChanged(uid, how) {
    const what = { self: '你的登录密码已修改成功。', reset: '你通过邮箱验证码重设了登录密码。', admin: '客服已为你重置了登录密码（临时密码由客服单独告诉你）。' }[how];
    return this.send(uid, '登录密码已修改', [
      what,
      '其他设备上的登录已全部失效，需要用新密码重新登录。', '',
      how === 'admin' ? '用临时密码登录后，请尽快在「个人中心」里改成你自己的密码。' : '如果这不是你本人的操作，请立即通过「忘记密码」重设密码并联系客服。',
    ], { kind: 'password' });
  }

  /** 换绑邮箱：通知旧邮箱 */
  emailChanged(uid, oldEmail, newEmail) {
    return this.send(uid, '绑定邮箱已更换', [
      `你的账号绑定的邮箱已从 ${maskEmail(oldEmail)} 更换为 ${maskEmail(newEmail)}。`,
      '以后的通知和找回密码都会发到新邮箱。', '',
      '如果这不是你本人的操作，请立即修改登录密码并联系客服。',
    ], { to: oldEmail, kind: 'email' });
  }

  /** 客服解绑了邮箱：通知被解绑的邮箱 */
  emailUnbound(uid, oldEmail) {
    return this.send(uid, '绑定邮箱已解除', [
      `客服已解除你的账号和邮箱 ${maskEmail(oldEmail)} 的绑定，以后不会再往这个邮箱发通知。`,
      '请登录后在「个人中心 · 设置」里重新绑定邮箱，否则不能找回密码，也不能打卡。', '',
      '如果你没有联系过客服，请立即修改登录密码并联系客服。',
    ], { to: oldEmail, kind: 'email' });
  }

  // ---------- 封禁 ----------

  /** 封禁 / 解封 */
  banChanged(uid, banned) {
    return banned
      ? this.send(uid, '账号已被封禁', ['你的账号已被封禁，暂时不能登录和游戏。', '', '如有疑问请联系客服。'], { kind: 'ban' })
      : this.send(uid, '账号已解封', ['你的账号已解除封禁，现在可以正常登录和游戏了。'], { kind: 'ban' });
  }
}
