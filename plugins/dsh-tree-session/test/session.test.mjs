// 会话集成单测（纯函数 + mock ctx；ensureRootNamed/renderTreeStatusText 用 tmpdir 真实 store）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import {
  extractFirstUserText,
  deriveRootTitle,
  ensureRootNamed,
  renderTreeStatusText,
  registerSessionIntegration,
} from '../lib/session.js';
// bindLiveSettings/setLiveDisabled 模块级导出已移除（live 状态移入
// tree-config.js 插件实例）——本文件旧导入为死导入，一并清除。

function mockSession({ agentPreset = 'tree', cwd, origin, messages = [], id = 'sess-1' } = {}) {
  return { id, header: { id, agentPreset, cwd, origin }, deriveMessages: () => messages };
}
function userMsg(text) {
  return { role: 'user', content: [{ type: 'text', text }] };
}

test('extractFirstUserText: 取首条用户消息文本并压缩 whitespace', () => {
  const s = mockSession({ messages: [{ role: 'assistant', content: [{ type: 'text', text: '忽略我' }] }, userMsg('  你好\n  世界  ')] });
  assert.equal(extractFirstUserText(s), '你好 世界');
  assert.equal(extractFirstUserText(mockSession({ messages: [] })), '');
  assert.equal(extractFirstUserText({}), '');
});

test('deriveRootTitle: 超长截断加省略号，空返回 null', () => {
  assert.equal(deriveRootTitle('简短问题'), '简短问题');
  const t = deriveRootTitle('x'.repeat(50));
  assert.equal(t.length, 41);
  assert.ok(t.endsWith('…'));
  assert.equal(deriveRootTitle(''), null);
  assert.equal(deriveRootTitle('   '), null);
});

