// 工作区治理单测（prune.js）：陈旧登记注销 + 孤儿治理。
// 全部用 tmp 路径隔离（paths 注入），不触碰真实 ~/.dsh。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import * as store from '../lib/store.js';
import {
  sessionFileExists, staleSessionIds, staleRegistrations,
  findWorkspaceBySession, readSessionMeta, deleteSessionArtifacts,
  detachSessionFromRegistry, pruneStale, scanOrphans, cleanupOrphans,
  sweepBlankSideOrphans, locateSessionFile,
} from '../lib/prune.js';
import { useTempDshHome } from './_tmp-home.mjs';
// diag 隔离——DSH_HOME → tmp 目录，测试 diag 行不写生产 ~/.dsh/tree-diag.log（原理见 helper 头注）
useTempDshHome();

const SLUG = '--test-ws--';

function mk() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-prune-'));
  const paths = {
    sessionsRoot: path.join(root, 'sessions'),
    workspaceFile: path.join(root, 'storages', 'workspace.json'),
    projcacheSessions: path.join(root, 'storages', 'session_projcache', 'sessions'),
  };
  fs.mkdirSync(paths.sessionsRoot, { recursive: true });
  fs.mkdirSync(path.dirname(paths.workspaceFile), { recursive: true });
  fs.mkdirSync(paths.projcacheSessions, { recursive: true });
  return { root, paths };
}

function writeWorkspaceJson(paths, records) {
  const tables = {};
  for (const r of records) {
    tables[r.id] = { path: r.path, title: r.title || r.id, sessionIds: r.sessionIds, createdAt: '', updatedAt: '' };
  }
  fs.writeFileSync(paths.workspaceFile, JSON.stringify({ unit: {}, global: {}, tables: { workspaces: tables } }), 'utf8');
}

function writeSessionFile(paths, sid, header, extraLines = []) {
  const dir = path.join(paths.sessionsRoot, SLUG, sid);
  fs.mkdirSync(dir, { recursive: true });
  const lines = [JSON.stringify({ type: 'session', version: 4, id: sid, ...header })];
  for (const l of extraLines) lines.push(JSON.stringify(l));
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(lines.join('\n'), 'utf8')));
  return dir;
}

function mockCtx({ registry = null, controller = null } = {}) {
  return {
    get: (key) => {
      if (key === 'workspaceRegistry') return registry || undefined;
      if (key === 'workspaceController') return controller || undefined;
      return undefined;
    },
  };
}

function mkEntityRegistry(entities, detachCalls) {
  return {
    list: () => entities,
    get: (id) => entities.find((e) => e.id === id),
    resolveByPath: async (p) => {
      const w = entities.find((e) => e.path === p);
      if (!w) return undefined;
      return detachCalls ? { ...w, detachSession: async (sid) => { detachCalls.push(sid); } } : w;
    },
  };
}

const silent = { info: () => {}, warn: () => {} };

