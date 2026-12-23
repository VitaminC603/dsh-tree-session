// 拓扑修正单测：四 kind 拓扑字段 + 删除闭包跨关系 + loadTree 幂等迁移。
// + 孤儿治愈：悬空源治愈挂祖先或独立根 / 幂等 / 正常树零变更。
// loadTree 读纯化——治愈只改内存视图不落盘；持久化走显式
// repairTree（本文件迁移「写回落盘」断言为 repairTree 路径 + 新增读纯化零写盘测试）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-topo-')); }

test('addNode 四 kind 拓扑：child 挂父 depth+1；发散/分支/总结 parentId=null depth=源', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-topo', { sessionId: 't-topo' });
    const root = store.loadTree(ws, 't-topo').root;
    const d0 = store.loadTree(ws, 't-topo').nodes[root].depth;
    const child = store.addNode(ws, 't-topo', { parentId: root, title: 'C' });
    assert.equal(child.parentId, root);
    assert.equal(child.depth, d0 + 1);
    const par = store.addNode(ws, 't-topo', { parentId: null, depth: d0, parallelSourceId: root, title: 'D' });
    assert.equal(par.parentId, null);
    assert.equal(par.depth, d0);
    const br = store.addNode(ws, 't-topo', { parentId: null, depth: d0, branchingSourceId: root, branchingSourceMessageId: 'START', title: 'B' });
    assert.equal(br.parentId, null);
    assert.equal(br.branchingSourceMessageId, 'START');
    const sum = store.addNode(ws, 't-topo', { parentId: null, depth: d0, summarySourceId: root, title: 'S' });
    assert.equal(sum.parentId, null);
    // 关系节点不进 parentId 层级（读回仍 null）
    const t2 = store.loadTree(ws, 't-topo');
    assert.equal(t2.nodes[par.id].parentId, null);
    assert.equal(t2.nodes[br.id].parentId, null);
    assert.equal(t2.nodes[sum.id].parentId, null);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('deleteNode 后代闭包跨关系字段：删子卡带删其发散+发散子卡', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-del', { sessionId: 't-del' });
    const root = store.loadTree(ws, 't-del').root;
    const child = store.addNode(ws, 't-del', { parentId: root, title: 'C' });
    const d0 = store.loadTree(ws, 't-del').nodes[child.id].depth;
    const par = store.addNode(ws, 't-del', { parentId: null, depth: d0, parallelSourceId: child.id, title: 'D' });
    const kid = store.addNode(ws, 't-del', { parentId: par.id, title: 'DK' });
    const res = store.deleteNode(ws, 't-del', child.id);
    assert.ok(res.removed.includes(par.id), '发散应随源删除');
    assert.ok(res.removed.includes(kid.id), '发散之子卡应级联');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('loadTree normalizeTopology 幂等迁移旧子卡拓扑关系节点', () => {
  const ws = tmp();
  try {
    const ts = new Date().toISOString();
    const dir = path.join(store.treesRoot(ws), 't-mig');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'tree.json'), JSON.stringify({
      treeId: 't-mig', sessionId: 't-mig', title: 'T', createdAt: ts, updatedAt: ts,
      root: 'r1', activeNodeId: 'r1',
      nodes: {
        r1: { id: 'r1', parentId: null, depth: 0, kind: 'root', title: 'root', createdAt: ts, updatedAt: ts, sessionId: 't-mig' },
        // 旧树坏拓扑：发散节点 parentId=源（子卡拓扑）+ depth+1
        old1: { id: 'old1', parentId: 'r1', depth: 1, parallelSourceId: 'r1', title: 'old div', createdAt: ts, updatedAt: ts, sessionId: null },
      },
      order: ['r1', 'old1'],
    }));
    const t = store.loadTree(ws, 't-mig');
    assert.equal(t.nodes.old1.parentId, null, '迁移后 parentId=null');
    assert.equal(t.nodes.old1.depth, 0, '迁移后 depth=源.depth');
    // 幂等：再读一次不变
    const t2 = store.loadTree(ws, 't-mig');
    assert.equal(t2.nodes.old1.parentId, null);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// ---- 孤儿治愈----

function writeRawTree(ws, treeId, tree) {
  const dir = path.join(store.treesRoot(ws), treeId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'tree.json'), JSON.stringify(tree, null, 2));
  return path.join(dir, 'tree.json');
}

test('悬空源全无祖先 → 独立根：parentId=null/depth=0/清关系字段+healed；子卡仍嵌套；repairTree 显式持久；幂等', () => {
  const ws = tmp();
  try {
    const ts = new Date().toISOString();
    const p = writeRawTree(ws, 't-orphan-root', {
      treeId: 't-orphan-root', sessionId: 't-orphan-root', title: 'T', createdAt: ts, updatedAt: ts,
      root: 'r1', activeNodeId: 'r1',
      nodes: {
        r1: { id: 'r1', parentId: null, depth: 0, kind: 'root', title: 'root', createdAt: ts, updatedAt: ts, sessionId: null },
        // 悬空发散卡：parallelSourceId 指向树内不存在节点（跨机迁移残留）
        x1: { id: 'x1', parentId: null, depth: 2, parallelSourceId: 'gone', parallelSourceMessageId: 'm9', title: 'div', createdAt: ts, updatedAt: ts, sessionId: null },
        // 发散卡的子卡：治愈后 x1 升独立根，子卡仍挂其下
        k1: { id: 'k1', parentId: 'x1', depth: 3, kind: 'branch', title: 'kid', createdAt: ts, updatedAt: ts, sessionId: null },
      },
      order: ['r1', 'x1', 'k1'],
    });
    const t = store.loadTree(ws, 't-orphan-root');
    const x = t.nodes.x1;
    assert.equal(x.parentId, null, '独立根：parentId=null');
    assert.equal(x.depth, 0, '独立根：depth=0');
    assert.ok(!('parallelSourceId' in x), '关系字段清除');
    assert.ok(!('parallelSourceMessageId' in x), '配对 message id 清除');
    assert.equal(x.healed, true, 'healed 标记防重复治愈');
    assert.equal(t.nodes.k1.parentId, 'x1', '子卡仍挂治愈节点下');
    assert.ok(!t.nodes.k1.healed, '未悬空节点不打 healed');
    // 迁移：loadTree 读纯化——治愈只在内存视图，盘上保持原悬空态
    const disk0 = JSON.parse(fs.readFileSync(p, 'utf8'));
    assert.equal(disk0.nodes.x1.parallelSourceId, 'gone', 'loadTree 不写回：盘上保留原悬空源');
    assert.ok(!disk0.nodes.x1.healed, 'loadTree 不写回：盘上无 healed');
    // 幂等：二次 load 结构不变（内存治愈幂等）、零写盘
    const bytes1 = fs.readFileSync(p);
    const t2 = store.loadTree(ws, 't-orphan-root');
    assert.deepEqual(t2.nodes, t.nodes, '二次 load 结构不变');
    assert.deepEqual(fs.readFileSync(p), bytes1, '二次 load 零写盘（读纯化）');
    // repairTree 显式持久化：盘上与治愈态一致
    assert.equal(store.repairTree(ws, 't-orphan-root'), true, 'repairTree 写盘');
    const disk = JSON.parse(fs.readFileSync(p, 'utf8'));
    assert.equal(disk.nodes.x1.parentId, null);
    assert.equal(disk.nodes.x1.depth, 0);
    assert.equal(disk.nodes.x1.healed, true);
    assert.ok(!('parallelSourceId' in disk.nodes.x1));
    // 持久化后幂等：repairTree no-op；治愈树 loadTree 结构不变
    assert.equal(store.repairTree(ws, 't-orphan-root'), false, '持久化后 repairTree no-op');
    const t3 = store.loadTree(ws, 't-orphan-root');
    assert.deepEqual(t3.nodes, t.nodes, '治愈树 loadTree 结构不变');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('悬空源链上溯有存在祖先 → 挂祖先：parentId=祖先/depth=祖先+1/清关系字段+healed；幂等', () => {
  const ws = tmp();
  try {
    const ts = new Date().toISOString();
    writeRawTree(ws, 't-orphan-att', {
      treeId: 't-orphan-att', sessionId: 't-orphan-att', title: 'T', createdAt: ts, updatedAt: ts,
      root: 'r1', activeNodeId: 'r1',
      nodes: {
        r1: { id: 'r1', parentId: null, depth: 0, kind: 'root', title: 'root', createdAt: ts, updatedAt: ts, sessionId: null },
        p1: { id: 'p1', parentId: 'r1', depth: 1, kind: 'branch', title: 'P', createdAt: ts, updatedAt: ts, sessionId: null },
        // 链序 parentId→parallel→branching：parallel 悬空跳过 → branching 源 p1 存在 → 挂 p1（depth=1+1=2）
        n1: { id: 'n1', parentId: null, depth: 3, parallelSourceId: 'gone', branchingSourceId: 'p1', title: 'mixed', createdAt: ts, updatedAt: ts, sessionId: null },
        // 链上溯先命中 parentId=p1 → 挂 p1（depth=2）
        n2: { id: 'n2', parentId: 'p1', depth: 5, parallelSourceId: 'gone', title: 'mixed2', createdAt: ts, updatedAt: ts, sessionId: null },
      },
      order: ['r1', 'p1', 'n1', 'n2'],
    });
    const t = store.loadTree(ws, 't-orphan-att');
    assert.equal(t.nodes.n1.parentId, 'p1', 'n1 挂 branching 源 p1');
    assert.equal(t.nodes.n1.depth, 2, 'n1 depth=祖先+1');
    assert.ok(!('parallelSourceId' in t.nodes.n1), '悬空字段清除');
    assert.ok(!('branchingSourceId' in t.nodes.n1), '治愈统一清关系字段（防迁移 pass 再改 parentId）');
    assert.equal(t.nodes.n1.healed, true);
    assert.equal(t.nodes.n2.parentId, 'p1', 'n2 链上溯先命中 parentId');
    assert.equal(t.nodes.n2.depth, 2);
    assert.ok(!('parallelSourceId' in t.nodes.n2));
    assert.equal(t.nodes.n2.healed, true);
    // 幂等
    const t2 = store.loadTree(ws, 't-orphan-att');
    assert.deepEqual(t2.nodes, t.nodes, '二次 load 结构不变');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('读纯化：脏树重复 loadTree 零写盘 + node.updatedAt 不 churn；显式 repairTree 才持久', () => {
  const ws = tmp();
  try {
    const ts = new Date().toISOString();
    const p = writeRawTree(ws, 't-a01', {
      treeId: 't-a01', sessionId: 't-a01', title: 'T', createdAt: ts, updatedAt: ts,
      root: 'r1', activeNodeId: 'r1',
      nodes: {
        r1: { id: 'r1', parentId: null, depth: 0, kind: 'root', title: 'root', createdAt: ts, updatedAt: ts, sessionId: null },
        // 悬空发散卡（治愈对象）——updatedAt 记录原值（治愈不得更新它）
        x1: { id: 'x1', parentId: null, depth: 2, parallelSourceId: 'gone', title: 'div', createdAt: ts, updatedAt: ts, sessionId: null },
      },
      order: ['r1', 'x1'],
    });
    // 重复 loadTree：内存治愈幂等；盘零写；node.updatedAt 不 churn（核心断言）
    const bytes0 = fs.readFileSync(p);
    for (let i = 0; i < 5; i++) {
      const t = store.loadTree(ws, 't-a01');
      assert.equal(t.nodes.x1.healed, true, '内存治愈可见');
      assert.equal(t.nodes.x1.updatedAt, ts, '治愈不更 node.updatedAt（防 churn）');
      assert.ok(!('parallelSourceId' in t.nodes.x1), '关系字段清除（内存）');
      assert.equal(t.nodes.x1.parentId, null, '独立根（内存）');
    }
    assert.deepEqual(fs.readFileSync(p), bytes0, '重复 loadTree 零写盘（读纯化）');
    // 显式 repairTree：治愈落盘；node.updatedAt 仍不变；树级 rev 由 saveTree 更新
    assert.equal(store.repairTree(ws, 't-a01'), true, 'repairTree 写盘');
    const disk = JSON.parse(fs.readFileSync(p, 'utf8'));
    assert.equal(disk.nodes.x1.healed, true, 'healed 落盘');
    assert.equal(disk.nodes.x1.updatedAt, ts, '治愈不更 node.updatedAt（落盘后亦然）');
    assert.ok(!('parallelSourceId' in disk.nodes.x1), '关系字段清除落盘');
    assert.ok(Number.isFinite(disk.rev) && disk.rev >= 1, 'saveTree 更新树级 rev');
    // 幂等：治愈后 repairTree no-op 零写盘
    const bytes1 = fs.readFileSync(p);
    assert.equal(store.repairTree(ws, 't-a01'), false, '治愈后 repairTree no-op');
    assert.deepEqual(fs.readFileSync(p), bytes1, 'repairTree no-op 零写盘');
    // 损坏/不存在树：repairTree false（readTreeFile 隔离语义不变）
    assert.equal(store.repairTree(ws, 't-a01-ghost'), false, '不存在树 repairTree false');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('正常树零变更：无 healed、关系字段原样、loadTree 不重写盘', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-healthy', { sessionId: 't-healthy' });
    const t0 = store.loadTree(ws, 't-healthy');
    const root = t0.root;
    const child = store.addNode(ws, 't-healthy', { parentId: root, title: 'C' });
    const d = child.depth; // 子卡 depth=root.depth+1=1
    const par = store.addNode(ws, 't-healthy', { parentId: null, depth: d, parallelSourceId: child.id, title: 'D' });
    const br = store.addNode(ws, 't-healthy', { parentId: null, depth: d, branchingSourceId: child.id, branchingSourceMessageId: 'START', title: 'B' });
    const sum = store.addNode(ws, 't-healthy', { parentId: null, depth: 0, summarySourceId: root, title: 'S' }); // 源 root depth=0 → 同 depth
    const p = path.join(store.treesRoot(ws), 't-healthy', 'tree.json');
    const bytes0 = fs.readFileSync(p);
    const t = store.loadTree(ws, 't-healthy');
    for (const n of Object.values(t.nodes)) {
      assert.ok(!n.healed, `健康节点 ${n.id} 不应打 healed`);
    }
    assert.equal(t.nodes[par.id].parallelSourceId, child.id, '健康关系字段原样');
    assert.equal(t.nodes[br.id].branchingSourceId, child.id);
    assert.equal(t.nodes[sum.id].summarySourceId, root);
    assert.equal(t.nodes[par.id].parentId, null);
    assert.deepEqual(fs.readFileSync(p), bytes0, '正常树 loadTree 不重写盘（零变更）');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