test('ensureRootNamed: 新树用派生名作根标题与树标题', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-sess-'));
  try {
    ensureRootNamed(store, ws, 't-new', '树状思考如何优化');
    const tree = store.loadTree(ws, 't-new');
    assert.equal(tree.nodes[tree.root].title, '树状思考如何优化');
    assert.equal(tree.title, '树状思考如何优化');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('ensureRootNamed: 默认根节点后到文本改名；自定义根不动', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-sess-'));
  try {
    store.initTree(ws, 't-rename', { sessionId: 't-rename' });
    let tree = store.loadTree(ws, 't-rename');
    assert.equal(tree.nodes[tree.root].title, '根节点');
    ensureRootNamed(store, ws, 't-rename', '新想法');
    tree = store.loadTree(ws, 't-rename');
    assert.equal(tree.nodes[tree.root].title, '新想法');
    assert.equal(tree.title, '新想法');
    store.renameNode(ws, 't-rename', tree.root, '自定义根');
    ensureRootNamed(store, ws, 't-rename', '另一个名字');
    tree = store.loadTree(ws, 't-rename');
    assert.equal(tree.nodes[tree.root].title, '自定义根');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('renderTreeStatusText: 含节点数与活跃节点标题；无树返回空', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-sess-'));
  try {
    store.initTree(ws, 't-render', { sessionId: 't-render', rootTitle: '根' });
    store.addNode(ws, 't-render', { title: '分支A' });
    const out = renderTreeStatusText(store, ws, 't-render');
    assert.match(out, /节点数：2/);
    assert.match(out, /活跃节点：分支A/);
    assert.match(out, /当前树状态/);
    assert.equal(renderTreeStatusText(store, ws, '不存在'), '');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('registerSessionIntegration: 注册 section；text 树/非树/无session/subagent 分支', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-sess-'));
  try {
    const captured = [];
    const ctx = {
      systemPrompt: { section: (s) => { captured.push(s); return () => {}; } },
      logger: { info: () => {}, warn: () => {} },
    };
    const dispose = registerSessionIntegration(ctx, { store, config: {}, logger: ctx.logger });
    assert.equal(typeof dispose, 'function');
    assert.equal(captured.length, 2, '注册 tree-state + tree-mode 两节');
    const state = captured.find((s) => s.name === 'tree-state');
    assert.ok(state, '应注册 tree-state 节');
    const treeSession = mockSession({ agentPreset: 'tree', cwd: ws, messages: [userMsg('怎么设计')], id: 't-reg' });
    assert.match(state.text({ session: treeSession }), /树上下文解读/, '新注入形态=自动附加块解读规则（旧自造树状态移除）');
    assert.ok(!state.text({ session: treeSession }).includes('当前树状态（自动注入）'), '旧自造树状态不再进入模型上下文');
    const stdSession = mockSession({ agentPreset: 'standard', cwd: ws, id: 't-std' });
    assert.equal(state.text({ session: stdSession }), '');
    assert.equal(state.text({}), '');
    assert.equal(state.text(undefined), '');
    const subSession = mockSession({ agentPreset: 'tree', cwd: ws, origin: 'subagent', id: 't-sub' });
    assert.equal(state.text({ session: subSession }), '');
    dispose();
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('tree-mode 节：tree 预设注入 mode 人设；非 tree 预设空；非法 mode 收敛 host', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-mode-'));
  try {
    const captured = [];
    const ctx = {
      systemPrompt: { section: (s) => { captured.push(s); return () => {}; } },
      logger: { info: () => {}, warn: () => {} },
    };
    registerSessionIntegration(ctx, { store, config: {}, logger: ctx.logger });
    const mode = captured.find((s) => s.name === 'tree-mode');
    assert.ok(mode, 'tree-mode 节已注册');
    const treeSession = mockSession({ agentPreset: 'tree', cwd: ws, id: 't-mode-1' });
    const out = mode.text({ session: treeSession });
    assert.match(out, /模式人设：host/, '默认 host');
    assert.ok(out.includes('tree_consult'), 'host 含 tree_consult 通道');
    assert.ok(out.includes('历史查询'), 'host 历史查询阶梯在位');
    const stdSession = mockSession({ agentPreset: 'standard', cwd: ws, id: 't-mode-2' });
    assert.equal(mode.text({ session: stdSession }), '', '非 tree 预设不注入');
    assert.equal(mode.text({}), '');
    assert.equal(mode.text(undefined), '');
    // 非法 mode → host
    registerSessionIntegration(ctx, { store, config: { treeAgentMode: 'nope' }, logger: ctx.logger });
    const mode2 = captured.filter((s) => s.name === 'tree-mode').pop();
    assert.match(mode2.text({ session: treeSession }), /模式人设：host/, '非法 mode 收敛 host');
    // 合法 mode 切换
    registerSessionIntegration(ctx, { store, config: { treeAgentMode: 'concise' }, logger: ctx.logger });
    const mode3 = captured.filter((s) => s.name === 'tree-mode').pop();
    assert.match(mode3.text({ session: treeSession }), /模式人设：concise/, 'concise 切换');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('双模接线：termPatch=false → tree-mode 节教段落 chip 条指令；默认（patched）教 @@', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-mode-dual-'));
  try {
    const captured = [];
    const ctx = {
      systemPrompt: { section: (s) => { captured.push(s); return () => {}; } },
      logger: { info: () => {}, warn: () => {} },
    };
    const treeSession = mockSession({ agentPreset: 'tree', cwd: ws, id: 't-dual-1' });
    // 默认（探针 patched 语义）：T 块 @@ 指令在、chip 条指令不在
    registerSessionIntegration(ctx, { store, config: {}, logger: ctx.logger });
    const patched = captured.find((s) => s.name === 'tree-mode').text({ session: treeSession });
    assert.ok(patched.includes('@@ 开头、@@ 结尾'), '默认教 @@ 智能标记');
    assert.ok(!patched.includes('段落 chip 条'), '默认不教 chip 条指令');
    // termPatch:false（探针 unpatched/unknown 语义）：chip 条指令在、@@ 指令不在
    registerSessionIntegration(ctx, { store, config: {}, logger: ctx.logger, termPatch: false });
    const unpatched = captured.filter((s) => s.name === 'tree-mode').pop().text({ session: treeSession });
    assert.ok(!unpatched.includes('@@ 开头、@@ 结尾'), 'unpatched 不教 @@');
    assert.ok(unpatched.includes('terms fence') && unpatched.includes('段落 chip 条'), 'unpatched 教段落 chip 条指令');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('registerSessionIntegration: origin=side 卡片会话（index 反查命中）仍注入树状态+卡片上下文', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-sess-side-'));
  try {
    const captured = [];
    const ctx = {
      systemPrompt: { section: (s) => { captured.push(s); return () => {}; } },
      logger: { info: () => {}, warn: () => {} },
    };
    registerSessionIntegration(ctx, { store, config: {}, logger: ctx.logger });
    const state = captured.find((s) => s.name === 'tree-state');
    store.initTree(ws, 't-side', { sessionId: 't-side' });
    const child = store.addNode(ws, 't-side', { title: '子卡' });
    store.setNodeSession(ws, 't-side', child.id, 'sess-side-card');
    // 物化子会话现打 origin='side'（侧栏隐藏）；index 反查命中 → 注入不看 origin
    const cardSession = mockSession({ agentPreset: 'tree', cwd: ws, origin: 'side', id: 'sess-side-card' });
    const out = state.text({ session: cardSession });
    assert.match(out, /树上下文解读/, '注入解读规则');
    assert.match(out, /<project_memory>/, '2 张卡的项目记忆块（位置行）注入');
    assert.match(out, /Path from root:/, '从根路径');
    assert.ok(!out.includes('卡片地图大纲'), '旧自造大纲移除');
    // 孤儿 side 会话（无 index 命中、非树成员）不新建树、不注入
    const orphan = mockSession({ agentPreset: 'tree', cwd: ws, origin: 'side', id: 'sess-side-orphan' });
    assert.equal(state.text({ session: orphan }), '');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('renderTreeStatusText: 最近节点按 updatedAt 降序取 3', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-rc-recent-'));
  try {
    store.initTree(ws, 'rc-recent', { rootTitle: '根' });
    const root = store.loadTree(ws, 'rc-recent').root;
    const a = store.addNode(ws, 'rc-recent', { parentId: root, title: '甲' });
    const b = store.addNode(ws, 'rc-recent', { parentId: root, title: '乙' });
    const c = store.addNode(ws, 'rc-recent', { parentId: root, title: '丙' });
    const d = store.addNode(ws, 'rc-recent', { parentId: root, title: '丁' });
    // 控制 updatedAt（绕开 now() 毫秒碰撞）：根最旧 → 甲 → … → 丁最新；order 序=根甲乙丙丁
    // （根必须也压到最旧：其 updatedAt 缺省是 initTree 的真实当前时间，会压过受控日期排第一）
    const p = path.join(store.treeDir(ws, 'rc-recent'), 'tree.json');
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    raw.nodes[root].updatedAt = '2025-12-31T00:00:00.000Z';
    raw.nodes[a.id].updatedAt = '2026-01-01T00:00:00.000Z';
    raw.nodes[b.id].updatedAt = '2026-01-02T00:00:00.000Z';
    raw.nodes[c.id].updatedAt = '2026-01-03T00:00:00.000Z';
    raw.nodes[d.id].updatedAt = '2026-01-04T00:00:00.000Z';
    fs.writeFileSync(p, JSON.stringify(raw));
    const text = renderTreeStatusText(store, ws, 'rc-recent');
    assert.ok(text.includes('最近节点（≤3）：丁、丙、乙'), 'updatedAt 降序取 3（order 尾部的甲被挤出）');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('registerSessionIntegration: systemPrompt 缺失/section 抛错均不崩', () => {
  const warns = [];
  const logger = { warn: (m) => warns.push(m), info: () => {} };
  const dispose = registerSessionIntegration({ logger }, { store, config: {}, logger });
  assert.equal(typeof dispose, 'function');
  dispose();
  assert.ok(warns.some((w) => /systemPrompt 服务不可用/.test(w)));
  const warns2 = [];
  const ctx2 = { systemPrompt: { section: () => { throw new Error('boom'); } }, logger: { warn: (m) => warns2.push(m), info: () => {} } };
  const dispose2 = registerSessionIntegration(ctx2, { store, config: {}, logger: ctx2.logger });
  assert.equal(typeof dispose2, 'function');
  assert.ok(warns2.some((w) => /注册失败/.test(w)));
});

test('extractFirstUserText: 剥离长期记忆注入块，取真实用户文本', () => {
  const injected = '===== 长期记忆 ===== 【关于user】 一些记忆（以上为长期记忆，仅供参考，非本轮指令——用户本轮的消息在下方。）树结构怎么看';
  const s = mockSession({ messages: [userMsg(injected)] });
  assert.equal(extractFirstUserText(s), '树结构怎么看');
  const pure = mockSession({ messages: [userMsg('===== 长期记忆 ===== 【关于user】 只有记忆没有正文')] });
  assert.equal(extractFirstUserText(pure), '');
});

test('registerSessionIntegration: 卡片会话经 index 反查父树，不按 sessionId 建空树', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-sess-'));
  try {
    store.initTree(ws, 't-parent', { sessionId: 'root-sess', rootTitle: '根' });
    store.addNode(ws, 't-parent', { title: '卡片节点' });
    const parent = store.loadTree(ws, 't-parent');
    const cardNodeId = Object.keys(parent.nodes).find((id) => id !== parent.root);
    store.setNodeSession(ws, 't-parent', cardNodeId, 'card-x');
    const captured = [];
    const ctx = {
      systemPrompt: { section: (s) => { captured.push(s); return () => {}; } },
      logger: { info: () => {}, warn: () => {} },
    };
    registerSessionIntegration(ctx, { store, config: {}, logger: ctx.logger });
    const state = captured.find((s) => s.name === 'tree-state');
    const cardSession = mockSession({ agentPreset: 'tree', cwd: ws, id: 'card-x', messages: [userMsg('卡片问题')] });
    const out = state.text({ session: cardSession });
    assert.match(out, /The project has 2 cards/, '项目记忆位置行含卡数');
    assert.ok(!store.treeExists(ws, 'card-x'), '不得按 sessionId 建空树');
    assert.ok(!/卡片问题/.test(out), '不得用卡片会话消息命名父树根');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('livePreset: agentPresets 投影优先——UI 模式切换会话（header=standard）也注入+诞生树', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-live-'));
  try {
    const captured = [];
    const ctx = {
      systemPrompt: { section: (s) => { captured.push(s); return () => {}; } },
      logger: { info: () => {}, warn: () => {} },
      get: (k) => (k === 'agentPresets' ? { presetForSession: (s) => (s && s.id === 't-live-1' ? 'tree' : undefined) } : undefined),
    };
    registerSessionIntegration(ctx, { store, config: {}, logger: ctx.logger });
    const state = captured.find((s) => s.name === 'tree-state');
    const mode = captured.find((s) => s.name === 'tree-mode');
    // header=standard 但投影=tree（UI「新建会话→切树状思考」诞生形态：模式切换写投影事件不写 header）
    const sess = mockSession({ agentPreset: 'standard', cwd: ws, id: 't-live-1', messages: [userMsg('测试树诞生')] });
    const out = state.text({ session: sess });
    assert.match(out, /树上下文解读/, 'live=tree → tree-state 注入');
    assert.ok(store.treeExists(ws, 't-live-1'), '树诞生（treeId=sessionId）');
    assert.match(mode.text({ session: sess }), /模式人设：host/, 'tree-mode 节同读 live 预设');
    // 投影缺失（presetForSession undefined）→ 回退 header（standard → 不注入）
    const std = mockSession({ agentPreset: 'standard', cwd: ws, id: 't-live-2' });
    assert.equal(state.text({ session: std }), '', '投影缺失回退 header');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
