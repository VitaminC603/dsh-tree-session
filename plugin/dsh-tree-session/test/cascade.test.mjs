// test/cascade.test.mjs — 级联删除扫单测（安全化：连续 tick 确认 + mtime 宽限 + trash）。
// 「单次 sessionFileExists=false 即 rmSync 整目录」会令新树/DSH_HOME 非默认误删；
// 「连续 ≥2 tick 确认缺失 + 树目录 mtime >10 分钟」才移入 .dsh-trees-trash。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCascadeSweep, sessionFileExists, TRASH_ROOT } from '../lib/cascade.js';
import * as store from '../lib/store.js';
import { useTempDshHome } from './_tmp-home.mjs';
// diag 隔离——DSH_HOME → tmp 目录，测试 diag 行不写生产 ~/.dsh/tree-diag.log（原理见 helper 头注）
useTempDshHome();

function mkWorkspace() {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-ws-'));
  fs.mkdirSync(path.join(ws, '.dsh-trees'), { recursive: true });
  return ws;
}
function mkSessionsRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-sess-'));
}
// 把树目录 mtime 设到 (now - minsAgo) —— mtime 宽限判据用真 fs mtime。
function ageDirMtime(dir, minsAgo) {
  const t = (Date.now() - minsAgo * 60 * 1000) / 1000;
  fs.utimesSync(dir, t, t);
}

test('单次缺失不删：第一次 sweep 只记确认计数，树目录保留', async () => {
  const ws = mkWorkspace();
  const sessRoot = mkSessionsRoot();
  const treeId = 'session-root-missing-0000';
  const tree = store.initTree(ws, treeId, { title: 't' });
  ageDirMtime(path.join(ws, '.dsh-trees', treeId), 20); // mtime 够旧（隔离 tick 计数变量）
  const cascade = createCascadeSweep({ store, ctx: null, logger: null, sessionsRoot: sessRoot });
  const removed = await cascade.sweep({ workspaces: [{ workspace: ws }] });
  assert.equal(removed, 0, '单次缺失不删');
  assert.ok(fs.existsSync(path.join(ws, '.dsh-trees', treeId)), '树目录保留');
  assert.equal(cascade.missState.size, 1, '确认计数已记');
});

test('连续确认后移入 trash：第 2 次 sweep（mtime 宽限满足）→ 目录移入 .dsh-trees-trash', async () => {
  const ws = mkWorkspace();
  const sessRoot = mkSessionsRoot();
  const treeId = 'session-confirm-trash-00';
  const tree = store.initTree(ws, treeId, { title: 't' });
  const child = store.addNode(ws, treeId, { parentId: tree.root, kind: 'child', title: 'c1' });
  store.setNodeSession(ws, treeId, child.id, 'sess-cascade-child');
  const dir = path.join(ws, '.dsh-trees', treeId);
  ageDirMtime(dir, 20);
  const cascade = createCascadeSweep({ store, ctx: null, logger: null, sessionsRoot: sessRoot });
  let removed = await cascade.sweep({ workspaces: [{ workspace: ws }] });
  assert.equal(removed, 0, '第 1 次：仅确认');
  removed = await cascade.sweep({ workspaces: [{ workspace: ws }] });
  assert.equal(removed, 1, '第 2 次：确认删除');
  assert.ok(!fs.existsSync(dir), '树目录已移出 .dsh-trees');
  // trash 在 .dsh-trees 之外（兄弟目录），含 <ts>-<treeId>
  const trashRoot = path.join(ws, TRASH_ROOT);
  assert.ok(fs.existsSync(trashRoot), 'trash 目录已建（.dsh-trees 之外）');
  const trashed = fs.readdirSync(trashRoot);
  assert.equal(trashed.length, 1);
  assert.ok(trashed[0].endsWith(treeId), 'trash 子目录含 treeId');
  assert.ok(fs.existsSync(path.join(trashRoot, trashed[0], 'tree.json')), '树数据完整移入 trash（非销毁）');
  // 绑定会话已注销索引
  assert.equal(store.resolveTreeForSession(ws, 'sess-cascade-child'), null, '绑定会话索引已清');
});

test('mtime 宽限：连续确认但树目录 mtime 新（<10 分钟）→ 不删（新树日志未落盘暂时态）', async () => {
  const ws = mkWorkspace();
  const sessRoot = mkSessionsRoot();
  const treeId = 'session-fresh-tree-000';
  store.initTree(ws, treeId, { title: 't' });
  // mtime = 现在（新树）
  const cascade = createCascadeSweep({ store, ctx: null, logger: null, sessionsRoot: sessRoot });
  await cascade.sweep({ workspaces: [{ workspace: ws }] }); // count=1
  const removed = await cascade.sweep({ workspaces: [{ workspace: ws }] }); // count=2 但 mtime 新
  assert.equal(removed, 0, 'mtime 宽限内不删');
  assert.ok(fs.existsSync(path.join(ws, '.dsh-trees', treeId)), '新树保留');
});

