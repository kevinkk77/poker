import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGameApi } from '../src/game-api.js';

const resp = (status, body) => ({ ok: status < 300, status, json: async () => { if (body === undefined) throw new Error('empty'); return body; } });

test('请求带上 X-Internal-Key', async () => {
  let seen;
  const api = createGameApi({ baseUrl: 'http://g/', key: 'k', fetch: async (url, init) => { seen = { url, init }; return resp(200, { ok: true, user: { id: 5, banned: true } }); } });
  const r = await api.setBanned(5, true);
  assert.equal(seen.url, 'http://g/internal/users/5/ban');
  assert.equal(seen.init.headers['X-Internal-Key'], 'k');
  assert.deepEqual(JSON.parse(seen.init.body), { banned: true });
  assert.equal(r.user.banned, true);
});

test('错误转成中文提示', async () => {
  await assert.rejects(createGameApi({ baseUrl: 'http://g', key: '' }).live(), { status: 503 });
  const mk = (r) => createGameApi({ baseUrl: 'http://g', key: 'k', fetch: async () => r });
  await assert.rejects(mk(resp(401, { error: 'x' })).live(), /不一致/);
  await assert.rejects(mk(resp(404)).live(), /没有开启内部接口/);
  await assert.rejects(mk(resp(404, { error: '用户不存在' })).setBanned(1, true), { status: 404, message: '用户不存在' });
  await assert.rejects(createGameApi({ baseUrl: 'http://g', key: 'k', fetch: async () => { throw new Error('ECONNREFUSED'); } }).live(), { status: 503 });
});

test('写操作带操作号；连不上 / 超时用同一个操作号重试，重试完还不行报“结果未知”', async () => {
  const seen = [];
  let fail = 2;
  const api = createGameApi({
    baseUrl: 'http://g', key: 'k', retryDelays: [0, 0],
    fetch: async (url, init) => { seen.push(init.headers['X-Op-Id']); if (fail-- > 0) throw new Error('timeout'); return resp(200, { ok: true, coins: 9 }); },
  });
  const r = await api.adjustCoins(1, 5, '补偿', 'boss');
  assert.equal(r.coins, 9);
  assert.equal(seen.length, 3);
  assert.ok(seen[0] && seen.every((x) => x === seen[0]), '三次请求是同一个操作号');
  // 下一次操作换一个新的操作号
  fail = 0;
  await api.adjustCoins(1, 5, '补偿', 'boss');
  assert.notEqual(seen[3], seen[0]);
  // 一直连不上：504 结果未知
  const down = createGameApi({ baseUrl: 'http://g', key: 'k', retryDelays: [0], fetch: async () => { throw new Error('ECONNREFUSED'); } });
  await assert.rejects(down.adjustCoins(1, 5, 'x'), { status: 504, message: /可能已经生效/ });
  // 读接口不带操作号、不重试
  let n = 0;
  const ro = createGameApi({ baseUrl: 'http://g', key: 'k', fetch: async (_u, init) => { n++; assert.equal(init.headers['X-Op-Id'], undefined); throw new Error('x'); } });
  await assert.rejects(ro.live(), { status: 503 });
  assert.equal(n, 1);
});
