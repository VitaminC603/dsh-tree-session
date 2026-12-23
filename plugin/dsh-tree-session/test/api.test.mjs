// Host 数据 API 单测：/api/tree-session/* 精确路由（mock connection.fetch.register）
// 信封/响应形状与 client rpc.ts parseConnectionResponse 兼容：外层恒 ok:true，value 为内层 reply。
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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-api-'));
}

function setup({ workspaces = [], agents, registryViaGet = false, detachCalls = null, llm = null } = {}) {
  const mkRegistry = () => ({
    list: () => workspaces,
    resolveByPath: async (p) => {
      const w = (workspaces || []).find((x) => x && x.path === p);
      if (!w) return undefined;
      // detachCalls 非空 → 实体带 detachSession 探针（delete-node/delete-tree 注销验证用）。
      return detachCalls ? { ...w, detachSession: async (sid) => { detachCalls.push(sid); } } : w;
    },
  });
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
    get: (key) => {
      if (key === 'agents') return agents;
      if (key === 'workspaceRegistry' && registryViaGet && workspaces.length) return mkRegistry();
      return undefined;
    },
  };
  if (workspaces.length && !registryViaGet) ctx.workspaceRegistry = mkRegistry();
  if (llm) ctx.llm = llm; // run-digest 蒸馏编排测试用（resolveLlm 走 ctx.llm）
  const logger = { info: () => {}, warn: () => {} };
  const dispose = registerTreeApi(ctx, { store, config: {}, logger });
  return { routes, dispose };
}

async function callRoute(routes, method, payload, opts = {}) {
  const route = routes.get('/api/tree-session/' + method);
  assert.ok(route, '路由已注册: ' + method);
  const body = JSON.stringify({
    type: 'client-request',
    rpcId: opts.rpcId || 'test-rpc',
    method: 'tree-session/' + method,
    payload: payload === undefined ? null : payload,
  });
  const request = new Request('http://localhost/api/tree-session/' + method, {
    method: 'POST',
    headers: { 'content-type': opts.contentType || 'application/json' },
    body,
  });
  return route.fetch(request);
}

test('路由注册：全端点清单 + dispose 清空', () => {
  const { routes, dispose } = setup({});
  // set-positions/materialize/bind-session/prune-stale/orphans/
  // cleanup-orphans/ws-ids/tree-state 未提供（client 零调用方）。
  const expected = [
    'list-trees', 'get-tree', 'update-node',
    'set-active', 'delete-node',
    'get-session-messages',
    'create-node', 'open-node', 'node-of-session',
    'delete-tree', 'tree-of-session',
    'link-card', 'unlink-card', // 手动 links（无向关系）
    'release-card-session', // 空白复用保护·离开时注销
    'sweep-blank-card-sessions', // 空白复用保护·面板挂载清扫
    'run-digest', 'latest-digest', // 用户触发蒸馏（meow-memory dream 式）
    'gen-card-title', // 卡片标题 AI 生成
    'diag', // 诊断落盘通道
    'side-ask/start', 'side-ask/promote', 'side-ask/dispose', // 旁问
    'sideask-effort-slots', // 旁问强度档位 live 面（当前模型支持档位）
    'sideask-live', // 旁问 live 缓冲（token 级流式，host agent/assistant-stream 中继）
    'tree-thinking', // 行级思考映射（树任一成员思考中 → treeId 列表）
  ];
  for (const name of expected) {
    assert.ok(routes.has('/api/tree-session/' + name), '应注册 ' + name);
  }
  assert.equal(routes.size, expected.length);
  // 确认未提供的端点不注册
  for (const dead of ['set-positions', 'materialize', 'bind-session', 'prune-stale', 'orphans', 'cleanup-orphans', 'ws-ids', 'tree-state']) {
    assert.ok(!routes.has('/api/tree-session/' + dead), '端点不应暴露 ' + dead);
  }
  assert.ok(!routes.has('/api/tree-session/vendor-chunks'), 'vendor-chunks 探针端点已移除');
  dispose();
  assert.equal(routes.size, 0, 'dispose 应清除全部路由');
});

