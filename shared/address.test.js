/**
 * @file 收款地址校验测试：哈希实现对照标准向量 / Node 内置实现，TRON Base58Check，EVM EIP-55
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { sha256, keccak256, toChecksumAddress, tronChecksumOk, validateAddress } from './address.js';

const hex = (b) => Buffer.from(b).toString('hex');

test('sha256 与 Node 内置一致；keccak256 标准向量', () => {
  for (const n of [0, 3, 55, 56, 63, 64, 65, 200]) {
    const b = crypto.randomBytes(n);
    assert.equal(hex(sha256(b)), crypto.createHash('sha256').update(b).digest('hex'), `长度 ${n}`);
  }
  assert.equal(hex(keccak256(new Uint8Array())), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(hex(keccak256(new TextEncoder().encode('abc'))), '4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45');
});

test('EIP-55：官方示例地址', () => {
  for (const a of ['0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359',
    '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB', '0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb']) {
    assert.equal(toChecksumAddress(a.toLowerCase()), a);
    assert.equal(validateAddress('eth', a), null);
    assert.equal(validateAddress('bsc', a.toLowerCase()), null, '全小写没有校验信息，放行');
  }
  assert.match(validateAddress('eth', '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD'), /校验失败/);
  assert.match(validateAddress('bsc', `0x${'0'.repeat(40)}`), /零地址/);
  assert.match(validateAddress('eth', '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAe'), /格式不对/);
});

test('TRON：Base58Check 校验和，抄错一个字符就不通过', () => {
  const ok = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  assert.ok(tronChecksumOk(ok));
  assert.equal(validateAddress('tron', ok), null);
  assert.match(validateAddress('tron', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u'), /校验失败/);
  assert.match(validateAddress('tron', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6'), /格式不对/);
  assert.match(validateAddress('tron', '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'), /切换网络/);
  assert.match(validateAddress('eth', ok), /切换到 TRON/);
  assert.match(validateAddress('tron', ''), /请填写/);
  assert.match(validateAddress('xx', ok), /网络/);
});