test('根 session 文件存在 → 树不动（计数清零）', async () => {
  const ws = mkWorkspace();
  const sessRoot = mkSessionsRoot();
  const treeId = 'session-root-alive-0000';
  store.initTree(ws, treeId, { title: 't' });
  const dir = path.join(sessRoot, 'slug-x', treeId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), 'placeholder');
  ageDirMtime(path.join(ws, '.dsh-trees', treeId), 20);
  const cascade = createCascadeSweep({ store, ctx: null, logger: null, sessionsRoot: sessRoot });
  await cascade.sweep({ workspaces: [{ workspace: ws }] });
  const removed = await cascade.sweep({ workspaces: [{ workspace: ws }] });
  assert.equal(removed, 0, '根在树不动');
  assert.ok(fs.existsSync(path.join(ws, '.dsh-trees', treeId)), '根在树不动');
  assert.equal(cascade.missState.size, 0, '计数清零');
});

test('_global 全局产物目录不被当孤儿树级联删（digest 被吃根因回归）', async () => {
  const ws = mkWorkspace();
  const sessRoot = mkSessionsRoot();
  const gdir = path.join(ws, '.dsh-trees', '_global');
  fs.mkdirSync(gdir, { recursive: true });
  fs.writeFileSync(path.join(gdir, 'index.json'), JSON.stringify({ entries: [] }));
  fs.writeFileSync(path.join(gdir, 'digest-week-2026-09-19.md'), '# digest');
  ageDirMtime(gdir, 20);
  const cascade = createCascadeSweep({ store, ctx: null, logger: null, sessionsRoot: sessRoot });
  await cascade.sweep({ workspaces: [{ workspace: ws }] });
  const removed = await cascade.sweep({ workspaces: [{ workspace: ws }] });
  assert.equal(removed, 0);
  assert.ok(fs.existsSync(path.join(gdir, 'digest-week-2026-09-19.md')), '_global 目录及其产物应存活');
});

test('sessionFileExists：缺失/存在/根目录不可读容错（DSH_HOME 感知 + root 注入）', () => {
  const sessRoot = mkSessionsRoot();
  assert.equal(sessionFileExists('nope', sessRoot), false);
  const dir = path.join(sessRoot, 'slug-y', 'sid-1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), 'x');
  assert.equal(sessionFileExists('sid-1', sessRoot), true);
  assert.equal(sessionFileExists('sid-1', path.join(sessRoot, 'nonexistent')), false);
  // 缺省 root（DSH_HOME 感知）：不存在的 sid → false
  assert.equal(sessionFileExists('sid-definitely-ghost-xyz'), false);
});
// cascade missState 重载语义固化——
// missState 是 createCascadeSweep 实例内状态（不持久化）：新实例（插件重载/新扫）计数从零，
// 曾处于确认中途的树需重新走完整确认周期（纪律：确认计数不跨实例泄漏）。
test('cascade missState 重载语义：新实例计数从零（确认中途状态不跨实例）', async () => {
  const ws = mkWorkspace();
  const sessRoot = mkSessionsRoot();
  const treeId = 'session-root-missing-reload';
  store.initTree(ws, treeId, { title: 't' });
  ageDirMtime(path.join(ws, '.dsh-trees', treeId), 20);
  // 实例 A：第一次 sweep 记确认计数（count=1，未达删除阈值）
  const a = createCascadeSweep({ store, ctx: null, logger: null, sessionsRoot: sessRoot });
  await a.sweep({ workspaces: [{ workspace: ws }] });
  assert.equal(a.missState.size, 1, '实例 A 计数已记（count=1）');
  // 实例 B（模拟插件重载/新扫）：missState 从零——同一棵树重新确认，不因 A 的中途计数而加速删除
  const b = createCascadeSweep({ store, ctx: null, logger: null, sessionsRoot: sessRoot });
  assert.equal(b.missState.size, 0, '新实例 missState 从零');
  const removedB1 = await b.sweep({ workspaces: [{ workspace: ws }] });
  assert.equal(removedB1, 0, 'B 第一次 sweep 仅记计数不删（A 的计数不继承）');
  assert.equal(b.missState.size, 1, 'B 自己的计数从零起');
  const st = b.missState.values().next().value;
  assert.equal(st.count, 1, 'B 计数=1（非 2——不叠加 A）');
  assert.ok(fs.existsSync(path.join(ws, '.dsh-trees', treeId)), '树目录保留');
});
