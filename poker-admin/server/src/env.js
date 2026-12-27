/**
 * @file 加载 poker-admin/server/.env（如果存在）
 *
 * 必须在 index.js 里第一个 import。真实环境变量优先，不会被 .env 覆盖；ENV_FILE 可指定别的文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = process.env.ENV_FILE || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env');

if (fs.existsSync(file)) {
  process.loadEnvFile(file);
  const rel = path.relative(process.cwd(), file);
  console.log(`[env] 已加载 ${rel && !rel.startsWith('..') ? rel : file}`);
} else if (process.env.ENV_FILE) {
  console.warn(`[env] ENV_FILE 指定的文件不存在：${file}`);
}