test('list-trees：跨工作区扫描 + 工作区标题 + 节点数', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'api-t1', { title: 'API树1' });
    store.addNode(ws, 'api-t1', { title: 'N1' });
    const { routes, dispose } = setup({ workspaces: [{ id: 'w1', path: ws, title: '测试工作区' }] });
    const res = await callRoute(routes, 'list-trees', {});
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.type, 'server-response');
    assert.equal(json.rpcId, 'test-rpc');
    assert.equal(json.result.ok, true);
    assert.equal(json.result.value.ok, true);
    const trees = json.result.value.value.trees;
    assert.equal(trees.length, 1);
    assert.equal(trees[0].treeId, 'api-t1');
    assert.equal(trees[0].title, 'API树1');
    assert.equal(trees[0].workspace, ws);
    assert.equal(trees[0].workspaceTitle, '测试工作区');
    assert.equal(trees[0].nodeCount, 2);
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('list-trees：workspaceRegistry 只能经 ctx.get 解析（未注入服务的兜底路径）', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'api-t5', { title: 'T5' });
    const { routes, dispose } = setup({ workspaces: [{ id: 'w5', path: ws, title: 'W5' }], registryViaGet: true });
    const res = await callRoute(routes, 'list-trees', {});
    const json = await res.json();
    assert.equal(json.result.value.ok, true);
    const trees = json.result.value.value.trees;
    assert.equal(trees.length, 1);
    assert.equal(trees[0].treeId, 'api-t5');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('get-tree / update-node / set-active / set-positions 正常路径', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'api-t2', { sessionId: 'api-t2', title: 'T2' });
    const a = store.addNode(ws, 'api-t2', { title: 'A' });
    const { routes, dispose } = setup({});
    // get-tree
    let res = await callRoute(routes, 'get-tree', { workspace: ws, treeId: 'api-t2' });
    let json = await res.json();
    assert.equal(json.result.value.ok, true);
    const v = json.result.value.value;
    assert.equal(v.structure.treeId, 'api-t2');
    assert.equal(v.structure.sessionId, 'api-t2');
    assert.equal(v.structure.nodes.length, 2);
    assert.ok('isFavorite' in v.structure.nodes[0], '节点带关系字段');
    assert.ok(Array.isArray(v.artifacts));
    assert.equal(typeof v.globalCount, 'number');
    // update-node
    res = await callRoute(routes, 'update-node', {
      workspace: ws, treeId: 'api-t2', nodeId: a.id, patch: { isFavorite: true, brightness: 0.6 },
    });
    json = await res.json();
    assert.equal(json.result.value.value.node.isFavorite, true);
    assert.equal(json.result.value.value.node.brightness, 0.6);
    // set-active
    res = await callRoute(routes, 'set-active', { workspace: ws, treeId: 'api-t2', nodeId: a.id });
    json = await res.json();
    assert.equal(json.result.value.value.activeNodeId, a.id);
    // set-positions 未提供——位置写入走 update-node 的 position 补丁。
    res = await callRoute(routes, 'update-node', {
      workspace: ws, treeId: 'api-t2', nodeId: a.id, patch: { position: { x: 5, y: 6 } },
    });
    json = await res.json();
    assert.deepEqual(json.result.value.value.node.position, { x: 5, y: 6 });
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('错误路径：缺参 invalid_input / 树不存在 tree_not_found / 415 / 400', async () => {
  const ws = tmp();
  try {
    const { routes, dispose } = setup({});
    // 缺 treeId → 内层 reply ok:false + invalid_input（外层仍 200 + ok:true）
    let res = await callRoute(routes, 'get-tree', { workspace: ws });
    let json = await res.json();
    assert.equal(res.status, 200);
    assert.equal(json.result.ok, true);
    assert.equal(json.result.value.ok, false);
    assert.equal(json.result.value.code, 'invalid_input');
    // 树不存在
    res = await callRoute(routes, 'get-tree', { workspace: ws, treeId: 'ghost' });
    json = await res.json();
    assert.equal(json.result.value.ok, false);
    assert.equal(json.result.value.code, 'tree_not_found');
    // 非 JSON content-type → 415
    res = await callRoute(routes, 'list-trees', {}, { contentType: 'text/plain' });
    assert.equal(res.status, 415);
    // 信封 method 不匹配 → 400
    const route = routes.get('/api/tree-session/list-trees');
    const bad = new Request('http://localhost/api/tree-session/list-trees', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'r', method: 'tree-session/WRONG', payload: {} }),
    });
    res = await route.fetch(bad);
    assert.equal(res.status, 400);
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('open-node 物化 + node-of-session 反查 + delete-node 级联', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'api-t3', { sessionId: 'api-t3' });
    const a = store.addNode(ws, 'api-t3', { title: 'A' });
    const { routes, dispose } = setup({
      agents: { create: async (opts) => ({ agent: { id: opts.sessionId } }) },
      workspaces: [{ id: 'w1', path: ws, title: 'W' }],
    });
    // open-node：未绑定 → host 物化卡片会话（materializeAndAttach 路径，统一）
    let res = await callRoute(routes, 'open-node', { workspace: ws, treeId: 'api-t3', nodeId: a.id });
    let json = await res.json();
    assert.equal(json.result.value.ok, true);
    const cardSession = json.result.value.value.sessionId;
    assert.match(cardSession, /^session-/);
    // node-of-session：卡片会话 → 反查父树（tree-state 的 isCard 解析职责由活端点承担）
    res = await callRoute(routes, 'node-of-session', { workspace: ws, sessionId: cardSession });
    json = await res.json();
    const nv = json.result.value.value;
    assert.equal(nv.treeId, 'api-t3');
    assert.equal(nv.isRoot, false, '卡片会话非根');
    // delete-node：级联 + 索引清理
    res = await callRoute(routes, 'delete-node', { workspace: ws, treeId: 'api-t3', nodeId: a.id });
    json = await res.json();
    assert.equal(json.result.value.ok, true);
    assert.deepEqual(json.result.value.value.removed, [a.id]);
    assert.equal(store.resolveTreeForSession(ws, cardSession), null, '删除后索引清理');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('create-node：child depth+1 / parallel 同 depth / branching 绑 client fork / summary 至多一个且不可派生', async () => {
  const ws = tmp();
  let n = 0;
  const agents = { create: async ({ sessionId }) => ({ agent: { id: 'sess-created-' + (++n) } }) };
  store.initTree(ws, 'api-c1', { title: 'T' });
  const root = store.loadTree(ws, 'api-c1').root;
  const { routes, dispose } = setup({ agents });
  try {
    const child = await callRoute(routes, 'create-node', { workspace: ws, treeId: 'api-c1', nodeId: root, kind: 'child' });
    let v = (await child.json()).result.value.value;
    assert.equal(child.status, 200);
    assert.equal(v.node.depth, 1, 'child depth=parent+1');
    assert.equal(v.node.parentId, root);
    assert.equal(v.sessionId, null, '懒绑定：create-node 不再物化（空白复用保护）');
    assert.equal(v.needsSession, true);
    assert.equal(v.node.sessionId, null, 'node 未绑定会话');
    assert.equal(n, 0, '未调 agents.create');
    const childId = v.node.id;
    const par = await callRoute(routes, 'create-node', { workspace: ws, treeId: 'api-c1', nodeId: root, kind: 'parallel' });
    v = (await par.json()).result.value.value;
    assert.equal(v.node.depth, 0, 'parallel 同源同 depth');
    assert.equal(v.node.parallelSourceId, root);
    const br = await callRoute(routes, 'create-node', { workspace: ws, treeId: 'api-c1', nodeId: root, kind: 'branching', sessionId: 'sess-forked' });
    v = (await br.json()).result.value.value;
    assert.equal(v.node.branchingSourceId, root);
    assert.equal(v.node.branchingSourceMessageId, null, '默认分支点：源卡未物化 → null（未解析默认，物化时解析）');
    assert.equal(v.node.depth, 0);
    assert.equal(v.sessionId, 'sess-forked', 'client fork 会话直接绑定');
    assert.equal(v.needsSession, false);
    const brEx = await callRoute(routes, 'create-node', { workspace: ws, treeId: 'api-c1', nodeId: root, kind: 'branching', sourceMessageId: 'START' });
    const vBrEx = (await brEx.json()).result.value.value;
    assert.equal(vBrEx.node.branchingSourceMessageId, 'START', '显式 START 透传（首条前分叉不继承）');
    const s1 = await callRoute(routes, 'create-node', { workspace: ws, treeId: 'api-c1', nodeId: root, kind: 'summary' });
    v = (await s1.json()).result.value.value;
    const s1id = v.node.id;
    const s2 = await callRoute(routes, 'create-node', { workspace: ws, treeId: 'api-c1', nodeId: root, kind: 'summary' });
    const v2 = (await s2.json()).result.value.value;
    assert.equal(v2.existed, true, 'summary 每卡至多一个：二次返回既有');
    assert.equal(v2.node.id, s1id);
    const bad = await callRoute(routes, 'create-node', { workspace: ws, treeId: 'api-c1', nodeId: s1id, kind: 'child' });
    const vb = (await bad.json()).result.value;
    assert.equal(vb.ok, false, 'summary 不可派生');
    assert.equal(vb.code, 'summary_leaf');
    // 懒建后 open-node：未绑定 → host 物化+登记（自愈路径，跳转不落 hero；空白复用保护闭环）
    const opened = await callRoute(routes, 'open-node', { workspace: ws, treeId: 'api-c1', nodeId: childId });
    const vo = (await opened.json()).result.value.value;
    assert.match(vo.sessionId, /^sess-created-/, 'open-node 物化');
    // 打开卡片=已读（后新节点默认未读，open-node 清零）
    assert.equal(store.getNode(ws, 'api-c1', childId).isUnread, false, 'open-node 标记已读');
    assert.equal(vo.selfHealed, true);
    assert.equal(store.getNode(ws, 'api-c1', childId).sessionId, vo.sessionId, '绑定落盘');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('create-node：child 带 sourceInfo 去重跳卡——同选区二次返回既有 existed:true；不同选区新建', async () => {
  const ws = tmp();
  let n = 0;
  const agents = { create: async ({ sessionId }) => ({ agent: { id: 'sess-x-' + (++n) } }) };
  store.initTree(ws, 'api-x', { title: 'T' });
  const root = store.loadTree(ws, 'api-x').root;
  const { routes, dispose } = setup({ agents });
  try {
    const si = { parentCardId: root, parentMessageId: 'm3', sourceText: '量子纠缠 是叠加态' };
    // 首次创建：带 sourceInfo 落节点
    const first = await callRoute(routes, 'create-node', { workspace: ws, treeId: 'api-x', nodeId: root, kind: 'child', sourceInfo: si });
    const v1 = (await first.json()).result.value.value;
    assert.equal(v1.existed, undefined, '首次无 existed 标记');
    assert.equal(v1.node.sourceInfo.sourceText, si.sourceText, 'sourceInfo 落盘');
    assert.equal(v1.node.parentId, root);
    // 二次创建：同选区（whitespace 差异）→ existed:true + 既有 node id + 不新建
    const again = await callRoute(routes, 'create-node', { workspace: ws, treeId: 'api-x', nodeId: root, kind: 'child', sourceInfo: { ...si, sourceText: '量子纠缠  是叠加态 ' } });
    const v2 = (await again.json()).result.value.value;
    assert.equal(v2.existed, true, '同选区去重跳卡');
    assert.equal(v2.node.id, v1.node.id, '返回既有节点');
    const tree = store.loadTree(ws, 'api-x');
    assert.equal(Object.keys(tree.nodes).length, 2, '树内仍 2 节点（root+首卡），去重未新建');
    // 不同 sourceText → 新建
    const other = await callRoute(routes, 'create-node', { workspace: ws, treeId: 'api-x', nodeId: root, kind: 'child', sourceInfo: { ...si, sourceText: '完全不同的选区' } });
    const v3 = (await other.json()).result.value.value;
    assert.equal(v3.existed, undefined);
    assert.notEqual(v3.node.id, v1.node.id, '不同选区新建');
    // 无 sourceInfo 的普通 child 不受影响（回归）
    const plain = await callRoute(routes, 'create-node', { workspace: ws, treeId: 'api-x', nodeId: root, kind: 'child' });
    const vp = (await plain.json()).result.value.value;
    assert.equal(vp.node.sourceInfo, undefined, '无 sourceInfo 不落字段');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('open-node：未绑定物化 / 陈旧绑定自愈 / node-of-session 反查', async () => {
  const ws = tmp();
  let n = 0;
  const agents = { create: async ({ sessionId }) => ({ agent: { id: 'sess-open-' + (++n) } }) };
  store.initTree(ws, 'api-o1', { sessionId: 'api-o1' });
  const node = store.addNode(ws, 'api-o1', { title: 'N' });
  store.setNodeSession(ws, 'api-o1', node.id, 'session-stale-xyz');
  const { routes, dispose } = setup({ agents });
  try {
    const res = await callRoute(routes, 'open-node', { workspace: ws, treeId: 'api-o1', nodeId: node.id });
    const v = (await res.json()).result.value.value;
    assert.equal(v.selfHealed, true, '陈旧绑定触发自愈');
    assert.match(v.sessionId, /^sess-open-/, '未绑定 host 物化子代理形态会话');
    const tree0 = store.loadTree(ws, 'api-o1');
    assert.equal(tree0.nodes[node.id].sessionId, v.sessionId, '绑定已更新');
    assert.equal(tree0.activeNodeId, node.id, '顺带设活跃');
    const nos = await callRoute(routes, 'node-of-session', { workspace: ws, sessionId: v.sessionId });
    const nv = (await nos.json()).result.value.value;
    assert.equal(nv.treeId, 'api-o1');
    assert.equal(nv.nodeId, node.id);
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('open-node：agents 缺失 → 内层错误 reply（不崩；物化走 open-node）', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'api-t4', { sessionId: 'api-t4' });
    const child = store.addNode(ws, 'api-t4', { title: '子' }); // 未绑定 → open-node 触物化
    const { routes, dispose } = setup({}); // 无 agents
    const res = await callRoute(routes, 'open-node', { workspace: ws, treeId: 'api-t4', nodeId: child.id });
    const json = await res.json();
    assert.equal(res.status, 200);
    assert.equal(json.result.value.ok, false);
    assert.match(json.result.value.error, /agents 服务不可用/);
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// ---- 后端 todo 新增：delete-node 注销 / delete-tree / orphans----

test('delete-node：detach 先注销登记再删产物（blank-reuse ENOENT 防护）', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'api-d1', { sessionId: 'api-d1' });
    const node = store.addNode(ws, 'api-d1', { title: 'N' });
    store.setNodeSession(ws, 'api-d1', node.id, 'session-gone-fake');
    const detachCalls = [];
    const { routes, dispose } = setup({ workspaces: [{ id: 'w1', path: ws, title: 'W' }], detachCalls });
    const res = await callRoute(routes, 'delete-node', { workspace: ws, treeId: 'api-d1', nodeId: node.id });
    const json = await res.json();
    const v = json.result.value.value;
    assert.deepEqual(v.removed, [node.id]);
    assert.deepEqual(v.removedSessionIds, ['session-gone-fake']);
    assert.deepEqual(detachCalls, ['session-gone-fake'], 'detachSession 应被调用');
    assert.equal(v.detach[0].detach.ok, true, 'detach 结果回传');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('delete-node：registry 缺失 → detach 失败不崩（降级记录）', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'api-d2', { sessionId: 'api-d2' });
    const node = store.addNode(ws, 'api-d2', { title: 'N' });
    store.setNodeSession(ws, 'api-d2', node.id, 'session-no-reg');
    const { routes, dispose } = setup({}); // 无 registry
    const res = await callRoute(routes, 'delete-node', { workspace: ws, treeId: 'api-d2', nodeId: node.id });
    const v = (await res.json()).result.value.value;
    assert.deepEqual(v.removedSessionIds, ['session-no-reg']);
    assert.equal(v.detach[0].detach.ok, false);
    assert.ok(v.detach[0].detach.reason, '失败应有 reason');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('delete-tree：删树数据+非根绑定会话（detach），根会话保留，索引清理', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'api-dt', { sessionId: 'dt-root-sess', rootTitle: '根' });
    const child = store.addNode(ws, 'api-dt', { title: '子卡' });
    store.setNodeSession(ws, 'api-dt', child.id, 'dt-child-sess');
    const detachCalls = [];
    const { routes, dispose } = setup({
      workspaces: [{ id: 'w1', path: ws, title: 'W' }],
      detachCalls,
    });
    const res = await callRoute(routes, 'delete-tree', { workspace: ws, treeId: 'api-dt' });
    const json = await res.json();
    assert.equal(json.result.value.ok, true);
    const v = json.result.value.value;
    assert.deepEqual(v.removedSessions, ['dt-child-sess']);
    assert.equal(v.keptRootSessionId, 'dt-root-sess', '根会话保留');
    assert.deepEqual(detachCalls, ['dt-child-sess'], '非根会话 detach');
    assert.ok(!store.treeExists(ws, 'api-dt'), '树目录已删');
    assert.equal(store.resolveTreeForSession(ws, 'dt-child-sess'), null, '索引已清');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('delete-tree：树不存在 → tree_not_found', async () => {
  const ws = tmp();
  try {
    const { routes, dispose } = setup({});
    const res = await callRoute(routes, 'delete-tree', { workspace: ws, treeId: 'ghost' });
    const v = (await res.json()).result.value;
    assert.equal(v.ok, false);
    assert.equal(v.code, 'tree_not_found');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('tree-of-session：根命中/成员命中/非成员 null（任意节点 tab 看整树的反查面）', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'tos-root', { sessionId: 'tos-root' }); // treeId=sessionId 约定（new-tree 同）
    const child = store.addNode(ws, 'tos-root', { title: '子卡' });
    store.setNodeSession(ws, 'tos-root', child.id, 'tos-card');
    const { routes, dispose } = setup({ workspaces: [{ id: 'w1', path: ws, title: 'W' }] });
    // 根命中
    let res = await callRoute(routes, 'tree-of-session', { sessionId: 'tos-root' });
    let v = (await res.json()).result.value.value;
    assert.equal(v.treeId, 'tos-root');
    assert.equal(v.isRoot, true);
    assert.equal(v.workspace, ws);
    // 成员命中
    res = await callRoute(routes, 'tree-of-session', { sessionId: 'tos-card' });
    v = (await res.json()).result.value.value;
    assert.equal(v.treeId, 'tos-root');
    assert.equal(v.isRoot, false);
    assert.equal(v.nodeId, child.id);
    // 非成员
    res = await callRoute(routes, 'tree-of-session', { sessionId: 'session-stranger' });
    v = (await res.json()).result.value.value;
    assert.equal(v, null);
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// orphans/cleanup-orphans 端点未提供——scanOrphans/cleanupOrphans 函数本体
// 保留（index.js apply 时自动治理），其单测在 prune.test.mjs（函数级）覆盖。

// ---- 手动 links：link-card / unlink-card 端点（存在性校验 + 对称幂等 + 删除清引用）----

test('link-card / unlink-card：正常路径 + 对称幂等 + 存在性拒绝 + 自链接拒绝', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'api-link', { sessionId: 'api-link' });
    const a = store.addNode(ws, 'api-link', { title: 'A' });
    const b = store.addNode(ws, 'api-link', { parentId: a.id, title: 'B' });
    const { routes, dispose } = setup({});
    // 正常链接
    let res = await callRoute(routes, 'link-card', { workspace: ws, treeId: 'api-link', nodeId: a.id, targetId: b.id });
    let v = (await res.json()).result.value.value;
    assert.equal(res.status, 200);
    assert.equal(v.created, true);
    // 读时对称
    const t = store.loadTree(ws, 'api-link');
    assert.ok(t.links[a.id].includes(b.id) && t.links[b.id].includes(a.id));
    // 重复 link 幂等
    res = await callRoute(routes, 'link-card', { workspace: ws, treeId: 'api-link', nodeId: b.id, targetId: a.id });
    v = (await res.json()).result.value.value;
    assert.equal(v.created, false, '重复 link 幂等（反向同样）');
    // 存在性拒绝：节点不存在
    res = await callRoute(routes, 'link-card', { workspace: ws, treeId: 'api-link', nodeId: a.id, targetId: 'nosuch' });
    v = (await res.json()).result.value;
    assert.equal(v.ok, false);
    assert.equal(v.code, 'node_not_found');
    // 树不存在
    res = await callRoute(routes, 'link-card', { workspace: ws, treeId: 'ghost', nodeId: a.id, targetId: b.id });
    v = (await res.json()).result.value;
    assert.equal(v.code, 'tree_not_found');
    // 自链接拒绝
    res = await callRoute(routes, 'link-card', { workspace: ws, treeId: 'api-link', nodeId: a.id, targetId: a.id });
    v = (await res.json()).result.value;
    assert.equal(v.code, 'invalid_input');
    // 缺参 invalid_input
    res = await callRoute(routes, 'link-card', { workspace: ws, treeId: 'api-link', nodeId: a.id });
    v = (await res.json()).result.value;
    assert.equal(v.code, 'invalid_input');
    // unlink 正常 + 幂等
    res = await callRoute(routes, 'unlink-card', { workspace: ws, treeId: 'api-link', nodeId: a.id, targetId: b.id });
    v = (await res.json()).result.value.value;
    assert.equal(v.removed, true);
    res = await callRoute(routes, 'unlink-card', { workspace: ws, treeId: 'api-link', nodeId: a.id, targetId: b.id });
    v = (await res.json()).result.value.value;
    assert.equal(v.removed, false, '重复 unlink 幂等');
    // unlink 存在性拒绝
    res = await callRoute(routes, 'unlink-card', { workspace: ws, treeId: 'api-link', nodeId: a.id, targetId: 'nosuch' });
    v = (await res.json()).result.value;
    assert.equal(v.code, 'node_not_found');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('delete-node：links 引用随删除清除（端点级——跨删除集边、非后代不连带）', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'api-link-del', { sessionId: 'api-link-del' });
    const root = store.loadTree(ws, 'api-link-del').root;
    const a = store.addNode(ws, 'api-link-del', { parentId: root, title: 'A' });
    const c = store.addNode(ws, 'api-link-del', { parentId: root, title: 'C' });
    const d = store.addNode(ws, 'api-link-del', { parentId: root, title: 'D' });
    store.linkNodes(ws, 'api-link-del', a.id, c.id); // 跨删除集边
    store.linkNodes(ws, 'api-link-del', a.id, d.id); // 仅 link 非后代 → 不连带
    const { routes, dispose } = setup({});
    const res = await callRoute(routes, 'delete-node', { workspace: ws, treeId: 'api-link-del', nodeId: a.id });
    const v = (await res.json()).result.value.value;
    assert.deepEqual(v.removed, [a.id], '级联只含关系闭包（A 无关系后代）');
    const t = store.loadTree(ws, 'api-link-del');
    assert.ok(t.nodes[d.id], '仅被 link 的 D 不连带删除');
    assert.ok(!t.links[c.id] || !t.links[c.id].includes(a.id), 'C 清掉对 A 的引用');
    assert.ok(!t.links[d.id] || !t.links[d.id].includes(a.id), 'D 清掉对 A 的引用');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// ---- 空白复用保护·离开时注销：release-card-session 端点 ----
// blank-true 注销路径需真实会话文件（GUI 验收覆盖）；此处测保守复查的跳过路+参数校验。
test('run-digest/latest-digest：参数校验、llm 不可用、空工作区 null', async () => {
  const ws = tmp();
  const { routes, dispose } = setup({ workspaces: [{ id: 'w1', path: ws }] });
  try {
    const bad = await callRoute(routes, 'run-digest', {});
    assert.equal((await bad.json()).result.value.code, 'invalid_input');
    const nolm = await callRoute(routes, 'run-digest', { workspace: ws, period: 'week' });
    assert.equal((await nolm.json()).result.value.code, 'llm_unavailable');
    const latest = await callRoute(routes, 'latest-digest', { workspace: ws, period: 'week' });
    assert.equal((await latest.json()).result.value.value, null, '空工作区无摘要');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('run-digest 蒸馏编排：treeId → digest+树会话记忆+项目记忆三产物；无 treeId → 仅 digest', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'api-digest', { rootTitle: '根' });
    const tree0 = store.loadTree(ws, 'api-digest');
    const R = tree0.root;
    const c1 = store.addNode(ws, 'api-digest', { parentId: R, title: '子卡', summary: '结论甲' });
    store.setNodeSession(ws, 'api-digest', c1.id, 'api-s-digest');
    // mock llm：统一产出 markdown 小节（digest 走降级路；记忆原样写入正文）；
    // listProviders/listModels 供 analyst 路由发现（无显式 consultProvider/Model 配置时）。
    const llm = {
      listProviders: async () => [{ id: 'p1' }],
      listModels: async () => [{ id: 'm1' }],
      stream: () => (async function* () {
        yield { type: 'text-delta', text: '### 主题\n摘要内容。' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      })(),
    };
    const { routes, dispose } = setup({ workspaces: [{ id: 'w1', path: ws }], llm });
    // 带 treeId：三产物（树记忆有增量→首次写入；项目记忆无会话文件→nothing-to-remember）
    const res = await callRoute(routes, 'run-digest', { workspace: ws, period: 'week', treeId: 'api-digest' });
    const v = (await res.json()).result.value.value;
    assert.equal(v.ok, true);
    assert.ok(v.name && v.name.startsWith('digest-week-'), 'digest 产物');
    assert.ok(v.treeMemory && v.treeMemory.ok && v.treeMemory.first === true, '树会话记忆产物（首次）');
    assert.ok(fs.existsSync(path.join(ws, '.dsh-trees', 'api-digest', 'session-memory.md')), 'session-memory.md 落盘');
    assert.ok(v.projectMemory && v.projectMemory.ok && v.projectMemory.skipped === 'nothing-to-remember', '项目记忆无 turn（会话文件不存在）→ skip 不炸');
    assert.equal(v.projectMemory.path, undefined, 'skip 无 path');
    // 再跑（带 treeId）：digest 无增量 skip + 树记忆 no-increments + 项目记忆仍 skip
    const res2 = await callRoute(routes, 'run-digest', { workspace: ws, period: 'week', treeId: 'api-digest' });
    const v2 = (await res2.json()).result.value.value;
    assert.equal(v2.skipped, 'no-increments', 'digest 无增量');
    assert.equal(v2.treeMemory.skipped, 'no-increments', '树记忆无增量');
    // 无 treeId：仅 digest（无记忆字段）
    store.addNode(ws, 'api-digest', { parentId: R, title: '新子卡', summary: '新结论' });
    const res3 = await callRoute(routes, 'run-digest', { workspace: ws, period: 'week' });
    const v3 = (await res3.json()).result.value.value;
    assert.equal(v3.ok, true);
    assert.equal(v3.treeMemory, undefined, '无 treeId → 仅 digest');
    assert.equal(v3.projectMemory, undefined);
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('gen-card-title/update-node：标题门（root/no-content/titleManual/force）+ 参数校验', async () => {
  const ws = tmp();
  const { routes, dispose } = setup({ workspaces: [{ id: 'w1', path: ws }] });
  try {
    store.initTree(ws, 'api-title', { title: 'T' });
    const rootId = store.loadTree(ws, 'api-title').root;
    // 参数校验
    const bad = await callRoute(routes, 'gen-card-title', {});
    assert.equal((await bad.json()).result.value.code, 'invalid_input');
    // root 门：根节点不走 AI 标题
    const rRoot = await callRoute(routes, 'gen-card-title', { workspace: ws, treeId: 'api-title', nodeId: rootId });
    const vRoot = (await rRoot.json()).result.value.value;
    assert.equal(vRoot.ok, false);
    assert.equal(vRoot.reason, 'root_not_allowed');
    // no-content：卡片未绑定会话（懒绑定形态）
    const n = store.addNode(ws, 'api-title', { parentId: rootId, title: '分支 1' });
    const r1 = await callRoute(routes, 'gen-card-title', { workspace: ws, treeId: 'api-title', nodeId: n.id });
    const v1 = (await r1.json()).result.value.value;
    assert.equal(v1.ok, false);
    assert.equal(v1.reason, 'no_content');
    // 迁移注记：titleManual 由 title patch 隐含置位改为显式参数——
    // patch.manual=true 才置 manual；仅 title patch 不置（自动标题路径可继续升级）。
    // 先验证无 manual 不置位（对另一节点，保持 n 的 manual 门测试独立）
    const n0 = store.addNode(ws, 'api-title', { parentId: rootId, title: '分支 2' });
    const rNoManual = await callRoute(routes, 'update-node', { workspace: ws, treeId: 'api-title', nodeId: n0.id, patch: { title: '自动路径可升级的名字' } });
    const vNoManual = (await rNoManual.json()).result.value.value;
    assert.ok(!vNoManual.node.titleManual, '仅 title patch 不置 manual（显式参数化）');
    // update-node 显式改名（manual:true）→ titleManual=true（AI 自动路径不再覆盖）
    const r2 = await callRoute(routes, 'update-node', { workspace: ws, treeId: 'api-title', nodeId: n.id, patch: { title: '用户手动命名', manual: true } });
    const v2 = (await r2.json()).result.value.value;
    assert.equal(v2.node.titleManual, true, '显式改名（manual:true）置 manual');
    // manual 门：force=false 被挡（返回现标题）
    const r3 = await callRoute(routes, 'gen-card-title', { workspace: ws, treeId: 'api-title', nodeId: n.id });
    const v3 = (await r3.json()).result.value.value;
    assert.equal(v3.ok, false);
    assert.equal(v3.reason, 'title_manual');
    // force=true 跳过 manual 门（显式点击=意图）→ 仍无内容
    const r4 = await callRoute(routes, 'gen-card-title', { workspace: ws, treeId: 'api-title', nodeId: n.id, force: true });
    const vf = (await r4.json()).result.value.value;
    assert.equal(vf.reason, 'no_content', 'force 跳过 manual 门但内容仍缺失');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('sweep-blank-card-sessions：空工作区 released 空；缺 workspace 抛错', async () => {
  const ws = tmp();
  const detachCalls = [];
  const { routes, dispose } = setup({ workspaces: [{ id: 'w1', path: ws }], detachCalls });
  try {
    const r = await callRoute(routes, 'sweep-blank-card-sessions', { workspace: ws, currentSessionId: 'sess-x' });
    const v = (await r.json()).result.value.value;
    assert.deepEqual(v.released, [], '无树→无注销');
    //  孤儿清扫接入：空工作区（无登记面可枚举）→ orphansDetached 空
    assert.deepEqual(v.orphansDetached, []);
    assert.deepEqual(detachCalls, []);
    const bad = await callRoute(routes, 'sweep-blank-card-sessions', {});
    const vb = (await bad.json()).result.value;
    assert.equal(vb.ok, false);
    assert.equal(vb.code, 'invalid_input');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('release-card-session：仅卡片会话可注销——根节点会话/未命中树跳过；卡片会话文件缺失保守跳过；缺参抛错', async () => {
  const ws = tmp();
  const detachCalls = [];
  const { routes, dispose } = setup({ workspaces: [{ id: 'w1', path: ws }], detachCalls });
  try {
    store.initTree(ws, 'api-rel', { title: 'T' });
    const rootId = store.loadTree(ws, 'api-rel').root;
    store.setNodeSession(ws, 'api-rel', rootId, 'sess-root-x');
    // 根节点会话 = 树入口 tab，非卡片 → 不注销
    const r0 = await callRoute(routes, 'release-card-session', { workspace: ws, sessionId: 'sess-root-x' });
    const v0 = (await r0.json()).result.value.value;
    assert.equal(v0.released, false);
    assert.equal(v0.reason, 'not-card', '根节点会话非卡片');
    // 未命中任何树节点 → not-card
    const r = await callRoute(routes, 'release-card-session', { workspace: ws, sessionId: 'session-no-such-file-xyz' });
    const v = (await r.json()).result.value.value;
    assert.equal(v.reason, 'not-card', '未命中树节点→非卡片');
    // 卡片会话（非根节点命中）→ 过卡片检查 → 文件缺失保守跳过
    const n1 = store.addNode(ws, 'api-rel', { parentId: rootId, title: '卡' });
    store.setNodeSession(ws, 'api-rel', n1.id, 'sess-card-x');
    const r3 = await callRoute(routes, 'release-card-session', { workspace: ws, sessionId: 'sess-card-x' });
    const v3 = (await r3.json()).result.value.value;
    assert.equal(v3.released, false);
    assert.equal(v3.reason, 'unreadable', '卡片会话过卡片检查后文件缺失保守跳过');
    assert.deepEqual(detachCalls, [], '未触 detach');
    const bad = await callRoute(routes, 'release-card-session', { workspace: ws });
    const vb = (await bad.json()).result.value;
    assert.equal(vb.ok, false);
    assert.equal(vb.code, 'invalid_input');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