test('staleRegistrations/staleSessionIds：只报文件已不存在的登记 id', () => {
  const { root, paths } = mk();
  try {
    const ws = path.join(root, 'ws-a');
    fs.mkdirSync(ws);
    writeSessionFile(paths, 'session-live', { cwd: ws, origin: undefined });
    writeWorkspaceJson(paths, [
      { id: 'w1', path: ws, sessionIds: ['session-live', 'session-dead-1', 'session-dead-2'] },
    ]);
    assert.deepEqual(staleSessionIds(paths), ['session-dead-1', 'session-dead-2']);
    const regs = staleRegistrations(paths);
    assert.equal(regs.length, 2);
    assert.equal(regs[0].workspaceId, 'w1');
    assert.equal(regs[0].path, ws);
    assert.ok(!regs.some((r) => r.sessionId === 'session-live'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('findWorkspaceBySession：登记反查（new-tree 空白会话兜底）', () => {
  const { root, paths } = mk();
  try {
    const ws = path.join(root, 'ws-b');
    writeWorkspaceJson(paths, [
      { id: 'w1', path: ws, sessionIds: ['session-a'] },
      { id: 'w2', path: path.join(root, 'ws-c'), sessionIds: ['session-b'] },
    ]);
    assert.deepEqual(findWorkspaceBySession('session-a', paths), { workspaceId: 'w1', path: ws });
    assert.equal(findWorkspaceBySession('session-b', paths).workspaceId, 'w2');
    assert.equal(findWorkspaceBySession('session-zzz', paths), null);
    assert.equal(findWorkspaceBySession(null, paths), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('readSessionMeta：header 解析 + blank 判据（早退）；缺文件 null', () => {
  const { root, paths } = mk();
  try {
    const ws = path.join(root, 'ws-c');
    writeSessionFile(paths, 'sess-blank', { cwd: ws, origin: 'side', agentPreset: 'tree' });
    writeSessionFile(paths, 'sess-msg', { cwd: ws }, [
      { type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }] } },
      { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'yo' }] } } },
    ]);
    const b = readSessionMeta('sess-blank', paths);
    assert.equal(b.header.origin, 'side');
    assert.equal(b.blank, true, 'blank');
    const m = readSessionMeta('sess-msg', paths);
    assert.equal(m.blank, false, '有消息非 blank');
    assert.equal(readSessionMeta('sess-nope', paths), null);
    assert.ok(sessionFileExists('sess-blank', paths));
    assert.ok(!sessionFileExists('sess-nope', paths));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('deleteSessionArtifacts：会话目录 + projcache 同删', () => {
  const { root, paths } = mk();
  try {
    const dir = writeSessionFile(paths, 'sess-del', { cwd: root });
    const pc = path.join(paths.projcacheSessions, 'sess-del.json');
    fs.writeFileSync(pc, '{}', 'utf8');
    deleteSessionArtifacts('sess-del', silent, paths);
    assert.ok(!fs.existsSync(dir), '会话目录已删');
    assert.ok(!fs.existsSync(pc), 'projcache 已删');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('detachSessionFromRegistry：resolveByPath → detachSession；无 registry 报 reason', async () => {
  const { root } = mk();
  try {
    const calls = [];
    const entity = { id: 'w1', path: path.join(root, 'ws'), detachSession: async (sid) => { calls.push(sid); } };
    const registry = { resolveByPath: async () => entity };
    const r1 = await detachSessionFromRegistry(mockCtx({ registry }), entity.path, 'sess-x', silent);
    assert.equal(r1.ok, true);
    assert.deepEqual(calls, ['sess-x']);
    const r2 = await detachSessionFromRegistry(mockCtx({}), null, 'sess-x', silent);
    assert.equal(r2.ok, false);
    assert.ok(r2.reason);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('pruneStale：detach 主手段 / archive 降级 / 双缺失记 failed', async () => {
  const { root, paths } = mk();
  try {
    const ws = path.join(root, 'ws');
    writeWorkspaceJson(paths, [{ id: 'w1', path: ws, sessionIds: ['session-dead'] }]);
    const opts = { paths };
    // 1) detach 主手段
    const detachCalls = [];
    const entity = { id: 'w1', path: ws, detachSession: async (sid) => { detachCalls.push(sid); } };
    const r1 = await pruneStale(mockCtx({ registry: { get: () => entity, list: () => [entity] } }), silent, opts);
    assert.deepEqual(r1.detached, ['session-dead']);
    assert.deepEqual(detachCalls, ['session-dead']);
    // 2) detach 不可用 → workspaceController.archiveSession 降级
    const archCalls = [];
    const controller = { archiveSession: async (sid) => { archCalls.push(sid); } };
    const r2 = await pruneStale(mockCtx({ controller }), silent, opts);
    assert.deepEqual(r2.fallbackArchived, ['session-dead']);
    assert.deepEqual(archCalls, ['session-dead']);
    // 3) 双缺失 → failed
    const r3 = await pruneStale(mockCtx({}), silent, opts);
    assert.deepEqual(r3.failed, ['session-dead']);
    assert.equal(r3.stale, 1);
    // 4) 无陈旧 → 空结果
    writeWorkspaceJson(paths, []);
    const r4 = await pruneStale(mockCtx({}), silent, opts);
    assert.equal(r4.stale, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

function mkTreeEnv(paths, root) {
  // 一个工作区根：树 + 索引 + 各类目录形态
  const ws = path.join(root, 'ws-env');
  const treesRoot = path.join(ws, '.dsh-trees');
  fs.mkdirSync(treesRoot, { recursive: true });
  return { ws, treesRoot };
}

test('scanOrphans：side 孤儿（空白/有内容/已绑定）+ 陈旧索引 + 空壳/不可达树', async () => {
  const { root, paths } = mk();
  try {
    const { ws, treesRoot } = mkTreeEnv(paths, root);
    // 树：根 + 子卡（绑定 sess-bound）；根会话文件在盘（否则 tree-1 会被报不可达）
    writeSessionFile(paths, 'sess-root', { cwd: ws, agentPreset: 'standard' });
    store.initTree(ws, 'tree-1', { sessionId: 'sess-root' });
    const child = store.addNode(ws, 'tree-1', { title: '子卡' });
    writeSessionFile(paths, 'sess-bound', { cwd: ws, origin: 'side' });
    store.setNodeSession(ws, 'tree-1', child.id, 'sess-bound');
    // 索引：绑定条目 + 陈旧条目（会话文件没了）
    store.indexNodeSession(ws, 'tree-1', 'n-x', 'sess-index-dead');
    // side 孤儿：空白 + 有内容
    writeSessionFile(paths, 'sess-stray-blank', { cwd: ws, origin: 'side', agentPreset: 'tree' });
    writeSessionFile(paths, 'sess-stray-msg', { cwd: ws, origin: 'side' }, [
      { type: 'user/message', data: { content: [{ type: 'text', text: '有内容' }] } },
    ]);
    // 非 side 会话（standard）不是孤儿
    writeSessionFile(paths, 'sess-standard', { cwd: ws, agentPreset: 'standard' });
    // 空壳树目录（无 tree.json、无内容）+ 部分残留（有 node 文件）
    fs.mkdirSync(path.join(treesRoot, 'dir-empty'), { recursive: true });
    fs.mkdirSync(path.join(treesRoot, 'dir-partial', 'nodes'), { recursive: true });
    fs.writeFileSync(path.join(treesRoot, 'dir-partial', 'nodes', 'orphan.md'), 'x', 'utf8');
    // 不可达树：tree.json 在而根会话文件没了
    store.initTree(ws, 'tree-dead-root', { sessionId: 'sess-gone-root' });
    fs.rmSync(path.join(paths.sessionsRoot, SLUG, 'sess-gone-root'), { recursive: true, force: true });
    // initTree 会建 sess-gone-root 吗？不会（initTree 只写树文件）。确保它不存在：
    assert.ok(!fs.existsSync(path.join(treesRoot, 'dir-empty', 'tree.json')));

    const report = await scanOrphans(mockCtx({}), { paths, config: { workspaceRoots: [ws] } });
    const strayIds = report.sideStrays.map((s) => s.sessionId).sort();
    assert.deepEqual(strayIds, ['sess-stray-blank', 'sess-stray-msg'], 'bound/standard 不算孤儿');
    const blank = report.sideStrays.find((s) => s.sessionId === 'sess-stray-blank');
    assert.equal(blank.blank, true);
    assert.equal(blank.registered, false);
    const msg = report.sideStrays.find((s) => s.sessionId === 'sess-stray-msg');
    assert.equal(msg.blank, false);
    // 陈旧索引
    assert.ok(report.staleIndex.some((i) => i.sessionId === 'sess-index-dead'), '索引陈旧条目');
    assert.ok(!report.staleIndex.some((i) => i.sessionId === 'sess-bound'), '绑定条目不陈旧');
    // 空壳/部分残留
    const de = report.emptyTreeDirs.find((d) => d.treeId === 'dir-empty');
    assert.ok(de && de.empty === true);
    const dp = report.emptyTreeDirs.find((d) => d.treeId === 'dir-partial');
    assert.ok(dp && dp.empty === false);
    // 不可达树
    assert.ok(report.unreachableTrees.some((t) => t.treeId === 'tree-dead-root' && t.reason === 'root-session-missing'));
    assert.ok(!report.unreachableTrees.some((t) => t.treeId === 'tree-1'), '活树不报');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('scanOrphans：registry.list() 提供工作区根', async () => {
  const { root, paths } = mk();
  try {
    const ws = path.join(root, 'ws-reg');
    const entity = { id: 'w1', path: ws };
    const report = await scanOrphans(mockCtx({ registry: { list: () => [entity], get: () => entity } }), { paths });
    assert.deepEqual(report.workspaces, [ws]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('scanOrphans：scope=tree 不读会话文件（sideStrays 空，树侧照常）', async () => {
  const { root, paths } = mk();
  try {
    const ws = path.join(root, 'ws-tree-scope');
    fs.mkdirSync(path.join(ws, '.dsh-trees'), { recursive: true });
    writeSessionFile(paths, 'sess-scope-side', { cwd: ws, origin: 'side' }); // full 会抓到
    const full = await scanOrphans(mockCtx({}), { paths, config: { workspaceRoots: [ws] } });
    assert.equal(full.sideStrays.length, 1, 'full scope 抓到 side 孤儿');
    const tree = await scanOrphans(mockCtx({}), { paths, config: { workspaceRoots: [ws] }, scope: 'tree' });
    assert.equal(tree.sideStrays.length, 0, 'tree scope 不扫会话文件');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('cleanupOrphans：空白孤儿清理（含登记 detach）/ 有内容只报告 / 索引+空壳清理', async () => {
  const { root, paths } = mk();
  try {
    const { ws, treesRoot } = mkTreeEnv(paths, root);
    store.initTree(ws, 'tree-c', { sessionId: 'sess-root-c' });
    // 空白孤儿（已登记 → detach）+ 空白孤儿（未登记）+ 有内容孤儿
    const dirBlankReg = writeSessionFile(paths, 'sess-blank-reg', { cwd: ws, origin: 'side' });
    writeSessionFile(paths, 'sess-blank-unreg', { cwd: ws, origin: 'side' });
    writeSessionFile(paths, 'sess-content', { cwd: ws, origin: 'side' }, [
      { type: 'user/message', data: { content: [{ type: 'text', text: '内容' }] } },
    ]);
    writeWorkspaceJson(paths, [{ id: 'w1', path: ws, sessionIds: ['sess-blank-reg', 'sess-root-c'] }]);
    // 陈旧索引 + 空壳目录
    store.indexNodeSession(ws, 'tree-c', 'n-dead', 'sess-index-dead2');
    fs.mkdirSync(path.join(treesRoot, 'dir-empty2'), { recursive: true });
    const detachCalls = [];
    const entity = { id: 'w1', path: ws };
    const ctx = mockCtx({ registry: mkEntityRegistry([entity], detachCalls) });
    const result = await cleanupOrphans(ctx, silent, { paths, config: { workspaceRoots: [ws] }, blankOrphanMinAgeMs: 0 });
    // 清理结果
    assert.deepEqual(result.cleaned.blankStrays.sort(), ['sess-blank-reg', 'sess-blank-unreg']);
    assert.ok(!fs.existsSync(dirBlankReg), '空白孤儿文件已删');
    assert.deepEqual(detachCalls, ['sess-blank-reg'], '已登记的空白孤儿 detach');
    assert.equal(result.cleaned.indexEntries, 1, '陈旧索引清理');
    assert.equal(result.cleaned.emptyTreeDirs, 1, '空壳目录清理');
    assert.ok(!fs.existsSync(path.join(treesRoot, 'dir-empty2')));
    // 跳过项
    assert.equal(result.skipped.contentStrays.length, 1);
    assert.equal(result.skipped.contentStrays[0].sessionId, 'sess-content');
    assert.ok(fs.existsSync(path.join(paths.sessionsRoot, SLUG, 'sess-content')), '有内容孤儿文件保留');
    // 索引文件已重写（陈旧键没了）
    const idx = JSON.parse(fs.readFileSync(path.join(treesRoot, 'index.json'), 'utf8'));
    assert.ok(!idx.bySession['sess-index-dead2'], '陈旧索引键已删');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('cleanupOrphans：不可达树/部分残留只报告不删', async () => {
  const { root, paths } = mk();
  try {
    const { ws, treesRoot } = mkTreeEnv(paths, root);
    // 不可达树：tree.json 在、根会话没了
    store.initTree(ws, 'tree-ur', { sessionId: 'sess-ur-root' });
    fs.rmSync(path.join(paths.sessionsRoot, SLUG, 'sess-ur-root'), { recursive: true, force: true });
    // 部分残留目录
    fs.mkdirSync(path.join(treesRoot, 'dir-p2', 'artifacts'), { recursive: true });
    fs.writeFileSync(path.join(treesRoot, 'dir-p2', 'artifacts', 'a.txt'), 'x', 'utf8');
    const result = await cleanupOrphans(mockCtx({}), silent, { paths, config: { workspaceRoots: [ws] } });
    assert.equal(result.skipped.unreachableTrees.length, 1);
    assert.equal(result.skipped.unreachableTrees[0].treeId, 'tree-ur');
    assert.equal(result.skipped.partialTreeDirs.length, 1);
    assert.ok(store.treeExists(ws, 'tree-ur'), '不可达树目录保留（待人工）');
    assert.ok(fs.existsSync(path.join(treesRoot, 'dir-p2')), '部分残留目录保留');
    assert.equal(result.cleaned.emptyTreeDirs, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ===== 孤儿 side 会话清扫（登记∧未绑定∧origin=side∧blank → 注销）=====

test('sweepBlankSideOrphans：空白 side 孤儿注销；有内容/standard/绑定/当前全不动', async () => {
  const { root, paths } = mk();
  try {
    const ws = path.join(root, 'ws-orphan');
    fs.mkdirSync(ws);
    writeSessionFile(paths, 'sess-orphan-blank', { cwd: ws, origin: 'side' });
    writeSessionFile(paths, 'sess-orphan-content', { cwd: ws, origin: 'side' }, [{ type: 'user/message', data: { content: [] } }]);
    writeSessionFile(paths, 'sess-standard-draft', { cwd: ws, origin: undefined });
    writeSessionFile(paths, 'sess-bound-card', { cwd: ws, origin: 'side' });
    writeSessionFile(paths, 'sess-current-view', { cwd: ws, origin: 'side' });
    const sids = ['sess-orphan-blank', 'sess-orphan-content', 'sess-standard-draft', 'sess-bound-card', 'sess-current-view'];
    writeWorkspaceJson(paths, [{ id: 'w1', path: ws, sessionIds: sids }]);
    const detachCalls = [];
    const ctx = mockCtx({ registry: mkEntityRegistry([{ id: 'w1', path: ws, sessionIds: sids }], detachCalls) });
    const r = await sweepBlankSideOrphans(ctx, silent, {
      workspace: ws, paths, currentSessionId: 'sess-current-view', boundSessionIds: new Set(['sess-bound-card']),
    });
    assert.deepEqual(r.detached, ['sess-orphan-blank'], '仅空白未绑定 side 孤儿被注销');
    assert.deepEqual(detachCalls, ['sess-orphan-blank']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('sweepBlankSideOrphans：实体 sessionIds 空回退 workspace.json；绑定集 store 扫树自建', async () => {
  const { root, paths } = mk();
  try {
    const ws = path.join(root, 'ws-fallback');
    fs.mkdirSync(ws);
    writeSessionFile(paths, 'sess-side-orphan2', { cwd: ws, origin: 'side' });
    writeSessionFile(paths, 'sess-bound2', { cwd: ws, origin: 'side' });
    writeWorkspaceJson(paths, [{ id: 'w1', path: ws, sessionIds: ['sess-side-orphan2', 'sess-bound2'] }]);
    // 树：节点绑定 sess-bound2 → store 扫树建绑定集应豁免它
    store.initTree(ws, 'tree-fb', { title: 'T' });
    const tree = store.loadTree(ws, 'tree-fb');
    const n = store.addNode(ws, 'tree-fb', { parentId: tree.root, title: '卡' });
    store.setNodeSession(ws, 'tree-fb', n.id, 'sess-bound2');
    const detachCalls = [];
    // 实体 sessionIds=[]（空/未就绪）→ 登记枚举回退 workspace.json 文件
    const entity = { id: 'w1', path: ws, sessionIds: [], detachSession: async (sid) => { detachCalls.push(sid); } };
    const ctx = mockCtx({ registry: { list: () => [entity], get: () => entity, resolveByPath: async (p) => (p === ws ? entity : undefined) } });
    const r = await sweepBlankSideOrphans(ctx, silent, { workspace: ws, paths, store });
    assert.deepEqual(r.detached, ['sess-side-orphan2'], '文件回退检出 + store 绑定集豁免');
    assert.deepEqual(detachCalls, ['sess-side-orphan2']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('sweepBlankSideOrphans：大文件护栏跳过不读头（活跃对话不 blank）', async () => {
  const { root, paths } = mk();
  try {
    const ws = path.join(root, 'ws-big');
    fs.mkdirSync(ws);
    writeSessionFile(paths, 'sess-big-side', { cwd: ws, origin: 'side' });
    writeWorkspaceJson(paths, [{ id: 'w1', path: ws, sessionIds: ['sess-big-side'] }]);
    const detachCalls = [];
    const ctx = mockCtx({ registry: mkEntityRegistry([{ id: 'w1', path: ws, sessionIds: ['sess-big-side'] }], detachCalls) });
    const r = await sweepBlankSideOrphans(ctx, silent, { workspace: ws, paths, maxBytes: 10 });
    assert.deepEqual(r.detached, [], '≤maxBytes 才读头');
    assert.equal(r.skippedLarge, 1);
    assert.deepEqual(detachCalls, []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('locateSessionFile：命中返回路径；缺失返回 null', () => {
  const { root, paths } = mk();
  try {
    writeSessionFile(paths, 'sess-locate', { cwd: root });
    assert.ok(locateSessionFile('sess-locate', paths), '命中');
    assert.equal(locateSessionFile('sess-nope', paths), null, '缺失 null');
    assert.equal(locateSessionFile(null, paths), null, '空 id null');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
