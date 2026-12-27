/**
 * @file 修改资料：昵称 / 头像各自 7 天只能改一次；昵称可以重名；注册时的昵称
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { updateProfile, registerNickname } from '../src/profile.js';
import { memDB } from './helpers.js';

const DAY = 86400e3;

function setup() {
  const db = memDB();
  const a = db.createUser({ username: 'alice', nickname: 'Alice', avatar: 0, coins: 0, stats: {} });
  const b = db.createUser({ username: 'bob', nickname: '小明', avatar: 1, coins: 0, stats: {} });
  db.createUser({ username: '#bot01', nickname: '小智', avatar: 0, coins: 0, stats: {}, bot: true });
  return { db, a, b };
}

test('昵称可以重名；不能为空、最多 12 个字', () => {
  const { db, a } = setup();
  const t = 1_800_000_000_000;
  assert.match(updateProfile(db, a.id, { nickname: '   ' }, t).error, /不能为空/);
  assert.match(updateProfile(db, a.id, { nickname: '一二三四五六七八九十一二三' }, t).error, /最多 12/);
  assert.equal(updateProfile(db, a.id, { nickname: ' 小明 ' }, t).user.nickname, '小明', '和别人重名可以');
});

test('昵称、头像各自 7 天只能改一次；改成一样的不算', () => {
  const { db, a } = setup();
  const t = 1_800_000_000_000;
  // 注册后第一次改不受限制
  assert.equal(updateProfile(db, a.id, { nickname: '阿狸' }, t).user.nickname, '阿狸');
  assert.match(updateProfile(db, a.id, { nickname: '阿狸2' }, t + 6 * DAY).error, /7 天内只能修改一次，1 天后可以再改/);
  assert.match(updateProfile(db, a.id, { nickname: '阿狸2' }, t + 6.5 * DAY).error, /12 小时后/);
  assert.ok(!updateProfile(db, a.id, { nickname: '阿狸' }, t + DAY).error, '和现在一样，不算修改');
  // 头像单独计算
  assert.equal(updateProfile(db, a.id, { avatar: 5 }, t + DAY).user.avatar, 5);
  assert.match(updateProfile(db, a.id, { avatar: 6 }, t + 2 * DAY).error, /头像 7 天内/);
  assert.match(updateProfile(db, a.id, { avatar: 12 }, t + 9 * DAY).error, /头像不存在/);
  // 满 7 天可以再改
  assert.equal(updateProfile(db, a.id, { nickname: '阿狸2' }, t + 7 * DAY).user.nickname, '阿狸2');
  assert.equal(updateProfile(db, a.id, { avatar: 6 }, t + 8 * DAY).user.avatar, 6);
  // 一次请求里昵称被拒，头像也不改
  const before = db.getUser(a.id).avatar;
  assert.ok(updateProfile(db, a.id, { nickname: '', avatar: 7 }, t + 30 * DAY).error);
  assert.equal(db.getUser(a.id).avatar, before);
});

test('注册昵称：去掉首尾空格；没填用用户名', () => {
  assert.equal(registerNickname('  小明 ', 'carol'), '小明');
  assert.equal(registerNickname('', 'carol'), 'carol');
  assert.equal(registerNickname(undefined, 'a_very_long_username'), 'a_very_long_');
});
