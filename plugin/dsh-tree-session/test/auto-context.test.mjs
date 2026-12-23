// auto-context 生命周期单测：
// ① ：ctx.on 返回的 disposer 保存并在 dispose 调用（丢弃 → 监听器常驻）；
// ② ：onTurnStopping 延迟回调判 disposed + dispose 清所有 timer（否则 dispose 后
//    500ms 回调仍 scheduleForSession → 发起 LLM 调用）；
// ③ turn/end 事件 disposed 后不再调度。
// 注：catch 里未定义变量 item → nodeId 为变量名修正——否则任何 processNode
// 异常会变 ReferenceError: item is not defined 掩盖真错；现 catch 引用 nodeId（合法变量）
// 并带 tree/attempt 上下文（代码审查 + 语法检查验证；触发真实 catch 需 processNode 抛错，
// 而 processNode 内部各环节均自捕，防御性 catch 难以从外部稳定触发）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import { registerAutoContext } from '../lib/auto-context.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-auto-'));
}

function mkCtx(handlers, disposerSpy) {
  return {
    on: (evt, fn) => { handlers[evt] = fn; return () => { if (disposerSpy) disposerSpy(evt); }; },
    get: () => undefined,
  };
}

test('dispose 调用 ctx.on 返回的 disposer', () => {
  const handlers = {};
  const disposed = [];
  const ctx = mkCtx(handlers, (evt) => disposed.push(evt));
  const dispose = registerAutoContext(ctx, { store, config: {}, logger: null });
  assert.ok(handlers['session/event'], 'session/event 已注册');
  assert.ok(handlers['agent/turn-stopping'], 'agent/turn-stopping 已注册');
  dispose();
  assert.deepEqual(disposed.sort(), ['agent/turn-stopping', 'session/event'], '两个 disposer 均被调用');
});

test('dispose 后 turn-stopping 延迟回调不再调度', async () => {
  const ws = tmp();
  try {
    // 建一棵树 + 节点绑定会话（让 scheduleForSession 若运行会走到调度）
    store.initTree(ws, 't-auto1', { sessionId: 'sid-auto-1' });
    const tree = store.loadTree(ws, 't-auto1');
    const node = store.addNode(ws, 't-auto1', { parentId: tree.root, title: 'N' });
    store.setNodeSession(ws, 't-auto1', node.id, 'sid-auto-1');

    const logs = [];
    const logger = { info: (m) => logs.push(String(m)), warn: () => {} };
    const handlers = {};
    const ctx = mkCtx(handlers, null);
    ctx.get = (key) => (key === 'llm' ? undefined : undefined); // llm 不可用
    const dispose = registerAutoContext(ctx, { store, config: {}, logger });

    // 触发 turn-stopping（延迟 500ms 回调）→ 立即 dispose（回调未及运行）
    handlers['agent/turn-stopping']({ agent: { session: { header: { id: 'sid-auto-1', cwd: ws }, id: 'sid-auto-1' } } });
    dispose();

    await new Promise((r) => setTimeout(r, 650)); // 等过 500ms 回调窗口
    // dispose 后定时器已清 → scheduleForSession 未运行 → 无 trigger 日志
    assert.ok(!logs.some((l) => l.includes('turn-stopping')), 'dispose 后 turn-stopping 回调未调度');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('dispose 后 turn/end 事件不再调度', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-auto2', { sessionId: 'sid-auto-2' });
    const logs = [];
    const logger = { info: (m) => logs.push(String(m)), warn: () => {} };
    const handlers = {};
    const ctx = mkCtx(handlers, null);
    const dispose = registerAutoContext(ctx, { store, config: {}, logger });
    // 先 dispose，再发 turn/end
    dispose();
    handlers['session/event']({ header: { id: 'sid-auto-2', cwd: ws }, id: 'sid-auto-2' }, { type: 'turn/end' });
    assert.ok(!logs.some((l) => l.includes('turn/end')), 'dispose 后 turn/end 不调度');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});