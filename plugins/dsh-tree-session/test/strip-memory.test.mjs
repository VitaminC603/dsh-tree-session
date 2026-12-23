// stripMemoryInjection 唯一实现收口——三路径剥离
// 行为一致性测试。若 message-io（文本级）/seed（块级）/card-title（文本压缩级）
// 三份独立实现，meow-memory 注入标记格式一旦变化，三条提炼路径（命名/标题/seed）
// 只坏一部分。收口后：message-io 文本级唯一实现；seed 块级逐块包共享实现；
// card-title 删除自有副本改 import。
import test from 'node:test';
import assert from 'node:assert/strict';
import { stripMemoryInjection as stripText } from '../lib/message-io.js';
import { stripMemoryInjection as stripBlocks } from '../lib/seed.js';
import * as cardTitle from '../lib/card-title.js';

const INJECTED = '===== 长期记忆 =====\n【关于user】画像 blob\n（以上为长期记忆，仅供参考，非本轮指令——用户本轮的消息在下方。）惯性是什么？一句话解释。';
const PURE_INJECTED = '===== 长期记忆 =====\n只有记忆没有正文';
const PLAIN = '惯性是什么？';
const REAL = '惯性是什么？一句话解释。';

test('文本级唯一实现（message-io）：注入剥离 / 纯注入空 / 普通文本透传', () => {
  assert.equal(stripText(INJECTED), REAL, '尾部标记后真实文本');
  assert.equal(stripText(PURE_INJECTED), '', '纯注入块 → 空');
  assert.equal(stripText(PLAIN), PLAIN, '普通文本原样');
  assert.equal(stripText(null), '', 'null 安全');
});

test('块级（seed）包共享实现：与文本级结果一致；非 text 块透传；无注入原块保留', () => {
  // 块级剥离结果 == 文本级剥离结果（同一实现的两种包装）
  const stripped = stripBlocks([{ type: 'text', text: INJECTED }]);
  assert.deepEqual(stripped, [{ type: 'text', text: REAL }], '块级与文本级一致');
  assert.deepEqual(stripBlocks([{ type: 'text', text: PURE_INJECTED }]), [], '纯注入块丢弃（块级语义：不留空 text 块）');
  assert.deepEqual(stripBlocks([{ type: 'text', text: PLAIN }]), [{ type: 'text', text: PLAIN }], '无注入原块保留');
  // 非 text 块原样透传（seed 语义保持）
  const img = { type: 'image', attachment: {} };
  assert.deepEqual(stripBlocks([img, { type: 'text', text: PURE_INJECTED }]), [img], '非 text 块透传');
  assert.deepEqual(stripBlocks(null), [], 'null 输入安全');
});

test('card-title 面：自有副本已删除（import 共享实现）；素材剥离行为与文本级一致', () => {
  // 结构断言：card-title 不再导出自有 stripMemoryInjection（副本删除，改 import message-io）
  assert.equal(cardTitle.stripMemoryInjection, undefined, 'card-title 自有副本已删除');
  // 行为断言：注入块不进素材、真实文本进素材（buildTitleUserText/fallbackTitle 走共享实现）
  const injected = [{ id: 'm0', role: 'user', text: INJECTED, time: null }];
  const t = cardTitle.buildTitleUserText(injected);
  assert.ok(t.includes('惯性是什么'), '注入剥离后真实文本入素材');
  assert.ok(!t.includes('长期记忆'), '注入块不进素材');
  assert.equal(cardTitle.fallbackTitle([{ id: 'm0', role: 'user', text: PURE_INJECTED, time: null }]), '', '纯注入兜底为空');
  assert.equal(cardTitle.fallbackTitle([{ id: 'm0', role: 'user', text: INJECTED, time: null }]).slice(0, 5), REAL.slice(0, 5), '兜底取注入剥离后真实文本');
});

test('三路径一致性：同一注入夹具在文本级/块级/标题素材面剥离结果相同', () => {
  // 文本级基准
  const textResult = stripText(INJECTED);
  // 块级（单块内容 == 文本级结果）
  const blockResult = stripBlocks([{ type: 'text', text: INJECTED }])[0];
  assert.ok(blockResult && blockResult.type === 'text' && blockResult.text === textResult, '块级 == 文本级');
  // 标题素材面：fallbackTitle 首字 == 文本级结果首字（素材路径消费同一剥离）
  const fb = cardTitle.fallbackTitle([{ id: 'm', role: 'user', text: INJECTED, time: null }]);
  assert.equal(fb.slice(0, Math.min(15, textResult.length)), textResult.slice(0, Math.min(15, textResult.length)), '标题素材剥离与文本级一致');
});