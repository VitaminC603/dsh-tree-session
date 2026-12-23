// 游离空树回归测试。
// mutateTree 缺省 create=true 时，对不存在/已删的 treeId 调节点级函数
// getOrCreateTree 先建树 → fn 抛「节点不存在」→ 空树已落盘（游离树；根会话在盘则级联扫永不收走）。
// 故：mutateTree 缺省 create:false；只有 addNode 显式 create:true（getOrCreateTree 路保留
// 给 addNode/initTree）；节点级函数（updateNode/setActiveNode/deleteNode/renameNode/
// setNodeSummary/recordUnderstandingCheck/setNodeTitleAuto/setTreeTitle）一律要求树已存在，
// 不存在抛 tree_not_found 类错误且不落盘；api 的 update-node/set-active/open-node 补
// loadTree 前置检查（与 delete-node/delete-tree 同口径）。
// 实证结论：修复前后对照均无新游离目录。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import { registerTreeApi } from '../lib/api.js';
import { useTempDshHome } from './_tmp-home.mjs';
// diag 隔离——DSH_HOME → tmp 目录，测试 diag 行不写生产 ~/.dsh/tree-diag.log（原理见 helper 头注）
useTempDshHome();

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-stray-'));
}

function listTreesRoot(ws) {
  const root = path.join(ws, '.dsh-trees');
  return fs.existsSync(root) ? fs.readdirSync(root).sort() : [];
}

// 节点级函数清单：全部要求树已存在（语义）。每项 = [名称, 调用]。
function nodeLevelCalls(ws, treeId) {
  const nid = 'aaaaaaaa';
  return [
    ['updateNode', () => store.updateNode(ws, treeId, nid, { title: 'x' })],
    ['setActiveNode', () => store.setActiveNode(ws, treeId, nid)],
    ['deleteNode', () => store.deleteNode(ws, treeId, nid)],
    ['renameNode', () => store.renameNode(ws, treeId, nid, 'x')],
    ['setNodeSummary', () => store.setNodeSummary(ws, treeId, nid, 's')],
    ['recordUnderstandingCheck', () => store.recordUnderstandingCheck(ws, treeId, nid, { verdict: 'accepted', reason: 'r' })],
    ['setNodeTitleAuto', () => store.setNodeTitleAuto(ws, treeId, nid)],
    ['setTreeTitle', () => store.setTreeTitle(ws, treeId, 'x')],
  ];
}

