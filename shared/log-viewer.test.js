/**
 * @file 错误日志查看（log-viewer.js）：日期列表、按天查询、筛选、分页、截断、坏行、参数校验
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listDates, queryErrors, parseLine } from './log-viewer.js';

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logview-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const line = (o) => `${JSON.stringify(o)}\n`;

test('日期列表：只认 error-<日期>.log，空文件不算，新的在前；目录不存在 / 没配置返回空', (t) => {
  const dir = tmpDir(t);
  fs.writeFileSync(path.join(dir, 'error-2026-12-08.log'), line({ t: 'x', level: 'warn', mod: 'a', msg: 'm' }));
  fs.writeFileSync(path.join(dir, 'error-2026-12-10.log'), line({ t: 'x', level: 'error', mod: 'a', msg: 'm' }));
  fs.writeFileSync(path.join(dir, 'error-2026-12-09.log'), '');
  fs.writeFileSync(path.join(dir, 'app-2026-12-11.log'), line({ msg: 'info' }));
  fs.writeFileSync(path.join(dir, 'error-2026-12-1.log'), 'x');
  assert.deepEqual(listDates(dir), ['2026-12-10', '2026-12-08']);
  assert.deepEqual(listDates(path.join(dir, 'nope')), []);
  assert.deepEqual(listDates(null), []);
});

test('按天查询：新的在前、级别和关键字筛选（整行原文、不分大小写）、分页、其余字段放进 fields', (t) => {
  const dir = tmpDir(t);
  const rows = [
    { t: '2026-12-10T01:00:00.000Z', level: 'warn', mod: 'http', msg: '慢请求', uid: 3 },
    { t: '2026-12-10T02:00:00.000Z', level: 'error', mod: 'mail', msg: '发信失败', err: { message: 'Invalid LOGIN' } },
    { t: '2026-12-10T03:00:00.000Z', level: 'error', mod: 'withdraw', msg: '对账失败', requestId: 'wd9' },
  ];
  fs.writeFileSync(path.join(dir, 'error-2026-12-10.log'), rows.map(line).join(''));
  const all = queryErrors(dir, { date: '2026-12-10' });
  assert.equal(all.total, 3);
  assert.deepEqual(all.list.map((r) => r.mod), ['withdraw', 'mail', 'http']);
  assert.deepEqual(all.list[0].fields, { requestId: 'wd9' });
  assert.equal(all.truncated, false);
  assert.deepEqual(queryErrors(dir, { date: '2026-12-10', level: 'warn' }).list.map((r) => r.msg), ['慢请求']);
  assert.deepEqual(queryErrors(dir, { date: '2026-12-10', q: 'invalid login' }).list.map((r) => r.mod), ['mail']);
  assert.deepEqual(queryErrors(dir, { date: '2026-12-10', q: 'WD9' }).list.map((r) => r.mod), ['withdraw']);
  const p2 = queryErrors(dir, { date: '2026-12-10', page: 2, size: 2 });
  assert.deepEqual([p2.total, p2.list.length, p2.list[0].mod], [3, 1, 'http']);
  assert.equal(queryErrors(dir, { date: '2026-12-01' }).total, 0, '没有这天的文件');
  assert.equal(queryErrors(null, { date: '2026-12-10' }).total, 0, '没写日志文件');
});

test('文件太大只读最后一段，丢掉开头的半行并标记 truncated；不是 JSON 的行原样显示', (t) => {
  const dir = tmpDir(t);
  const rows = Array.from({ length: 50 }, (_, i) => line({ t: `2026-12-10T00:00:${String(i).padStart(2, '0')}.000Z`, level: 'error', mod: 'm', msg: `第${i}条` }));
  fs.writeFileSync(path.join(dir, 'error-2026-12-10.log'), `${rows.join('')}oops not json\n`);
  const r = queryErrors(dir, { date: '2026-12-10', size: 100, maxBytes: 500 });
  assert.equal(r.truncated, true);
  assert.ok(r.total < 51 && r.total > 1);
  assert.equal(r.list[0].msg, 'oops not json');
  assert.equal(r.list[0].level, 'error');
  assert.ok(r.list.slice(1).every((x) => x.mod === 'm'), '开头的半行被丢掉');
  assert.deepEqual(parseLine('[1,2]'), { t: null, level: 'error', mod: null, msg: '[1,2]', fields: {} });
});

test('参数校验：日期格式、级别、关键字长度、页码、每页条数（拼不出别的文件路径）', () => {
  for (const bad of [{ date: '../../etc/passwd' }, { date: '2026-12-10/../x' }, { date: '2026-12-10', level: 'info' },
    { date: '2026-12-10', q: 'x'.repeat(201) }, { date: '2026-12-10', page: 0 }, { date: '2026-12-10', size: 101 }]) {
    assert.throws(() => queryErrors('/tmp', bad), (e) => e.status === 400, JSON.stringify(bad).slice(0, 60));
  }
});
