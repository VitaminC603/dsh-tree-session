// 统一删除前取消单测：
// disposeSessions 唯一处置序列 cancel→wait→unindex→detach→deleteArtifacts→unregister；
// 取消失败记入 cancelFailures 不吞；五条删除路径（delete-node/delete-tree/cascade/
// cleanupOrphans/sideask-dispose）全部改调它——本文件覆盖前四条 + 单元序列断言
// （sideask dispose 的顺序断言在 sideask.test.mjs 既有测试中保留）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import * as store from '../lib/store.js';
import { disposeSessions } from '../lib/session-disposer.js';
import { createCascadeSweep } from '../lib/cascade.js';
import { cleanupOrphans } from '../lib/prune.js';
import { registerTreeApi } from '../lib/api.js';
import { useTempDshHome } from './_tmp-home.mjs';
// diag 隔离——DSH_HOME → tmp 目录，测试 diag 行不写生产 ~/.dsh/tree-diag.log（原理见 helper 头注）
useTempDshHome();

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-disp-'));
}

// ---- 单元：disposeSessions 序列断言 ----

test('disposeSessions：cancel→wait→unindex→detach→delete→unregister 序列成立', async () => {
  const root = tmp();
  try {
    // 会话文件目录（deleteSessionArtifacts 的删除目标）
    const paths = {
      sessionsRoot: path.join(root, 'sessions'),
      workspaceFile: path.join(root, 'storages', 'workspace.json'),
      projcacheSessions: path.join(root, 'storages', 'session_projcache', 'sessions'),
    };
    fs.mkdirSync(paths.sessionsRoot, { recursive: true });
    fs.mkdirSync(paths.projcacheSessions, { recursive: true });
    const sid = 'sess-order-probe';
    const sidDir = path.join(paths.sessionsRoot, 'slug-x', sid);
    fs.mkdirSync(sidDir, { recursive: true });
    fs.writeFileSync(path.join(sidDir, 'session.v4.jsonl.zstd'), 'placeholder');
    fs.writeFileSync(path.join(paths.projcacheSessions, `${sid}.json`), '{}');

    const events = [];
    const fileAt = {}; // 各探针时刻的会话文件存在性（断言 delete 位于 detach 之后、unregister 之前）
    const controller = {
      cancel: (req) => { events.push('cancel'); fileAt.cancel = fs.existsSync(sidDir); return { accepted: true }; },
      wait: async (req) => { events.push('wait'); fileAt.wait = fs.existsSync(sidDir); return { reason: 'idle' }; },
    };
    const fakeStore = { unindexSession: () => { events.push('unindex'); } };
    const fakeCtx = {
      get: (key) => {
        if (key === 'sessionController') return controller;
        if (key === 'workspaceRegistry') return {
          resolveByPath: async () => ({ detachSession: async () => { events.push('detach'); fileAt.detach = fs.existsSync(sidDir); } }),
        };
        return undefined;
      },
    };
    const fakeLive = { unregister: () => { events.push('unregister'); fileAt.unregister = !fs.existsSync(sidDir); } };

    const res = await disposeSessions(fakeCtx, {
      workspace: '/ws', sids: [sid], logger: null, live: fakeLive, store: fakeStore, paths,
    });
    assert.deepEqual(events, ['cancel', 'wait', 'unindex', 'detach', 'unregister'], '序列完整');
    assert.equal(fileAt.cancel, true, 'cancel 时文件尚在（取消先于删除）');
    assert.equal(fileAt.wait, true, 'wait 时文件尚在');
    assert.equal(fileAt.detach, true, 'detach 时文件尚在（删除后于 detach）');
    assert.equal(fileAt.unregister, true, 'unregister 时文件已删（删除先于 unregister）');
    assert.ok(!fs.existsSync(sidDir), '会话目录已删');
    assert.ok(!fs.existsSync(path.join(paths.projcacheSessions, `${sid}.json`)), 'projcache 已删');
    assert.deepEqual(res.detached, [sid]);
    assert.equal(res.cancelFailures.length, 0);
    assert.equal(res.detachResults[0].detach.ok, true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('disposeSessions：cancel/wait 抛错记入 cancelFailures 不吞、不阻塞删除', async () => {
  const root = tmp();
  try {
    const paths = {
      sessionsRoot: path.join(root, 'sessions'),
      workspaceFile: path.join(root, 'storages', 'workspace.json'),
      projcacheSessions: path.join(root, 'storages', 'session_projcache', 'sessions'),
    };
    fs.mkdirSync(paths.sessionsRoot, { recursive: true });
    fs.mkdirSync(paths.projcacheSessions, { recursive: true });
    const sid = 'sess-cancel-boom';
    const sidDir = path.join(paths.sessionsRoot, 'slug-x', sid);
    fs.mkdirSync(sidDir, { recursive: true });
    const controller = {
      cancel: () => { throw new Error('cancel boom'); },
      wait: async () => { throw new Error('wait boom'); },
    };
    const fakeCtx = { get: (key) => (key === 'sessionController' ? controller : undefined) };
    const res = await disposeSessions(fakeCtx, { workspace: '/ws', sids: [sid], paths });
    assert.equal(res.cancelFailures.length, 2, 'cancel+wait 两条失败均记录');
    assert.match(res.cancelFailures[0].error, /cancel boom/);
    assert.match(res.cancelFailures[1].error, /wait boom/);
    assert.ok(!fs.existsSync(sidDir), '取消失败不阻塞删除');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('disposeSessions：sessionController 不可用 → 记入 cancelFailures（不吞）、删除照做', async () => {
  const root = tmp();
  try {
    const paths = {
      sessionsRoot: path.join(root, 'sessions'),
      workspaceFile: path.join(root, 'storages', 'workspace.json'),
      projcacheSessions: path.join(root, 'storages', 'session_projcache', 'sessions'),
    };
    fs.mkdirSync(paths.sessionsRoot, { recursive: true });
    fs.mkdirSync(paths.projcacheSessions, { recursive: true });
    const sid = 'sess-no-controller';
    const sidDir = path.join(paths.sessionsRoot, 'slug-x', sid);
    fs.mkdirSync(sidDir, { recursive: true });
    const res = await disposeSessions({}, { workspace: '/ws', sids: [sid], paths }); // ctx 无 controller
    assert.equal(res.cancelFailures.length, 1);
    assert.match(res.cancelFailures[0].error, /不可用/);
    assert.ok(!fs.existsSync(sidDir), '删除照做');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ---- api 集成夹具（api.test.mjs 同款 mock connection.fetch.register）----

function mkApiCtx({ workspaces = [], sessionController = null, detachCalls = null } = {}) {
  const routes = new Map();
  const mkRegistry = () => ({
    list: () => workspaces,
    resolveByPath: async (p) => {
      const w = (workspaces || []).find((x) => x && x.path === p);
      if (!w) return undefined;
      return detachCalls ? { ...w, detachSession: async (sid) => { detachCalls.push(sid); } } : w;
    },
  });
  const ctx = {
    connection: {
      fetch: {
        register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path); },
      },
    },
    get: (key) => (key === 'workspaceRegistry' ? mkRegistry() : undefined),
  };
  if (sessionController) ctx.sessionController = sessionController;
  return { routes, ctx };
}

async function callRoute(routes, method, payload) {
  const route = routes.get('/api/tree-session/' + method);
  assert.ok(route, '路由已注册: ' + method);
  const body = JSON.stringify({ type: 'client-request', rpcId: 'test-rpc', method: 'tree-session/' + method, payload });
  const request = new Request('http://localhost/api/tree-session/' + method, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body,
  });
  const resp = await route.fetch(request);
  const envelope = await resp.json();
  return envelope.result.value; // 内层 reply
}

function mkCancelController(events) {
  return {
    cancel: (req) => { events.push(['cancel', req.sessionId]); return { accepted: true }; },
    wait: async (req) => { events.push(['wait', req.sessionId]); return { reason: 'idle' }; },
  };
}

test('delete-node 路径：cancel 先行（节点删除前取消在途回合）+ 会话产物删除', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-dn', { sessionId: 't-dn' });
    const node = store.addNode(ws, 't-dn', { title: 'N' });
    store.setNodeSession(ws, 't-dn', node.id, 'sess-dn-target');
    const events = [];
    const detachCalls = [];
    const { routes, ctx } = mkApiCtx({ workspaces: [{ id: 'w1', path: ws }], sessionController: mkCancelController(events), detachCalls });
    const dispose = registerTreeApi(ctx, { store, config: {}, logger: null });
    try {
      const reply = await callRoute(routes, 'delete-node', { workspace: ws, treeId: 't-dn', nodeId: node.id });
      assert.equal(reply.ok, true, JSON.stringify(reply));
      assert.ok(events.some((e) => e[0] === 'cancel' && e[1] === 'sess-dn-target'), 'cancel 被调用');
      assert.ok(events.some((e) => e[0] === 'wait' && e[1] === 'sess-dn-target'), 'wait 被调用');
      const cancelIdx = events.findIndex((e) => e[0] === 'cancel');
      const waitIdx = events.findIndex((e) => e[0] === 'wait');
      assert.ok(cancelIdx < waitIdx, 'cancel 先于 wait');
      assert.deepEqual(detachCalls, ['sess-dn-target'], 'detach 被调用');
      assert.equal(store.getNode(ws, 't-dn', node.id), null, '节点已删');
      assert.equal(reply.value.removedSessionIds.length, 1);
    } finally { dispose(); }
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('delete-tree 路径：cancel 先行 + 非根会话产物清理 + 根会话保留', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-dt', { sessionId: 't-dt' });
    const child = store.addNode(ws, 't-dt', { title: '子' });
    store.setNodeSession(ws, 't-dt', child.id, 'sess-dt-child');
    const events = [];
    const { routes, ctx } = mkApiCtx({ workspaces: [{ id: 'w1', path: ws }], sessionController: mkCancelController(events) });
    const dispose = registerTreeApi(ctx, { store, config: {}, logger: null });
    try {
      const reply = await callRoute(routes, 'delete-tree', { workspace: ws, treeId: 't-dt' });
      assert.equal(reply.ok, true, JSON.stringify(reply));
      assert.deepEqual(reply.value.removedSessions, ['sess-dt-child']);
      assert.equal(reply.value.keptRootSessionId, 't-dt');
      assert.ok(events.some((e) => e[0] === 'cancel' && e[1] === 'sess-dt-child'), 'cancel 先行');
      assert.ok(!store.treeExists(ws, 't-dt'), '树已删');
    } finally { dispose(); }
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('cascade 路径：级联删树前对绑定会话 cancel', async () => {
  const ws = tmp();
  try {
    fs.mkdirSync(path.join(ws, '.dsh-trees'), { recursive: true });
    const treeId = 'session-cascade-target-000';
    const tree = store.initTree(ws, treeId, { title: 't' });
    const child = store.addNode(ws, treeId, { parentId: tree.root, kind: 'child', title: 'c1' });
    store.setNodeSession(ws, treeId, child.id, 'sess-cascade-child'); // addNode 忽略 opts.sessionId（历史形态），显式绑定
    // 树目录 mtime 设旧（满足 mtime 宽限），连续 2 次 sweep 确认删除
    const dir = path.join(ws, '.dsh-trees', treeId);
    const old = (Date.now() - 20 * 60 * 1000) / 1000;
    fs.utimesSync(dir, old, old);
    const sessRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-disp-sess-'));
    const events = [];
    // ctx：sessionController 属性面（resolveController 兜底路径）
    const ctx = { sessionController: mkCancelController(events) };
    const cascade = createCascadeSweep({ store, ctx, logger: null, sessionsRoot: sessRoot });
    await cascade.sweep({ workspaces: [{ workspace: ws }] }); // 第 1 次：仅确认
    const removed = await cascade.sweep({ workspaces: [{ workspace: ws }] }); // 第 2 次：确认删除
    assert.equal(removed, 1);
    assert.ok(events.some((e) => e[0] === 'cancel' && e[1] === 'sess-cascade-child'), 'cascade cancel 先行');
    assert.ok(!fs.existsSync(dir), '树目录已移出');
    fs.rmSync(sessRoot, { recursive: true, force: true });
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('cleanupOrphans 路径：空白 side 孤儿删除前 cancel', async () => {
  const root = tmp();
  try {
    const ws = path.join(root, 'ws');
    fs.mkdirSync(ws, { recursive: true });
    fs.mkdirSync(path.join(ws, '.dsh-trees'), { recursive: true });
    const paths = {
      sessionsRoot: path.join(root, 'sessions'),
      workspaceFile: path.join(root, 'storages', 'workspace.json'),
      projcacheSessions: path.join(root, 'storages', 'session_projcache', 'sessions'),
    };
    fs.mkdirSync(paths.sessionsRoot, { recursive: true });
    fs.mkdirSync(paths.projcacheSessions, { recursive: true });
    // 空白 side 孤儿（origin=side、零消息）
    const sid = 'sess-orphan-cancel-probe';
    const dir = path.join(paths.sessionsRoot, '--slug--', sid);
    fs.mkdirSync(dir, { recursive: true });
    const header = JSON.stringify({ type: 'session', version: 4, id: sid, cwd: ws, origin: 'side', agentPreset: 'tree' });
    fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(header, 'utf8')));
    const events = [];
    const ctx = { sessionController: mkCancelController(events), get: () => undefined };
    const result = await cleanupOrphans(ctx, { info: () => {}, warn: () => {} }, { paths, config: { workspaceRoots: [ws] }, blankOrphanMinAgeMs: 0 });
    assert.ok(result.cleaned.blankStrays.includes(sid), '空白孤儿被清理');
    assert.ok(events.some((e) => e[0] === 'cancel' && e[1] === sid), 'cleanupOrphans cancel 先行');
    assert.ok(!fs.existsSync(dir), '会话文件已删');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});