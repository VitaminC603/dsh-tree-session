// v3 旁问管线单测：
// ① host 管线（side-ask/start 去重+ephemeral 临时卡+物化+自动提问 steer+活跃恢复 / promote / dispose 关窗即删）
// ② 纯函数（normalizeSideAskText / buildSideAskQuestion / buildSideAskMessage）
// ③ client parseTerms（[TERMS-PARSE-BEGIN/END] 标记抽取，client-layout.test.mjs 同款——测 shipped 代码）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as store from '../lib/store.js';
import { registerTreeApi } from '../lib/api.js';
import { normalizeSideAskText, buildSideAskQuestion, buildSideAskMessage } from '../lib/sideask.js';
import { useTempDshHome } from './_tmp-home.mjs';
// diag 隔离——DSH_HOME → tmp 目录，测试 diag 行不写生产 ~/.dsh/tree-diag.log（原理见 helper 头注）
useTempDshHome();

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-sideask-'));
}

function setup({ workspaces = [], agents, detachCalls = null, attachCalls = null, services = {}, config = {}, noController = false } = {}) {
  const mkRegistry = () => ({
    list: () => workspaces,
    resolveByPath: async (p) => {
      const w = (workspaces || []).find((x) => x && x.path === p);
      if (!w) return undefined;
      const entity = { ...w };
      if (detachCalls) entity.detachSession = async (sid) => { detachCalls.push(sid); };
      if (attachCalls) entity.attachSession = async (sid) => { attachCalls.push(sid); };
      return entity;
    },
  });
  const routes = new Map();
  const steered = [];
  const cancelCalls = [];
  const waitCalls = [];
  const ctx = {
    connection: {
      fetch: {
        register: (route) => {
          routes.set(route.path, route);
          return () => routes.delete(route.path);
        },
      },
    },
    workspaceRegistry: mkRegistry(),
    get: (key) => (key === 'agents' ? agents : undefined),
  };
  // 自动提问投递面：官方 session_send_message 同底层（resolveAgent → agent.steer）。
  // noController=true 模拟服务不可用（ 回滚测试）；services 覆盖/追加（effort 测试注入
  // agentDefaultModel/config 面）。
  if (!noController) {
    ctx.sessionController = {
      resolveAgent: async (id) => ({ agent: { steer: (m) => { steered.push({ sessionId: id, message: m }); } } }),
      cancel: (req) => { cancelCalls.push(req); return { accepted: true }; },
      wait: async (req) => { waitCalls.push(req); return { reason: 'idle', state: { running: false }, output: { records: [], truncated: false } }; },
    };
  }
  Object.assign(ctx, services);
  const logger = { info: () => {}, warn: () => {} };
  const dispose = registerTreeApi(ctx, { store, config, logger });
  return { routes, dispose, steered, cancelCalls, waitCalls };
}

