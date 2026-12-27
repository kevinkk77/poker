/**
 * @file 加载 poker-server/.env（如果存在）
 *
 * 必须在 index.js 里第一个 import，保证其他模块读 process.env 之前就已经加载。
 * 真实环境变量优先：命令行、systemd、Docker -e 里已经设置的变量不会被 .env 覆盖。
 * 可以用 ENV_FILE 指定别的文件路径。
 *
 * 用的是 Node 自带的 process.loadEnvFile（Node ≥ 20.12），不需要 dotenv。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = process.env.ENV_FILE || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env');

if (fs.existsSync(file)) {
  if (typeof process.loadEnvFile !== 'function') {
    console.warn(`[env] 当前 Node ${process.version} 不支持读取 .env（需要 ≥ 20.12），已忽略 ${file}`);
  } else {
    process.loadEnvFile(file); // 不会覆盖已经存在的环境变量
    const rel = path.relative(process.cwd(), file);
    console.log(`[env] 已加载 ${rel && !rel.startsWith('..') ? rel : file}`);
  }
} else if (process.env.ENV_FILE) {
  console.warn(`[env] ENV_FILE 指定的文件不存在：${file}`);
}