test('store 层：不存在 treeId 调全部节点级函数抛错且 .dsh-trees/ 下无新目录', () => {
  const ws = tmp();
  try {
    for (const [name, call] of nodeLevelCalls(ws, 'session-stray-probe')) {
      assert.throws(call, /树不存在/, `${name}: 树不存在必须抛错`);
      assert.deepEqual(listTreesRoot(ws), [], `${name}: 抛错后不得产生任何目录`);
    }
    // mutateTree 缺省 create:false——树不存在抛 tree_not_found 类错误（err.code）
    assert.throws(
      () => store.mutateTree(ws, 'session-stray-mt', () => 1),
      (e) => e.code === 'tree_not_found' && /树不存在/.test(e.message),
      'mutateTree 缺省不建树',
    );
    assert.deepEqual(listTreesRoot(ws), [], 'mutateTree 缺省抛错后无目录');
    // 显式 create:true 仍走 getOrCreateTree 路（addNode/initTree 语义保留）：fn 正常完成 → 树落盘
    const r = store.mutateTree(ws, 'session-stray-mt2', (tree) => { tree.title = 'create-true'; return 'ok'; }, { create: true });
    assert.equal(r, 'ok', 'create:true fn 返回值透传');
    assert.ok(fs.existsSync(path.join(ws, '.dsh-trees', 'session-stray-mt2', 'tree.json')), 'create:true 建树保留');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('addNode 建树语义保留：不存在 treeId addNode 正常建树（唯一 create:true 入口）', () => {
  const ws = tmp();
  try {
    const node = store.addNode(ws, 'session-fresh-tree', { title: '首节点' });
    assert.ok(node && node.id, 'addNode 返回节点');
    const t = store.loadTree(ws, 'session-fresh-tree');
    // rev=2：initTree 落盘 rev=1 + mutateTree saveTree +1（与修复前行为一致——addNode 对
    // 新树本来就是「建+写」两步；本测试锁定的是「建树语义保留」而非 rev 数值语义）
    assert.equal(t.rev, 2, '新树 addNode 后 rev=2（initTree 1 + save +1）');
    assert.equal(store.getNode(ws, 'session-fresh-tree', node.id).title, '首节点');
    // 建树后节点级函数恢复正常工作（树已存在）
    store.setNodeSummary(ws, 'session-fresh-tree', node.id, '摘要');
    assert.equal(store.getNode(ws, 'session-fresh-tree', node.id).summary, '摘要');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('已删树回归场景：delete-tree 后旧 treeId 的面板操作全部 tree_not_found 且无游离树', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'session-deleted-tree', {});
    const a = store.addNode(ws, 'session-deleted-tree', { title: 'A' });
    store.removeTree(ws, 'session-deleted-tree'); // 模拟 delete-tree（端点同效）
    assert.deepEqual(listTreesRoot(ws), [], '删树后 .dsh-trees 清空');
    // 旧面板残留 sel 指向已删 treeId：点卡/设活跃/重命名/收藏 → 全部抛错、零落盘
    for (const [name, call] of nodeLevelCalls(ws, 'session-deleted-tree')) {
      assert.throws(call, /树不存在/, `${name}: 已删树必须抛错`);
      assert.deepEqual(listTreesRoot(ws), [], `${name}: 已删树操作后不得有游离树`);
    }
    assert.equal(store.getNode(ws, 'session-deleted-tree', a.id), null, '读路径同样不重建');
    assert.deepEqual(listTreesRoot(ws), [], '读路径零落盘');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// ---- API 层（fake connection，与 api.test.mjs 同范式）----

function setupApi() {
  const routes = new Map();
  const ctx = {
    connection: {
      fetch: {
        register: (route) => {
          routes.set(route.path, route);
          return () => routes.delete(route.path);
        },
      },
    },
    get: (key) => (key === 'agents' ? { create: async (opts) => ({ agent: { id: opts.sessionId } }) } : undefined),
  };
  const logger = { info: () => {}, warn: () => {} };
  const dispose = registerTreeApi(ctx, { store, config: {}, logger });
  return { routes, dispose };
}

async function callRoute(routes, method, payload) {
  const route = routes.get('/api/tree-session/' + method);
  assert.ok(route, '路由已注册: ' + method);
  const body = JSON.stringify({
    type: 'client-request',
    rpcId: 'stray-test',
    method: 'tree-session/' + method,
    payload: payload ?? null,
  });
  const request = new Request('http://localhost/api/tree-session/' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
  return route.fetch(request);
}

test('API 层：update-node/set-active/open-node 对不存在 treeId 报 tree_not_found 且无游离树', async () => {
  const ws = tmp();
  try {
    const { routes, dispose } = setupApi();
    try {
      const cases = [
        ['update-node', { workspace: ws, treeId: 'session-api-stray', nodeId: 'aaaaaaaa', patch: { title: 'x' } }],
        ['set-active', { workspace: ws, treeId: 'session-api-stray', nodeId: 'aaaaaaaa' }],
        ['open-node', { workspace: ws, treeId: 'session-api-stray', nodeId: 'aaaaaaaa' }],
      ];
      for (const [method, payload] of cases) {
        const res = await callRoute(routes, method, payload);
        assert.equal(res.status, 200);
        const json = await res.json();
        assert.equal(json.result.ok, true, '外层信封恒 ok:true');
        assert.equal(json.result.value.ok, false, `${method}: 内层 reply 必须失败`);
        assert.equal(json.result.value.code, 'tree_not_found', `${method}: 错误码 tree_not_found`);
        assert.deepEqual(listTreesRoot(ws), [], `${method}: 失败后 .dsh-trees/ 下无新目录`);
      }
      // 对照组：delete-node/delete-tree 既有前置检查同口径（回归锁定）
      for (const method of ['delete-node', 'delete-tree']) {
        const payload = method === 'delete-node'
          ? { workspace: ws, treeId: 'session-api-stray', nodeId: 'aaaaaaaa' }
          : { workspace: ws, treeId: 'session-api-stray' };
        const json = await (await callRoute(routes, method, payload)).json();
        assert.equal(json.result.value.code, 'tree_not_found', `${method}: 同口径 tree_not_found`);
      }
      assert.deepEqual(listTreesRoot(ws), [], '全部失败路径零落盘');
    } finally { dispose(); }
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('API 层正常路径回归：树存在时 update-node/set-active/open-node 行为不变', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'session-api-ok', {});
    const a = store.addNode(ws, 'session-api-ok', { title: 'A' });
    const { routes, dispose } = setupApi();
    try {
      let json = await (await callRoute(routes, 'update-node', {
        workspace: ws, treeId: 'session-api-ok', nodeId: a.id, patch: { isFavorite: true },
      })).json();
      assert.equal(json.result.value.ok, true);
      assert.equal(json.result.value.value.node.isFavorite, true);
      json = await (await callRoute(routes, 'set-active', {
        workspace: ws, treeId: 'session-api-ok', nodeId: a.id,
      })).json();
      assert.equal(json.result.value.ok, true);
      assert.equal(json.result.value.value.activeNodeId, a.id);
      json = await (await callRoute(routes, 'open-node', {
        workspace: ws, treeId: 'session-api-ok', nodeId: a.id,
      })).json();
      assert.equal(json.result.value.ok, true, 'open-node 正常物化卡片会话');
      assert.match(json.result.value.value.sessionId, /^session-/);
    } finally { dispose(); }
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});