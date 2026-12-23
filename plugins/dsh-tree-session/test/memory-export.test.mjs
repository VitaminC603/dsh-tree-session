// meow-memory 合流单测（buildGlobalExports/exportGlobalToMemory 用 tmpdir 真实 store + mock remember；命令 handler 用 mock ctx）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import { buildGlobalExports, exportGlobalToMemory } from '../lib/memory-export.js';
import { registerTreeExportCommand } from '../lib/commands.js';

test('buildGlobalExports: 读 _global 条目为灌入载荷，空内容跳过', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-exp-'));
  try {
    store.summarizeGlobal(ws, { name: 'g1', content: '结论一', scope: 'global', treeId: 't1', nodeId: null });
    store.summarizeGlobal(ws, { name: 'g2', content: '   ', scope: 'global', treeId: 't1', nodeId: null });
    const out = buildGlobalExports(store, ws);
    assert.equal(out.length, 1, '空内容条目应跳过');
    assert.equal(out[0].name, 'g1');
    assert.equal(out[0].content, '结论一');
    assert.equal(out[0].project, 'dsh-tree-session');
    assert.equal(out[0].level, 'topic');
    assert.equal(out[0].importance, 2);
    assert.deepEqual(buildGlobalExports(store, null), []);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('exportGlobalToMemory: remember 成功计数；抛错 skip 不中断', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-exp-'));
  try {
    store.summarizeGlobal(ws, { name: 'a', content: 'A', scope: 'global', treeId: 't', nodeId: null });
    store.summarizeGlobal(ws, { name: 'b', content: 'B', scope: 'global', treeId: 't', nodeId: null });
    const seen = [];
    const warns = [];
    const remember = async (item) => { seen.push(item.name); if (item.name === 'a') throw new Error('boom'); };
    const res = await exportGlobalToMemory({ store, workspace: ws, remember, logger: { warn: (m) => warns.push(m), info: () => {} } });
    assert.equal(res.total, 2);
    assert.equal(res.ok, 1);
    assert.equal(res.skip, 1);
    assert.deepEqual(seen, ['a', 'b'], 'a 抛错后 b 仍应被尝试');
    assert.ok(warns.some((w) => /灌入失败/.test(w)));
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('exportGlobalToMemory: 无 _global → reason；remember 缺失 → 全 skip', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-exp-'));
  try {
    const empty = await exportGlobalToMemory({ store, workspace: ws, remember: async () => {} });
    assert.equal(empty.total, 0);
    assert.match(empty.reason, /无全局提炼/);
    store.summarizeGlobal(ws, { name: 'x', content: 'X', scope: 'global', treeId: 't', nodeId: null });
    const noRemember = await exportGlobalToMemory({ store, workspace: ws });
    assert.equal(noRemember.skip, 1);
    assert.match(noRemember.reason, /remember 注入缺失/);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('registerTreeExportCommand: 无 cwd → error；memory 被遮蔽 → 指引；可用 → 灌入成功', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-exp-'));
  try {
    let def = null;
    const madeRemember = [];
    const ctx = {
      commands: { register: (d) => { def = d; return () => {}; } },
      tools: {
        get: (name) => (name === 'memory_remember' ? { name } : undefined),
        execute: async (input) => {
          const call = input.calls[0];
          madeRemember.push(JSON.parse(call.arguments));
          return { results: [{ isError: false, value: { ok: true }, content: [] }] };
        },
      },
    };
    const logger = { info: () => {}, warn: () => {} };
    const dispose = registerTreeExportCommand(ctx, { store, logger });
    assert.ok(def);
    assert.equal(def.name, 'tree-export');
    // 无 cwd → error
    const noWs = await def.handler({ agent: { id: 'x', session: { header: { id: 'x' } } } });
    assert.equal(noWs.kind, 'error');
    // memory 工具不可用 → 指引（guard 移除后文案无 denyRemove）
    const blockedCtx = { commands: ctx.commands, tools: { get: () => undefined, execute: async () => ({ results: [] }) } };
    let def2 = null;
    blockedCtx.commands = { register: (d) => { def2 = d; return () => {}; } };
    registerTreeExportCommand(blockedCtx, { store, logger });
    store.summarizeGlobal(ws, { name: 'g', content: 'G', scope: 'global', treeId: 't', nodeId: null });
    const blocked = await def2.handler({ agent: { id: 's', session: { header: { id: 's', cwd: ws } } } });
    assert.equal(blocked.kind, 'error');
    assert.match(blocked.text, /memory_remember 在当前会话不可用/);
    // 可用 → 灌入成功
    const ok = await def.handler({ agent: { id: 's', session: { header: { id: 's', cwd: ws } } } });
    assert.equal(ok.kind, 'success');
    assert.match(ok.text, /1\/1/);
    assert.equal(madeRemember.length, 1);
    assert.equal(madeRemember[0].content, 'G');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});