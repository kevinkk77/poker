/**
 * @file 密码规则与强度提示
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passwordProblem, passwordStrength } from './password.js';

test('密码规则：至少 8 位、不能等于用户名、不能全同一字符、不能是常见弱密码', () => {
  assert.match(passwordProblem('abc123'), /至少 8 位/);
  assert.match(passwordProblem('x'.repeat(65)), /最多 64/);
  assert.match(passwordProblem('Alice2026', 'alice2026'), /用户名/);
  assert.match(passwordProblem('aaaaaaaa'), /同一个字符/);
  assert.match(passwordProblem('12345678'), /太常见/);
  assert.match(passwordProblem('PassWord'), /太常见/);
  assert.equal(passwordProblem('k9mz2q7w', 'alice'), null);
});

test('密码强度：弱 / 中 / 强', () => {
  assert.equal(passwordStrength('').level, 0);
  assert.equal(passwordStrength('1234567').level, 0);
  assert.equal(passwordStrength('kqmzxwpt').level, 1);
  assert.match(passwordStrength('kqmzxwpt').tip, /数字/);
  assert.equal(passwordStrength('kqmz2wpt').level, 2);
  assert.equal(passwordStrength('Kqmz2wpt!x').level, 3);
  assert.equal(passwordStrength('kqmzxwptlrnvbc12').level, 3);
});
