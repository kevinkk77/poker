/**
 * @file 创建管理员账号（已存在则重置密码、启用，并清掉认证器绑定：手机丢了也用这个恢复）
 *
 *   npm run admin:create               依次输入用户名、密码（密码不显示）
 *   npm run admin:create -- admin1      直接指定用户名，只输入密码
 *
 * 不在终端里运行时（比如脚本里用管道），从标准输入按行读取：用户名（未在参数里给出时）、密码、确认密码。
 */
import '../src/env.js';
import readline from 'node:readline';
import { AdminDB, mysqlConfigFromEnv } from '../src/db.js';
import { ADMIN_NAME_RE } from '../src/auth.js';

const tty = process.stdin.isTTY;
/** 非终端时一次性读入所有行 */
const lines = tty ? null : (await new Promise((resolve) => {
  let buf = '';
  process.stdin.on('data', (c) => { buf += c; });
  process.stdin.on('end', () => resolve(buf.split(/\r?\n/)));
}));

/**
 * 提问并读一行
 * @param {string} q
 * @param {boolean} [hidden] 输入时不回显（密码）
 */
function ask(q, hidden = false) {
  if (!tty) { process.stdout.write(`${q}\n`); return Promise.resolve((lines.shift() || '').trim()); }
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) {
      // 只显示提问，不回显输入的字符
      rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(q); };
    }
    rl.question(q, (a) => {
      if (hidden) rl.output.write('\n');
      rl.close();
      resolve(a.trim());
    });
  });
}

const cfg = mysqlConfigFromEnv();
if (!cfg) {
  console.error('没有配置 MySQL：请在 poker-admin/server/.env 里设置 MYSQL_HOST 等（参考 .env.example）');
  process.exit(1);
}

try {
  const username = process.argv[2] || await ask('管理员用户名：');
  if (!ADMIN_NAME_RE.test(username)) throw new Error('用户名需为 3-32 位字母、数字或下划线');
  const password = await ask('密码（至少 10 位）：', true);
  if (password.length < 10 || password.length > 128) throw new Error('密码长度需为 10-128 位');
  if (await ask('再输入一次密码：', true) !== password) throw new Error('两次输入的密码不一样');

  const db = await AdminDB.open(cfg);
  const r = await db.upsertAdmin(username, password);
  await db.close();
  console.log(r === 'created' ? `✔ 已创建管理员 ${username}，首次登录时扫码绑定认证器`
    : `✔ 管理员 ${username} 已存在，已重置密码并清掉认证器绑定，下次登录重新扫码绑定`);
} catch (e) {
  console.error(`❌ ${e.message}`);
  process.exit(1);
}
