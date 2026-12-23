// session-as-node 单测：newSessionId / resolveTreeContext / materializeNodeSession
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import { newSessionId, resolveTreeContext, materializeNodeSession } from '../lib/sessions.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-sess-node-'));
}

test('newSessionId: session-<uuid> 形态（对齐 ~/.dsh/sessions 实测）', () => {
  const id = newSessionId();
  assert.match(id, /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.notEqual(newSessionId(), id);
});

test('resolveTreeContext: 根会话 / 卡片会话 / 无关会话 / 空参', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-rt', { sessionId: 't-rt' });
    const r0 = resolveTreeContext(store, ws, 't-rt');
    assert.deepEqual(r0, { treeId: 't-rt', isRoot: true, cardNodeId: null });
    const a = store.addNode(ws, 't-rt', { title: 'A' });
    store.setNodeSession(ws, 't-rt', a.id, 'session-card-x');
    const r1 = resolveTreeContext(store, ws, 'session-card-x');
    assert.equal(r1.treeId, 't-rt');
    assert.equal(r1.isRoot, false);
    assert.equal(r1.cardNodeId, a.id);
    assert.equal(resolveTreeContext(store, ws, 'session-other'), null);
    assert.equal(resolveTreeContext(store, '', 'x'), null);
    assert.equal(resolveTreeContext(store, ws, ''), null);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('materializeNodeSession: 幂等 + parentSession lineage + 索引登记', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-mat', { sessionId: 't-mat' });
    const created = [];
    const agents = {
      create: async (opts) => { created.push(opts); return { agent: { id: opts.sessionId } }; },
    };
    const a = store.addNode(ws, 't-mat', { title: 'A' });
    const id1 = await materializeNodeSession({ store, agents, workspace: ws, treeId: 't-mat', nodeId: a.id });
    assert.match(id1, /^session-/);
    assert.equal(store.getNode(ws, 't-mat', a.id).sessionId, id1);
    assert.equal(store.resolveTreeForSession(ws, id1), 't-mat');
    // create 选项：cwd + agentPreset + parentSession=树会话（父卡片未物化时）
    assert.equal(created.length, 1);
    assert.equal(created[0].meta.cwd, ws);
    assert.equal(created[0].meta.agentPreset, 'tree');
    assert.equal(created[0].meta.parentSession, 't-mat');
    // 非根子卡片 → origin='side'（DSH 原生侧栏隐藏，RESEARCH-hide-child-sessions.md）
    assert.equal(created[0].meta.origin, 'side');
    // 幂等：二次调用直接返回，不再 create
    const id2 = await materializeNodeSession({ store, agents, workspace: ws, treeId: 't-mat', nodeId: a.id });
    assert.equal(id2, id1);
    assert.equal(created.length, 1);
    // 子卡片：parentSession=父卡片会话
    const b = store.addNode(ws, 't-mat', { title: 'B', parentId: a.id });
    const id3 = await materializeNodeSession({ store, agents, workspace: ws, treeId: 't-mat', nodeId: b.id });
    assert.equal(created.length, 2);
    assert.equal(created[1].meta.parentSession, id1);
    assert.equal(created[1].meta.origin, 'side');
    assert.equal(store.getNode(ws, 't-mat', b.id).sessionId, id3);
    // agents 缺失 → 抛错（调用方降级）
    await assert.rejects(
      () => materializeNodeSession({ store, agents: null, workspace: ws, treeId: 't-mat', nodeId: b.id }),
      /agents 服务不可用/,
    );
    // 节点不存在 → 抛错
    await assert.rejects(
      () => materializeNodeSession({ store, agents, workspace: ws, treeId: 't-mat', nodeId: 'nosuch' }),
      /节点不存在/,
    );
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('materializeNodeSession: 根守卫——未绑定根节点物化不打 origin=side（根保持可见=树入口）', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-mat-root', { sessionId: 't-mat-root' });
    const rootId = store.loadTree(ws, 't-mat-root').root;
    // 模拟历史遗留的未绑定根（initTree 正常已绑定根；物化根属异常路径）
    store.updateNode(ws, 't-mat-root', rootId, { sessionId: '' });
    const created = [];
    const agents = { create: async (opts) => { created.push(opts); return { agent: { id: opts.sessionId } }; } };
    const id = await materializeNodeSession({ store, agents, workspace: ws, treeId: 't-mat-root', nodeId: rootId });
    assert.match(id, /^session-/);
    assert.equal(created.length, 1);
    assert.equal(created[0].meta.origin, undefined, '根节点不打 origin（侧栏保持可见）');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('materializeNodeSession: 关系型节点（parentId=null+关系字段）物化打 origin=side', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-mat-rel', { sessionId: 't-mat-rel' });
    const rootId = store.loadTree(ws, 't-mat-rel').root;
    const d0 = store.loadTree(ws, 't-mat-rel').nodes[rootId].depth;
    const created = [];
    const agents = { create: async (opts) => { created.push(opts); return { agent: { id: opts.sessionId } }; } };
    const par = store.addNode(ws, 't-mat-rel', { parentId: null, depth: d0, parallelSourceId: rootId, title: 'D' });
    await materializeNodeSession({ store, agents, workspace: ws, treeId: 't-mat-rel', nodeId: par.id });
    assert.equal(created[0].meta.origin, 'side', '发散节点打 side 隐藏');
    const br = store.addNode(ws, 't-mat-rel', { parentId: null, depth: d0, branchingSourceId: rootId, branchingSourceMessageId: 'START', title: 'B' });
    await materializeNodeSession({ store, agents, workspace: ws, treeId: 't-mat-rel', nodeId: br.id });
    assert.equal(created[1].meta.origin, 'side', '分支节点打 side 隐藏');
    const sm = store.addNode(ws, 't-mat-rel', { parentId: null, depth: d0, summarySourceId: rootId, title: 'S' });
    await materializeNodeSession({ store, agents, workspace: ws, treeId: 't-mat-rel', nodeId: sm.id });
    assert.equal(created[2].meta.origin, 'side', '总结节点打 side 隐藏');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
// ---- ：物化竞态（孤儿会话）----

test('物化竞态：并发×2 共享同一 create（不孤儿会话、同 sid、settle 后清条目）', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-mat-race', { sessionId: 't-mat-race' });
    const a = store.addNode(ws, 't-mat-race', { title: 'A' });
    let createCount = 0;
    const agents = {
      create: async (opts) => {
        createCount += 1;
        await new Promise((r) => setTimeout(r, 30)); // 模拟 create 延迟（双击窗口期）
        return { agent: { id: opts.sessionId } };
      },
    };
    const p1 = materializeNodeSession({ store, agents, workspace: ws, treeId: 't-mat-race', nodeId: a.id });
    const p2 = materializeNodeSession({ store, agents, workspace: ws, treeId: 't-mat-race', nodeId: a.id });
    const [sid1, sid2] = await Promise.all([p1, p2]);
    assert.equal(createCount, 1, 'agents.create 只一次（两次 create→孤儿会话）');
    assert.equal(sid1, sid2, '并发返回同一 sessionId');
    assert.equal(store.getNode(ws, 't-mat-race', a.id).sessionId, sid1, '节点绑定=共享 sid');
    // settle 后 map 条目已删：再调走幂等路（不 create、返回既有 sid）
    const sid3 = await materializeNodeSession({ store, agents, workspace: ws, treeId: 't-mat-race', nodeId: a.id });
    assert.equal(sid3, sid1);
    assert.equal(createCount, 1);
    // 失败 settle 同样删条目：失败后重试可重新 create（不永久封禁）
    const b2 = store.addNode(ws, 't-mat-race', { title: 'B2' });
    let failCount = 0;
    const badAgents = { create: async () => { failCount += 1; await new Promise((r) => setTimeout(r, 10)); throw new Error('create down'); } };
    await assert.rejects(materializeNodeSession({ store, agents: badAgents, workspace: ws, treeId: 't-mat-race', nodeId: b2.id }), /create down/);
    await assert.rejects(materializeNodeSession({ store, agents: badAgents, workspace: ws, treeId: 't-mat-race', nodeId: b2.id }), /create down/);
    assert.equal(failCount, 2, '失败 settle 清条目，重试重新 create');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
