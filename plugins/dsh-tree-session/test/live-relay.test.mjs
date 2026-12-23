// test/live-relay.test.mjs — 旁问 live 中继单测（host agent/assistant-stream 折叠）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { foldLiveFrame, createLiveRelay, emptyLiveBuffer, LIVE_REASONING_CAP } from '../lib/live-relay.js';

test('foldLiveFrame：reasoning/text delta 累积 + rev 递增', () => {
  let b = emptyLiveBuffer();
  b = foldLiveFrame(b, { type: 'start', turn: 1, step: 0 });
  assert.equal(b.turn, 1);
  b = foldLiveFrame(b, { type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: 'think ' } });
  b = foldLiveFrame(b, { type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: 'more' } });
  assert.equal(b.reasoning, 'think more');
  b = foldLiveFrame(b, { type: 'chunk', chunk: { type: 'text-delta', index: 1, text: 'ans' } });
  assert.equal(b.text, 'ans');
  assert.equal(b.rev, 3);
  b = foldLiveFrame(b, { type: 'chunk', chunk: { type: 'block-start', index: 2 } });
  assert.equal(b.rev, 3, '忽略类型不递增 rev');
  b = foldLiveFrame(b, { type: 'chunk', chunk: { type: 'text-delta', index: 1, text: '' } });
  assert.equal(b.rev, 3, '空文本不递增 rev');
});

test('foldLiveFrame：turn 切换清缓冲（跨 turn 不串流）', () => {
  let b = emptyLiveBuffer();
  b = foldLiveFrame(b, { type: 'start', turn: 1 });
  b = foldLiveFrame(b, { type: 'chunk', chunk: { type: 'text-delta', text: 'old' } });
  b = foldLiveFrame(b, { type: 'start', turn: 2 });
  assert.equal(b.reasoning, '');
  assert.equal(b.text, '');
  assert.equal(b.turn, 2);
  b = foldLiveFrame(b, { type: 'start', turn: 2 });
  assert.equal(b.text, '', '同 turn 重复 start 不清');
});

test('foldLiveFrame：cap 尾保留', () => {
  const big = 'x'.repeat(LIVE_REASONING_CAP + 100);
  const b = foldLiveFrame(emptyLiveBuffer(), { type: 'chunk', chunk: { type: 'reasoning-delta', text: big } });
  assert.equal(b.reasoning.length, LIVE_REASONING_CAP);
  assert.equal(b.reasoning, big.slice(big.length - LIVE_REASONING_CAP));
});

test('relay：register/read/unregister + subscribe 按 session id 折叠', () => {
  const relay = createLiveRelay();
  let handler = null;
  const ctx = {
    on: (name, fn) => {
      assert.equal(name, 'agent/assistant-stream');
      handler = fn;
      return () => { handler = null; };
    },
  };
  relay.subscribe(ctx);
  assert.ok(handler, '订阅已登记');
  relay.register('sid-a');
  handler({ agent: { session: { id: 'sid-a' } }, frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'hi' } } });
  handler({ agent: { session: { id: 'sid-other' } }, frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'no' } } });
  assert.deepEqual(relay.read('sid-a'), { reasoning: '', text: 'hi', rev: 1 });
  assert.equal(relay.read('sid-other'), null);
  relay.unregister('sid-a');
  assert.equal(relay.read('sid-a'), null);
  handler({ agent: { session: { id: 'sid-a' } }, frame: { type: 'chunk', chunk: { type: 'text-delta', text: 'x' } } });
  assert.equal(relay.read('sid-a'), null, 'unregister 后不入缓冲');
  relay.dispose();
  assert.equal(handler, null, 'dispose 释放订阅');
});

test('relay：subscribe 失败只 warn 不抛', () => {
  const relay = createLiveRelay({ warn: () => {} });
  relay.subscribe({ on: () => { throw new Error('no bus'); } });
  relay.register('s');
  assert.deepEqual(relay.read('s'), { reasoning: '', text: '', rev: 0 });
  relay.dispose();
});