// 双层解包（api.test.mjs 同款）：envelope.result=传输层（恒 ok:true）→ .value=内层 reply
// （{ok:true,value} 或 {ok:false,error,code}）。callReply 返回内层 reply，错误断言交调用方。
async function callReply(routes, method, payload) {
  const route = routes.get('/api/tree-session/' + method);
  assert.ok(route, '路由已注册: ' + method);
  const body = JSON.stringify({
    type: 'client-request',
    rpcId: 'test-rpc',
    method: 'tree-session/' + method,
    payload: payload === undefined ? null : payload,
  });
  const request = new Request('http://localhost/api/tree-session/' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
  const resp = await route.fetch(request);
  const envelope = await resp.json();
  assert.ok(envelope && envelope.result, 'server-response 形状');
  const outer = envelope.result;
  assert.ok(outer && outer.ok === true, '传输层 ok');
  return outer.value; // 内层 reply
}

async function callOk(routes, method, payload) {
  const reply = await callReply(routes, method, payload);
  assert.ok(reply && reply.ok === true, 'reply ok: ' + JSON.stringify(reply));
  return reply.value;
}

// ===== ② 纯函数 =====

test('normalizeSideAskText：term 剥 @@/== 包裹+单行化；selection 保换行；未包裹字面保留', () => {
  assert.equal(normalizeSideAskText('  @@正弦波@@  ', 'term'), '正弦波');
  assert.equal(normalizeSideAskText('==哈密顿量==', 'term'), '哈密顿量');
  assert.equal(normalizeSideAskText('  多行\n  文本  ', 'selection'), '多行\n文本');
  // 未成对包裹 → 不剥（落单标记字面保留语义，与渲染侧规则一致）
  assert.equal(normalizeSideAskText('a@@b@@c', 'term'), 'a@@b@@c');
  assert.equal(normalizeSideAskText('', 'term'), '');
});

test('buildSideAskQuestion：term/selection 模板都含焦点文本', () => {
  assert.ok(buildSideAskQuestion('term', '正弦波').includes('正弦波'));
  assert.ok(buildSideAskQuestion('selection', '一段选区').includes('一段选区'));
});

test('buildSideAskMessage：createUserMessage 同形（id/role/content/source；relay sender）', () => {
  const m = buildSideAskMessage('q', 'sess-1');
  assert.equal(m.role, 'user');
  assert.equal(m.content[0].text, 'q');
  assert.equal(m.source.kind, 'agent-message');
  assert.equal(m.source.form, 'relay');
  assert.equal(m.source.senderSessionId, 'sess-1');
  assert.ok(typeof m.id === 'string' && m.id.length > 10);
  assert.equal(buildSideAskMessage('q', null).source.kind, 'user');
});

// ===== ① host 管线 =====


test('side-ask/start：去重未命中 → ephemeral 临时卡 + 物化 + 自动提问 steer + 活跃节点恢复', async () => {
  const ws = tmp();
  const created = [];
  const agents = { create: async (opts) => { created.push(opts); return { agent: { id: opts.sessionId } }; } };
  const { routes, dispose, steered } = setup({ workspaces: [{ path: ws, title: 'W' }], agents });
  try {
    store.initTree(ws, 'side-t1', { title: '旁问树' });
    const tree0 = store.loadTree(ws, 'side-t1');
    const rootId = tree0.root;
    const prevActive = tree0.activeNodeId;

    const v = await callOk(routes, 'side-ask/start', { sessionId: 'side-t1', sourceText: '@@正弦波@@', kind: 'term' });
    assert.equal(v.existed, false);
    assert.equal(v.ephemeral, true);
    assert.equal(v.treeId, 'side-t1');
    assert.equal(v.workspace, ws);
    assert.ok(v.nodeId && v.sessionId, 'nodeId/sessionId 返回');

    const node = store.getNode(ws, 'side-t1', v.nodeId);
    assert.equal(node.ephemeral, true, '临时卡标记');
    //  发散拓扑：parallelSourceId 指源+parentId null+与源同 depth。
    assert.equal(node.parentId, null, '发散关系节点 parentId 空');
    assert.equal(node.parallelSourceId, rootId, 'parallelSourceId 指源（当前卡）');
    assert.equal(node.depth, tree0.nodes[rootId].depth, '与源同 depth');
    assert.equal(node.sourceInfo.sourceText, '正弦波', 'sourceText 剥 @@ 包裹');
    assert.equal(node.sourceInfo.parentCardId, rootId);
    assert.ok(node.title.startsWith('旁问 ·'), '默认标题：' + node.title);
    assert.equal(node.sessionId, v.sessionId, '物化绑定');
    assert.equal(created.length, 1, 'agents.create 调用一次');

    // addNode 把新节点设为 active——旁问不移动树焦点（恢复原活跃节点）
    const after = store.loadTree(ws, 'side-t1');
    assert.equal(after.activeNodeId, prevActive);

    // 自动提问 steer（sessionController 投递面）
    assert.equal(steered.length, 1);
    assert.equal(steered[0].sessionId, v.sessionId);
    assert.equal(steered[0].message.role, 'user');
    assert.ok(steered[0].message.content[0].text.includes('正弦波'));
    assert.equal(steered[0].message.source.senderSessionId, 'side-t1');
  } finally {
    dispose();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('side-ask/start：去重——同词二次旁问返回既有卡（existed），不新建不重问', async () => {
  const ws = tmp();
  const agents = { create: async (opts) => ({ agent: { id: opts.sessionId } }) };
  const { routes, dispose, steered } = setup({ workspaces: [{ path: ws }], agents });
  try {
    store.initTree(ws, 'side-t2', { title: '旁问树2' });
    const v1 = await callOk(routes, 'side-ask/start', { sessionId: 'side-t2', sourceText: '哈密顿量', kind: 'term' });
    const v2 = await callOk(routes, 'side-ask/start', { sessionId: 'side-t2', sourceText: ' 哈密顿量 ', kind: 'term' });
    assert.equal(v2.existed, true);
    assert.equal(v2.nodeId, v1.nodeId);
    assert.equal(v2.sessionId, v1.sessionId);
    assert.equal(steered.length, 1, '去重命中不再提问');
    const tree = store.loadTree(ws, 'side-t2');
    assert.equal(Object.keys(tree.nodes).length, 2, '根+1 临时卡，无重复建');
  } finally {
    dispose();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('side-ask/start：非树会话 → not_in_tree 拒绝', async () => {
  const ws = tmp();
  const agents = { create: async (opts) => ({ agent: { id: opts.sessionId } }) };
  const { routes, dispose } = setup({ workspaces: [{ path: ws }], agents });
  try {
    const reply = await callReply(routes, 'side-ask/start', { sessionId: 'no-such-session', sourceText: 'x', kind: 'term' });
    assert.equal(reply.ok, false);
    assert.equal(reply.code, 'not_in_tree');
  } finally {
    dispose();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('side-ask/promote：默认升格为子卡（parentId=来源、depth+1、清 parallel）；已升格卡幂等；dispose 拒绝已升格卡', async () => {
  const ws = tmp();
  const agents = { create: async (opts) => ({ agent: { id: opts.sessionId } }) };
  const { routes, dispose } = setup({ workspaces: [{ path: ws }], agents });
  try {
    store.initTree(ws, 'side-t3', { title: '旁问树3' });
    const rootId = store.loadTree(ws, 'side-t3').root;
    const v = await callOk(routes, 'side-ask/start', { sessionId: 'side-t3', sourceText: '无穷维函数空间', kind: 'term' });
    const before = store.getNode(ws, 'side-t3', v.nodeId);
    assert.equal(before.parallelSourceId, rootId, '临时卡起于发散关系（未改）');
    const p = await callOk(routes, 'side-ask/promote', { workspace: ws, treeId: 'side-t3', nodeId: v.nodeId });
    assert.equal(p.promoted, true);
    assert.equal(p.kind, 'child', '缺省 kind=child');
    assert.equal(p.node.ephemeral, false);
    assert.equal(p.node.parentId, rootId, '子卡：parentId=来源卡');
    assert.equal(p.node.depth, 1, '子卡：depth=来源+1');
    assert.ok(!p.node.parallelSourceId, '子卡：parallelSourceId 已清');
    assert.equal(store.getNode(ws, 'side-t3', v.nodeId).parentId, rootId, '读盘后仍是子卡（normalizeTopology 不回退）');
    // 幂等：再 promote → promoted:false
    const p2 = await callOk(routes, 'side-ask/promote', { workspace: ws, treeId: 'side-t3', nodeId: v.nodeId });
    assert.equal(p2.promoted, false);
    // 已升格卡走 dispose → 拒绝（引导树面板删除路径）
    const d = await callReply(routes, 'side-ask/dispose', { workspace: ws, treeId: 'side-t3', nodeId: v.nodeId });
    assert.equal(d.ok, false);
  } finally {
    dispose();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('side-ask/promote：kind=divergent 保持同层发散；kind=branch 转分支卡；非法 kind 拒绝', async () => {
  const ws = tmp();
  const agents = { create: async (opts) => ({ agent: { id: opts.sessionId } }) };
  const { routes, dispose } = setup({ workspaces: [{ path: ws }], agents });
  try {
    store.initTree(ws, 'side-t5', { title: '旁问树5' });
    const rootId = store.loadTree(ws, 'side-t5').root;
    // 发散：显式 divergent（或 alias parallel）→ 同层、parallelSourceId=来源
    const a = await callOk(routes, 'side-ask/start', { sessionId: 'side-t5', sourceText: '发散选项甲', kind: 'term' });
    const pa = await callOk(routes, 'side-ask/promote', { workspace: ws, treeId: 'side-t5', nodeId: a.nodeId, kind: 'divergent' });
    assert.equal(pa.promoted, true);
    assert.equal(pa.kind, 'divergent');
    assert.equal(pa.node.parentId, null, '发散：parentId=null');
    assert.equal(pa.node.parallelSourceId, rootId, '发散：parallelSourceId=来源');
    assert.equal(pa.node.depth, 0, '发散：与来源同 depth');
    assert.equal(pa.node.ephemeral, false);
    // 分支：显式 branch → branchingSourceId=来源、parentId null、同 depth
    const b = await callOk(routes, 'side-ask/start', { sessionId: 'side-t5', sourceText: '分支选项乙', kind: 'term' });
    const pb = await callOk(routes, 'side-ask/promote', { workspace: ws, treeId: 'side-t5', nodeId: b.nodeId, kind: 'branch' });
    assert.equal(pb.promoted, true);
    assert.equal(pb.kind, 'branch');
    assert.equal(pb.node.parentId, null, '分支：parentId=null');
    assert.equal(pb.node.branchingSourceId, rootId, '分支：branchingSourceId=来源');
    assert.ok(!pb.node.parallelSourceId, '分支：parallel 关系已清');
    assert.equal(pb.node.depth, 0, '分支：与来源同 depth');
    assert.equal(pb.node.ephemeral, false);
    // 非法 kind：明确报错，不改节点
    const c = await callOk(routes, 'side-ask/start', { sessionId: 'side-t5', sourceText: '非法选项丙', kind: 'term' });
    const bad = await callReply(routes, 'side-ask/promote', { workspace: ws, treeId: 'side-t5', nodeId: c.nodeId, kind: 'summary' });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'invalid_input');
    assert.equal(store.getNode(ws, 'side-t5', c.nodeId).ephemeral, true, '非法 kind 不改临时卡');
  } finally {
    dispose();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('side-ask/dispose：关窗即删——临时卡删除（节点消失 + 会话注销探针）', async () => {
  const ws = tmp();
  const agents = { create: async (opts) => ({ agent: { id: opts.sessionId } }) };
  const detachCalls = [];
  const { routes, dispose, cancelCalls, waitCalls } = setup({ workspaces: [{ path: ws }], agents, detachCalls });
  try {
    store.initTree(ws, 'side-t4', { title: '旁问树4' });
    const v = await callOk(routes, 'side-ask/start', { sessionId: 'side-t4', sourceText: '卡拉比-丘流形', kind: 'term' });
    const d = await callOk(routes, 'side-ask/dispose', { workspace: ws, treeId: 'side-t4', nodeId: v.nodeId });
    assert.equal(d.disposed, true);
    assert.equal(store.getNode(ws, 'side-t4', v.nodeId), null, '节点已删');
    assert.ok(detachCalls.includes(v.sessionId), '会话注销探针命中');
    assert.deepEqual(cancelCalls.map((c) => c.sessionId), [v.sessionId], '删前先 cancel 临时会话的活动回合');
    assert.deepEqual(waitCalls.map((c) => c.sessionId), [v.sessionId], 'cancel 后 wait 至安静再删盘');
  } finally {
    dispose();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('side-ask/dispose：cancel → wait → 删节点 顺序正确；cancel/wait 抛错不阻塞关闭', async () => {
  const ws = tmp();
  const agents = { create: async (opts) => ({ agent: { id: opts.sessionId } }) };
  const events = [];
  let nodeId = null;
  const sessionController = {
    resolveAgent: async () => ({ agent: { steer: () => {} } }),
    cancel: (req) => {
      events.push('cancel');
      assert.ok(store.getNode(ws, 'side-t6', nodeId), 'cancel 时节点尚未删除');
      assert.ok(req && req.sessionId, 'cancel 带 sessionId');
      return { accepted: true };
    },
    wait: async (req) => {
      events.push('wait');
      assert.ok(store.getNode(ws, 'side-t6', nodeId), 'wait 时节点尚未删除');
      return { reason: 'idle', state: { running: false } };
    },
  };
  const { routes, dispose } = setup({ workspaces: [{ path: ws }], agents, services: { sessionController } });
  try {
    store.initTree(ws, 'side-t6', { title: '旁问树6' });
    const v = await callOk(routes, 'side-ask/start', { sessionId: 'side-t6', sourceText: '停机顺序', kind: 'term' });
    nodeId = v.nodeId;
    const d = await callOk(routes, 'side-ask/dispose', { workspace: ws, treeId: 'side-t6', nodeId });
    assert.equal(d.disposed, true);
    assert.deepEqual(events, ['cancel', 'wait'], '先 cancel 再 wait，之后才 deleteNode');
    assert.equal(store.getNode(ws, 'side-t6', nodeId), null, '随后节点已删');
    // cancel/wait 抛错：仍然完成关闭（诊断留痕、不阻塞）
    const badController = {
      resolveAgent: async () => ({ agent: { steer: () => {} } }),
      cancel: () => { throw new Error('cancel boom'); },
      wait: async () => { throw new Error('wait boom'); },
    };
    const r2 = setup({ workspaces: [{ path: ws }], agents, services: { sessionController: badController } });
    try {
      const v2 = await callOk(r2.routes, 'side-ask/start', { sessionId: 'side-t6', sourceText: '出错也要关', kind: 'term' });
      const d2 = await callOk(r2.routes, 'side-ask/dispose', { workspace: ws, treeId: 'side-t6', nodeId: v2.nodeId });
      assert.equal(d2.disposed, true, 'cancel/wait 抛错不阻塞关闭');
      assert.equal(store.getNode(ws, 'side-t6', v2.nodeId), null);
    } finally { r2.dispose(); }
  } finally {
    dispose();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

// ===== =====

test('side-ask/start：建卡不即挂工作区（空白期不进新对话复用池）', async () => {
  const ws = tmp();
  const agents = { create: async (opts) => ({ agent: { id: opts.sessionId } }) };
  const attachCalls = [];
  const { routes, dispose } = setup({ workspaces: [{ path: ws }], agents, attachCalls });
  try {
    store.initTree(ws, 'side-t6', { title: '旁问树6' });
    const v = await callOk(routes, 'side-ask/start', { sessionId: 'side-t6', sourceText: '正弦波', kind: 'term' });
    assert.deepEqual(attachCalls, [], 'start 不 attach——会话在自动提问落盘前不进 workspace 登记（blank-reuse 诱饵面关闭）');
    assert.ok(v.nodeId && v.sessionId);
  } finally {
    dispose();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('side-ask/start：自动提问投递失败 → 回滚卡片与会话（绝不留下空白 side 会话）', async () => {
  const ws = tmp();
  const agents = { create: async (opts) => ({ agent: { id: opts.sessionId } }) };
  // resolveAgent 返回 error（投递面失败形态）
  const services = { sessionController: { resolveAgent: async () => ({ error: { code: 'agent_not_found' } }) } };
  const { routes, dispose } = setup({ workspaces: [{ path: ws }], agents, services });
  try {
    store.initTree(ws, 'side-t7', { title: '旁问树7' });
    const reply = await callReply(routes, 'side-ask/start', { sessionId: 'side-t7', sourceText: '哈密顿量', kind: 'term' });
    assert.equal(reply.ok, false);
    assert.equal(reply.code, 'side_ask_delivery_failed');
    const tree = store.loadTree(ws, 'side-t7');
    assert.equal(Object.keys(tree.nodes).length, 1, '回滚：树只剩根节点（临时卡已删）');
  } finally {
    dispose();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('side-ask/start：sessionController 不可用 → side_ask_unavailable + 回滚', async () => {
  const ws = tmp();
  const agents = { create: async (opts) => ({ agent: { id: opts.sessionId } }) };
  const { routes, dispose } = setup({ workspaces: [{ path: ws }], agents, noController: true });
  try {
    store.initTree(ws, 'side-t8', { title: '旁问树8' });
    const reply = await callReply(routes, 'side-ask/start', { sessionId: 'side-t8', sourceText: '基率谬误', kind: 'term' });
    assert.equal(reply.ok, false);
    assert.equal(reply.code, 'side_ask_unavailable');
    const tree = store.loadTree(ws, 'side-t8');
    assert.equal(Object.keys(tree.nodes).length, 1, '回滚：树只剩根节点');
  } finally {
    dispose();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('side-ask/start：sideAskEffort 落 agentOptions——off 受支持档位写入；default 剥主窗档位', async () => {
  const ws = tmp();
  const created = [];
  const agents = { create: async (opts) => { created.push(opts); return { agent: { id: opts.sessionId } }; } };
  // 主窗选择带 reasoningEffort=high（继承面）；provider 档位映射（mock 实证 off/low/high/max）。
  const services = {
    agentDefaultModel: { currentSelection: () => ({ provider: 'mock-provider', model: 'mock-model-35b', reasoningEffort: 'high' }) },
    config: {
      resolveConfigByPackage: () => ({
        value: { providers: { 'mock-provider': { models: [{ id: 'mock-model-35b', reasoningEfforts: { off: {}, low: {}, high: {}, max: {} } }] } } },
      }),
    },
  };
  try {
    store.initTree(ws, 'side-eff1', { title: 'effort树1' });
    const s1 = setup({ workspaces: [{ path: ws }], agents, services, config: { sideAskEffort: 'off' } });
    try {
      await callOk(s1.routes, 'side-ask/start', { sessionId: 'side-eff1', sourceText: 'x1', kind: 'term' });
      assert.equal(created[0].agentOptions.provider, 'mock-provider');
      assert.equal(created[0].agentOptions.reasoningEffort, 'off', 'off 受支持 → 写入 reasoningEffort');
    } finally { s1.dispose(); }
    store.initTree(ws, 'side-eff2', { title: 'effort树2' });
    const s2 = setup({ workspaces: [{ path: ws }], agents, services, config: { sideAskEffort: 'default' } });
    try {
      await callOk(s2.routes, 'side-ask/start', { sessionId: 'side-eff2', sourceText: 'x2', kind: 'term' });
      assert.equal(created[1].agentOptions.provider, 'mock-provider');
      assert.equal(created[1].agentOptions.reasoningEffort, undefined, 'default → 剥主窗档位不写（跟模型默认档）');
    } finally { s2.dispose(); }
    // 不支持档位 sanitize 回退：medium 不在映射 → 回退 default（不写）+ warn
    store.initTree(ws, 'side-eff3', { title: 'effort树3' });
    const s3 = setup({ workspaces: [{ path: ws }], agents, services, config: { sideAskEffort: 'medium' } });
    try {
      await callOk(s3.routes, 'side-ask/start', { sessionId: 'side-eff3', sourceText: 'x3', kind: 'term' });
      assert.equal(created[2].agentOptions.reasoningEffort, undefined, 'medium 不支持 → sanitize 回退不写');
    } finally { s3.dispose(); }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('store ephemeral 字段：addNode 标记 / normalizeNode 读时补默认 / updateNode 可 patch', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'side-t5', { title: '旁问树5' });
    const tree = store.loadTree(ws, 'side-t5');
    const n = store.addNode(ws, 'side-t5', { parentId: tree.root, title: 'T', ephemeral: true });
    assert.equal(n.ephemeral, true);
    const reloaded = store.getNode(ws, 'side-t5', n.id);
    assert.equal(reloaded.ephemeral, true);
    const patched = store.updateNode(ws, 'side-t5', n.id, { ephemeral: false });
    assert.equal(patched.ephemeral, false);
    // 旧数据（无字段）读时补默认 false（store 既有模式：原始 node 可不带字段，normalizeNode 读时补）
    const plain = store.addNode(ws, 'side-t5', { parentId: tree.root, title: 'T2' });
    assert.equal(plain.ephemeral, undefined, '未显式传 ephemeral → 原始 node 无该字段');
    assert.equal(store.getNode(ws, 'side-t5', plain.id).ephemeral, false, '读时归一化补 false');
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

// ---- ：side-ask/start 去重竞态 ----

test('side-ask/start 去重收口：并发相同 sourceText×2 → 只建一张卡（existed 复用+共享物化）', async () => {
  const ws = tmp();
  const created = [];
  const agents = {
    create: async (opts) => {
      created.push(opts);
      await new Promise((r) => setTimeout(r, 20)); // 物化延迟（双击窗口期）
      return { agent: { id: opts.sessionId } };
    },
  };
  const { routes, dispose, steered } = setup({ workspaces: [{ path: ws }], agents });
  try {
    store.initTree(ws, 'side-r408', { title: '旁问树R408' });
    const payload = { sessionId: 'side-r408', sourceText: '同一段选区', kind: 'selection' };
    const [v1, v2] = await Promise.all([
      callOk(routes, 'side-ask/start', payload),
      callOk(routes, 'side-ask/start', payload),
    ]);
    // 一路建卡、一路去重命中（mutateTree 窗口内先查后建构造性原子）
    assert.equal(v1.existed, false, '首路建卡');
    assert.equal(v2.existed, true, '次路去重命中');
    assert.equal(v1.nodeId, v2.nodeId, '同一张卡');
    assert.equal(v1.sessionId, v2.sessionId, '共享物化（在飞 map，无孤儿会话）');
    assert.equal(created.length, 1, 'agents.create 只一次');
    assert.equal(steered.length, 1, '只首路自动提问（existed 路不重问）');
    const tree = store.loadTree(ws, 'side-r408');
    const ephNodes = Object.values(tree.nodes).filter((n) => n && n.ephemeral);
    assert.equal(ephNodes.length, 1, '树上只一张临时卡');
    assert.equal(tree.nodes[v1.nodeId].sessionId, v1.sessionId, '绑定=共享 sid');
  } finally {
    dispose();
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
