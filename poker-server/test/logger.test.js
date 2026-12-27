/**
 * 日志：按天写文件、错误另写一份、敏感字段打码、级别过滤、过期文件清理
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configureLogger, logger, flushLogs } from '../src/logger.js';

test('写文件：JSON 一行一条，warn/error 另写 error 文件，敏感字段打码，低于级别的不写', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logger-test-'));
  // 一个 40 天前的旧文件，配置时应该被清理掉；不相关的文件不动
  fs.writeFileSync(path.join(dir, 'app-2000-01-01.log'), 'old\n');
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'x');
  configureLogger({ level: 'info', dir, console: false, keepDays: 30 });
  assert.ok(!fs.existsSync(path.join(dir, 'app-2000-01-01.log')));
  assert.ok(fs.existsSync(path.join(dir, 'keep.txt')));

  const log = logger('t');
  log.debug('看不到');
  log.info('登录', { uid: 1, password: 'p@ss', newPassword: 'x', code: '123456', refCode: 'ABC', token: 't', amount: 5 });
  log.error('出错了', new Error('boom'));
  log.warn('警告', { uid: 2, err: new Error('inner') });
  await flushLogs();

  const files = fs.readdirSync(dir);
  const app = files.find((f) => f.startsWith('app-'));
  const err = files.find((f) => f.startsWith('error-'));
  const lines = fs.readFileSync(path.join(dir, app), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  assert.deepEqual(
    { ...lines[0], t: undefined },
    { t: undefined, level: 'info', mod: 't', msg: '登录', uid: 1, password: '***', newPassword: '***', code: '***', refCode: 'ABC', token: '***', amount: 5 },
  );
  assert.equal(lines[1].err.message, 'boom');
  assert.match(lines[1].err.stack, /boom/);
  assert.equal(lines[2].err.message, 'inner');
  const errs = fs.readFileSync(path.join(dir, err), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(errs.map((l) => l.level), ['error', 'warn']);

  configureLogger({ dir: null, level: 'warn', console: true }); // 还原，别影响其他测试
  fs.rmSync(dir, { recursive: true, force: true });
});

test('字段名和日志自带的 t / level / mod / msg 重名：改名保留，不能覆盖（以前 level: 1 会让输出抛异常）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logger-test-'));
  configureLogger({ level: 'info', dir, console: true, keepDays: 30 }); // 控制台输出也要走一遍（出过错的就是这里）
  const out = process.stdout.write;
  process.stdout.write = () => true; // 测试时不往控制台打
  try {
    logger('recharge').info('推荐返佣', { uid: 1, level: 1, mod: 'x', msg: 'y', t: 0 });
  } finally {
    process.stdout.write = out;
  }
  await flushLogs();
  const app = fs.readdirSync(dir).find((f) => f.startsWith('app-'));
  const [line] = fs.readFileSync(path.join(dir, app), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(line.level, 'info');
  assert.equal(line.mod, 'recharge');
  assert.equal(line.msg, '推荐返佣');
  assert.match(line.t, /^\d{4}-/);
  assert.deepEqual([line._level, line._mod, line._msg, line._t], [1, 'x', 'y', 0]);
  configureLogger({ dir: null, level: 'warn', console: true });
  fs.rmSync(dir, { recursive: true, force: true });
});
