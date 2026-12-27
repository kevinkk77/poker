/**
 * @file 返佣说明文字和昵称脱敏
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskName, refFromText } from './currency.js';

test('昵称脱敏：保留首尾，中间最多 3 个 *，按字符（中文、emoji）算', () => {
  assert.equal(maskName(''), '*');
  assert.equal(maskName('x'), '*');
  assert.equal(maskName('张三'), '张*');
  assert.equal(maskName('张三丰'), '张*丰');
  assert.equal(maskName('abcdefgh'), 'a***h');
  assert.equal(maskName('😀ab😀'), '😀**😀');
  assert.equal(maskName(null), '*');
});

test('返佣说明：一级“直属伙伴 X”，二级“二级伙伴 C（直属伙伴 B 邀请）”，老记录“二级伙伴 C”', () => {
  assert.equal(refFromText({ level: 1, fromName: 'X', fromId: 3 }), '直属伙伴 X ');
  assert.equal(refFromText({ level: 1, fromName: 'X', fromId: 3 }, true), '直属伙伴 X（ID 3）');
  assert.equal(refFromText({ level: 2, fromName: 'C', viaName: 'B', viaId: 2 }), '二级伙伴 C（直属伙伴 B 邀请）');
  assert.equal(refFromText({ level: 2, fromName: 'C', fromId: 9, viaName: 'B', viaId: 2 }, true), '二级伙伴 C（ID 9，直属伙伴 B（ID 2）邀请）');
  assert.equal(refFromText({ level: 2, fromName: 'C*' }, true), '二级伙伴 C* ');
});
