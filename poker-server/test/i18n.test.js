// 多语言：前端界面文字都包了 T()，繁体 / 英文翻译表不缺键、插值变量对得上（scripts/i18n.mjs --check）
import test from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../../scripts/i18n.mjs';

test('翻译表完整、前端没有漏包 T() 的中文', () => {
  const { out } = check();
  assert.deepEqual(out, [], out.join('\n'));
});
