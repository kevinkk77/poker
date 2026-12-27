/**
 * @file 发邮件（验证码）。通过 SMTP 发送，配置放在 .env：
 *
 *   SMTP_HOST=email-smtp.ap-southeast-1.amazonaws.com   SMTP_PORT=587（465 走 SSL；587 / 2525 走 STARTTLS）
 *   SMTP_USER / SMTP_PASS = 服务商给的 SMTP 凭证
 *   MAIL_FROM="趣玩游戏大厅 <noreply@example.com>"（可不填，默认用 SMTP_USER）
 * 可选服务商见 .env.example（不用中国大陆的服务商）。
 *
 * 没配置时邮件功能关闭（绑定邮箱、忘记密码提示“邮件服务未开启”）。
 * 本地开发可以设 MAIL_DEV_LOG=1：不真正发信，把邮件内容打印到服务端日志。**线上不要开**。
 */
import nodemailer from 'nodemailer';
import { logger } from './logger.js';

const log = logger('mail');

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {{enabled:boolean, send:(m:{to:string, subject:string, text:string})=>Promise<void>}}
 */
export function createMailer(env = process.env) {
  if (env.MAIL_DEV_LOG === '1') {
    log.warn('MAIL_DEV_LOG=1：邮件只打印到日志，不会真正发出（仅限本地开发）');
    return {
      enabled: true,
      async send({ to, subject, text }) { log.warn(`→ ${to}｜${subject}｜${text}`); }, // 开发用：验证码直接打印
    };
  }
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, MAIL_FROM } = env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) return { enabled: false, async send() { throw new Error('邮件服务未开启'); } };
  const port = Number(SMTP_PORT) || 465;
  const transport = nodemailer.createTransport({
    host: SMTP_HOST, port, secure: port === 465, auth: { user: SMTP_USER, pass: SMTP_PASS },
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
  });
  const from = MAIL_FROM || SMTP_USER;
  return {
    enabled: true,
    async send({ to, subject, text }) {
      await transport.sendMail({ from, to, subject, text });
    },
  };
}
