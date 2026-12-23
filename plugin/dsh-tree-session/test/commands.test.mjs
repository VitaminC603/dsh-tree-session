// /tree 命令单测（mock ctx.commands + tmpdir 真实 store）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import { registerTreeCommand } from '../lib/commands.js';

test('registerTreeCommand: commands 不可用 → noop 不抛', () => {
  const warns = [];
  const logger = { warn: (m) => warns.push(m), info: () => {} };
  const dispose = registerTreeCommand({ get: () => undefined }, { store, logger });
  assert.equal(typeof dispose, 'function');
  dispose();
  assert.ok(warns.some((w) => /commands 服务不可用/.test(w)));
});

test('registerTreeCommand: handler 返回树状态摘要（success）', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-cmd-'));
  try {
    let def = null;
    const ctx = { commands: { register: (d) => { def = d; return () => {}; } } };
    const dispose = registerTreeCommand(ctx, { store, logger: { info: () => {}, warn: () => {} } });
    assert.ok(def, '应注册命令');
    assert.equal(def.name, 'tree');
    store.initTree(ws, 's1', { sessionId: 's1', rootTitle: '根' });
    store.addNode(ws, 's1', { title: '分支A' });
    const invocation = { agent: { id: 's1', session: { header: { id: 's1', cwd: ws } } } };
    const res = await def.handler(invocation);
    assert.equal(res.kind, 'success');
    assert.match(res.text, /节点数：2/);
    assert.match(res.text, /活跃节点：分支A/);
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('registerTreeCommand: 无树 → success 提示；无 cwd → error', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-cmd-'));
  try {
    let def = null;
    const ctx = { commands: { register: (d) => { def = d; return () => {}; } } };
    registerTreeCommand(ctx, { store, logger: { info: () => {}, warn: () => {} } });
    const noTree = await def.handler({ agent: { id: 'none', session: { header: { id: 'none', cwd: ws } } } });
    assert.equal(noTree.kind, 'success');
    assert.match(noTree.text, /还没有想法树/);
    const noWs = await def.handler({ agent: { id: 'x', session: { header: { id: 'x' } } } });
    assert.equal(noWs.kind, 'error');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
test('/tree 卡片会话：index 反查父树显示状态（非「还没有想法树」误导）', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-cmd-card-'));
  try {
    let def = null;
    const ctx = { commands: { register: (d) => { def = d; return () => {}; } } };
    registerTreeCommand(ctx, { store, logger: { info: () => {}, warn: () => {} } });
    // 根会话 s-root 建树；卡片会话 s-card 绑定到子节点（index：s-card → 树 s-root）
    store.initTree(ws, 's-root', { sessionId: 's-root', rootTitle: '根' });
    const tree0 = store.loadTree(ws, 's-root');
    const card = store.addNode(ws, 's-root', { parentId: tree0.root, title: '深潜卡' });
    store.setNodeSession(ws, 's-root', card.id, 's-card');
    // 卡片会话内 /tree → 显示父树状态 + 卡片注记（避免误导「还没有想法树」）
    const res = await def.handler({ agent: { id: 's-card', session: { header: { id: 's-card', cwd: ws } } } });
    assert.equal(res.kind, 'success');
    assert.match(res.text, /卡片会话，显示父树状态/, '卡片注记');
    assert.match(res.text, /节点数：2/, '父树状态（根+卡片）');
    assert.doesNotMatch(res.text, /还没有想法树/, '不再误导');
    // 根会话如常（无注记）
    const resRoot = await def.handler({ agent: { id: 's-root', session: { header: { id: 's-root', cwd: ws } } } });
    assert.equal(resRoot.kind, 'success');
    assert.doesNotMatch(resRoot.text, /卡片会话/, '根会话无注记');
    assert.match(resRoot.text, /节点数：2/);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
