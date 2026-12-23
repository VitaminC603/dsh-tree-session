// client/src/terms.js 单测。
// 前身=旧 sideask.test.mjs ③ 段 [TERMS-PARSE-BEGIN/END] 标记抽取 eval（测 shipped client.js）；
// 现 client/src/terms.js 为真实 ESM 模块，直接 import 测源码（client-layout.test.mjs 同款范式）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTerms, TERMS_FENCE_LANG } from '../client/src/terms.js';

test('TERMS_FENCE_LANG: fence 语言名常量', () => {
  assert.equal(TERMS_FENCE_LANG, 'terms');
});

test('parseTerms：行拆分/剥@@与==/去重/空行与超长过滤/上限12', () => {
  assert.deepEqual(
    parseTerms('正弦波\n哈密顿量\n\n  @@双缝实验@@  \n==N400效应==\n正弦波'),
    ['正弦波', '哈密顿量', '双缝实验', 'N400效应'],
  );
  assert.equal(parseTerms('x'.repeat(61)).length, 0); // 超 60 过滤
  assert.equal(parseTerms('x'.repeat(60)).length, 1); // 恰 60 保留
  const many = Array.from({ length: 20 }, (_, i) => '词' + i).join('\n');
  assert.equal(parseTerms(many).length, 12); // 硬上限 12
  assert.deepEqual(parseTerms(''), []);
  assert.deepEqual(parseTerms(null), []);
  assert.deepEqual(parseTerms(undefined), []);
});

test('parseTerms：全行包裹才剥（词内 @@ 不吞）/CRLF 容忍', () => {
  // 整行 @@…@@ 剥壳；词中间含 @@ 的行不匹配整行包裹正则 → 原样保留（非畸形常态）。
  assert.deepEqual(parseTerms('@@哈密顿量@@'), ['哈密顿量']);
  assert.deepEqual(parseTerms('哈密顿量原理'), ['哈密顿量原理']);
  assert.deepEqual(parseTerms('正弦波\r\n哈密顿量\r\n'), ['正弦波', '哈密顿量']);
});