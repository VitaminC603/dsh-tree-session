// 数据模型升级单测：关系字段、归一化迁移、会话索引、管理操作
// 运行：node --test test/store-meta.test.mjs（或 node --test test/）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-meta-'));
}

test('initTree: 根节点带关系字段且 sessionId=树会话', () => {
  const ws = tmp();
  try {
    const t = store.initTree(ws, 't-meta', { sessionId: 't-meta', rootTitle: '根' });
    const root = t.nodes[t.root];
    assert.equal(root.position, null);
    assert.equal(root.brightness, 1);
    assert.equal(root.isFavorite, false);
    assert.equal(root.isUnread, false);
    assert.equal(root.sessionId, 't-meta');
    assert.ok(root.updatedAt);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('addNode 新节点默认 isUnread=true（三条创建路默认 true）；根节点保持 false（入口非新卡）', () => {
  const ws = tmp();
  try {
    const t = store.initTree(ws, 't-unread', { sessionId: 't-unread', rootTitle: '根' });
    assert.equal(t.nodes[t.root].isUnread, false, '根=树入口会话非新卡');
    const n = store.addNode(ws, 't-unread', { title: '新卡' });
    assert.equal(n.isUnread, true, '新节点默认未读');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('normalizeTree: 旧版 tree.json 读时补默认值（非破坏迁移），写回后落盘', () => {
  const ws = tmp();
  try {
    // 构造无关系字段的 tree.json（向后兼容路径）
    const dir = store.treeDir(ws, 't-old');
    fs.mkdirSync(path.join(dir, 'nodes'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tree.json'), JSON.stringify({
      treeId: 't-old', sessionId: 't-old', title: '旧树', createdAt: 'x', updatedAt: 'y',
      root: 'aaaaaaaa', activeNodeId: 'aaaaaaaa',
      nodes: { aaaaaaaa: { id: 'aaaaaaaa', parentId: null, title: '旧根', depth: 0, kind: 'root', createdAt: 'x', summary: '' } },
      order: ['aaaaaaaa'],
    }), 'utf8');
    const t = store.loadTree(ws, 't-old');
    const n = t.nodes.aaaaaaaa;
    assert.equal(n.position, null);
    assert.equal(n.brightness, 1);
    assert.equal(n.isFavorite, false);
    assert.equal(n.isUnread, false);
    assert.equal(n.sessionId, null, '旧节点无 sessionId → null（不臆造）');
    assert.equal(n.updatedAt, 'x', 'updatedAt 回退 createdAt');
    // 任意写操作后新字段落盘
    store.renameNode(ws, 't-old', 'aaaaaaaa', '新根');
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'tree.json'), 'utf8'));
    assert.equal(raw.nodes.aaaaaaaa.brightness, 1);
    assert.ok('isFavorite' in raw.nodes.aaaaaaaa);
    assert.ok('position' in raw.nodes.aaaaaaaa);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('updateNode: 白名单字段更新 + 非法值回退 + 非白名单忽略', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-upd', { sessionId: 't-upd' });
    const a = store.addNode(ws, 't-upd', { title: 'A' });
    const n = store.updateNode(ws, 't-upd', a.id, {
      title: '  新标题  ', summary: '摘要', position: { x: 10.5, y: -20 },
      brightness: 0.5, isFavorite: true, isUnread: 1, kind: 'note',
    });
    assert.equal(n.title, '新标题');
    assert.deepEqual(n.position, { x: 10.5, y: -20 });
    assert.equal(n.brightness, 0.5);
    assert.equal(n.isFavorite, true);
    assert.equal(n.isUnread, true);
    assert.equal(n.kind, 'note');
    // 非法值回退
    const n2 = store.updateNode(ws, 't-upd', a.id, { position: { x: 'a', y: 2 }, brightness: 99 });
    assert.equal(n2.position, null, '非法 position → null');
    assert.equal(n2.brightness, 1, '越界 brightness → 1');
    // 非白名单字段忽略
    const n3 = store.updateNode(ws, 't-upd', a.id, { evil: '<script>' });
    assert.ok(!('evil' in n3));
    // 不存在节点抛错
    assert.throws(() => store.updateNode(ws, 't-upd', 'nosuch', { title: 'x' }), /节点不存在/);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('会话索引：index/反查/改绑/清除', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-idx', { sessionId: 't-idx' });
    const a = store.addNode(ws, 't-idx', { title: 'A' });
    store.setNodeSession(ws, 't-idx', a.id, 'session-card-1');
    assert.equal(store.resolveTreeForSession(ws, 'session-card-1'), 't-idx');
    const idx = store.loadIndex(ws);
    assert.equal(idx.bySession['session-card-1'].treeId, 't-idx');
    assert.equal(idx.bySession['session-card-1'].nodeId, a.id);
    // 改绑 → 旧索引清除
    store.setNodeSession(ws, 't-idx', a.id, 'session-card-2');
    assert.equal(store.resolveTreeForSession(ws, 'session-card-1'), null);
    assert.equal(store.resolveTreeForSession(ws, 'session-card-2'), 't-idx');
    // 清除 → 索引移除
    store.setNodeSession(ws, 't-idx', a.id, null);
    assert.equal(store.resolveTreeForSession(ws, 'session-card-2'), null);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// （死端点清理）：setNodePositions 已删——位置写入改测 updateNode 的 position 补丁路径。
test('updateNode position 补丁：合法坐标写入 + 非法坐标置 null（原 setNodePositions 语义收敛）', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-pos', { sessionId: 't-pos' });
    const a = store.addNode(ws, 't-pos', { title: 'A' });
    store.updateNode(ws, 't-pos', a.id, { position: { x: 1, y: 2 } });
    assert.deepEqual(store.getNode(ws, 't-pos', a.id).position, { x: 1, y: 2 });
    store.updateNode(ws, 't-pos', a.id, { position: { x: 'bad' } });
    assert.equal(store.getNode(ws, 't-pos', a.id).position, null, '非法坐标置 null');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('deleteNode：级联后代 + 活跃节点回退 + 索引清理 + 根节点保护', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-del', { sessionId: 't-del' });
    const a = store.addNode(ws, 't-del', { title: 'A' });
    const b = store.addNode(ws, 't-del', { title: 'B', parentId: a.id });
    store.setNodeSession(ws, 't-del', a.id, 'session-del-a');
    const res = store.deleteNode(ws, 't-del', a.id);
    assert.deepEqual(res.removed.slice().sort(), [a.id, b.id].sort());
    const t = store.loadTree(ws, 't-del');
    assert.ok(!t.nodes[a.id] && !t.nodes[b.id]);
    assert.equal(t.activeNodeId, t.root, '活跃节点被删 → 回退根');
    assert.equal(store.resolveTreeForSession(ws, 'session-del-a'), null, '级联清理索引');
    assert.ok(!fs.existsSync(path.join(store.treeDir(ws, 't-del'), 'nodes', a.id + '.md')), '正文文件删除');
    assert.throws(() => store.deleteNode(ws, 't-del', t.root), /根节点不可删除/);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// 删除回退四路规则：
// 活跃节点在被删集内 → 按被删节点 branchingSourceId → parallelSourceId →
// summarySourceId → parentId 取第一个仍存在且不在被删集的节点；全缺 → null。
test('deleteNode 活跃节点回退四路规则：四路链 + 跳过无效引用 + 全缺 null', () => {
  // ① 删活跃子卡 → 回退 parentId（root）
  const ws1 = tmp();
  try {
    store.initTree(ws1, 't-fb1', { sessionId: 't-fb1' });
    const root = store.loadTree(ws1, 't-fb1').root;
    const c = store.addNode(ws1, 't-fb1', { title: '子卡' }); // 缺省挂活跃(root)；active=c
    assert.equal(store.loadTree(ws1, 't-fb1').activeNodeId, c.id);
    store.deleteNode(ws1, 't-fb1', c.id);
    assert.equal(store.loadTree(ws1, 't-fb1').activeNodeId, root, '① 删活跃子卡 → 回退 parentId(root)');
  } finally { fs.rmSync(ws1, { recursive: true, force: true }); }

  // ② 删活跃分支卡（源存在且非 root）→ 取 branchingSourceId（旧逻辑 parentId=null 会回退 root）
  const ws2 = tmp();
  try {
    store.initTree(ws2, 't-fb2', { sessionId: 't-fb2' });
    const t0 = store.loadTree(ws2, 't-fb2');
    const src = store.addNode(ws2, 't-fb2', { parentId: t0.root, title: '源卡' });
    const br = store.addNode(ws2, 't-fb2', { parentId: null, depth: src.depth, branchingSourceId: src.id, title: '分支卡' });
    assert.equal(store.loadTree(ws2, 't-fb2').activeNodeId, br.id);
    store.deleteNode(ws2, 't-fb2', br.id);
    assert.equal(store.loadTree(ws2, 't-fb2').activeNodeId, src.id, '② 删活跃分支卡 → 回退 branchingSourceId（非 root）');
  } finally { fs.rmSync(ws2, { recursive: true, force: true }); }

  // ③ 发散/总结同链：parallelSourceId / summarySourceId
  const ws3 = tmp();
  try {
    store.initTree(ws3, 't-fb3', { sessionId: 't-fb3' });
    const t0 = store.loadTree(ws3, 't-fb3');
    const s1 = store.addNode(ws3, 't-fb3', { parentId: t0.root, title: '发散源' });
    const s2 = store.addNode(ws3, 't-fb3', { parentId: t0.root, title: '总结源' });
    store.addNode(ws3, 't-fb3', { parentId: null, depth: s1.depth, parallelSourceId: s1.id, title: '发散卡' });
    store.addNode(ws3, 't-fb3', { parentId: null, depth: s2.depth, summarySourceId: s2.id, title: '总结卡' }); // active=总结卡
    const d = store.loadTree(ws3, 't-fb3');
    const divergentId = d.order.find((id) => d.nodes[id].parallelSourceId === s1.id);
    store.deleteNode(ws3, 't-fb3', store.loadTree(ws3, 't-fb3').activeNodeId); // 删活跃总结卡
    assert.equal(store.loadTree(ws3, 't-fb3').activeNodeId, s2.id, '③a 删活跃总结卡 → 回退 summarySourceId');
    store.setActiveNode(ws3, 't-fb3', divergentId); // 活跃切回发散卡
    store.deleteNode(ws3, 't-fb3', divergentId);
    assert.equal(store.loadTree(ws3, 't-fb3').activeNodeId, s1.id, '③b 删活跃发散卡 → 回退 parallelSourceId');
  } finally { fs.rmSync(ws3, { recursive: true, force: true }); }

  // ④ 四路全缺 → null（不强行回退 root）
  const ws4 = tmp();
  try {
    store.initTree(ws4, 't-fb4', { sessionId: 't-fb4' });
    const orphan = store.addNode(ws4, 't-fb4', { parentId: null, title: '无源关系节点' }); // active=orphan；四路全缺
    store.deleteNode(ws4, 't-fb4', orphan.id);
    assert.equal(store.loadTree(ws4, 't-fb4').activeNodeId, null, '④ 四路全缺 → activeNodeId=null');
  } finally { fs.rmSync(ws4, { recursive: true, force: true }); }

  // ⑤ 回退链跳过无效引用：悬挂源（节点不存在）跳过 → 取下一路 summarySourceId
  const ws5 = tmp();
  try {
    store.initTree(ws5, 't-fb5', { sessionId: 't-fb5' });
    const t0 = store.loadTree(ws5, 't-fb5');
    const s2 = store.addNode(ws5, 't-fb5', { parentId: t0.root, title: '总结源' });
    store.addNode(ws5, 't-fb5', { parentId: null, depth: s2.depth, parallelSourceId: 'deadbeef', summarySourceId: s2.id, title: '悬挂源节点' });
    store.deleteNode(ws5, 't-fb5', store.loadTree(ws5, 't-fb5').activeNodeId);
    assert.equal(store.loadTree(ws5, 't-fb5').activeNodeId, s2.id, '⑤ 悬挂源跳过 → 回退 summarySourceId');
  } finally { fs.rmSync(ws5, { recursive: true, force: true }); }

  // ⑥ 删非活跃节点 → 活跃指针不动（守卫回归）
  const ws6 = tmp();
  try {
    store.initTree(ws6, 't-fb6', { sessionId: 't-fb6' });
    const root = store.loadTree(ws6, 't-fb6').root;
    const c = store.addNode(ws6, 't-fb6', { title: 'C' }); // active=c
    const other = store.addNode(ws6, 't-fb6', { parentId: root, title: '其他' }); // active=other
    store.deleteNode(ws6, 't-fb6', c.id); // 删非活跃节点
    assert.equal(store.loadTree(ws6, 't-fb6').activeNodeId, other.id, '⑥ 删非活跃节点 → 活跃指针不变');
  } finally { fs.rmSync(ws6, { recursive: true, force: true }); }

  // ⑦ 链优先级：branchingSourceId 与 parallelSourceId 同在 → 先取 branchingSourceId
  const ws7 = tmp();
  try {
    store.initTree(ws7, 't-fb7', { sessionId: 't-fb7' });
    const t0 = store.loadTree(ws7, 't-fb7');
    const bSrc = store.addNode(ws7, 't-fb7', { parentId: t0.root, title: '分支源' });
    const pSrc = store.addNode(ws7, 't-fb7', { parentId: t0.root, title: '发散源' });
    const x = store.addNode(ws7, 't-fb7', { parentId: null, depth: bSrc.depth, branchingSourceId: bSrc.id, parallelSourceId: pSrc.id, title: '双源节点' });
    store.deleteNode(ws7, 't-fb7', x.id);
    assert.equal(store.loadTree(ws7, 't-fb7').activeNodeId, bSrc.id, '⑦ branchingSourceId 优先于 parallelSourceId');
  } finally { fs.rmSync(ws7, { recursive: true, force: true }); }
});

test('listTreesInWorkspace：列多树、跳过 _global、空工作区返回 []', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-l1', { title: '树1' });
    store.initTree(ws, 't-l2', { title: '树2' });
    store.summarizeGlobal(ws, { name: 'g1', content: 'x' });
    const list = store.listTreesInWorkspace(ws);
    assert.equal(list.length, 2, '_global 不计入');
    assert.deepEqual(list.map((t) => t.treeId).sort(), ['t-l1', 't-l2']);
    assert.ok(list.every((t) => t.nodeCount >= 1));
    assert.ok(list.every((t) => typeof t.updatedAt === 'string'));
    const ws2 = tmp();
    try {
      assert.deepEqual(store.listTreesInWorkspace(ws2), []);
    } finally { fs.rmSync(ws2, { recursive: true, force: true }); }
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('treeStructure：带 sessionId（根卡片跳转用）', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-struct', { sessionId: 'sess-root-x' });
    const st = store.treeStructure(ws, 't-struct');
    assert.equal(st.sessionId, 'sess-root-x');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// ---- 选区去重跳卡（sourceInfo dedup）----

test('normalizeSourceText：whitespace 压缩 + 截断 600（选区去重口径）', () => {
  assert.equal(store.normalizeSourceText('  你好\n\t世界  '), '你好 世界');
  const long = 'x'.repeat(700);
  assert.equal(store.normalizeSourceText(long).length, 600, '截断 600 字');
  assert.equal(store.normalizeSourceText(null), '');
  assert.equal(store.normalizeSourceText(undefined), '');
});

test('sourceInfoMatch：parentCardId+parentMessageId+归一化 sourceText；whitespace 差异命中', () => {
  const base = { parentCardId: 'c1', parentMessageId: 'm9', sourceText: '量子纠缠 是叠加态' };
  assert.ok(store.sourceInfoMatch(base, { ...base, sourceText: '量子纠缠  是叠加态 ' }), 'whitespace 差异命中（连续空白折叠+尾空白去除）');
  assert.ok(!store.sourceInfoMatch(base, { ...base, parentMessageId: 'm10' }), 'parentMessageId 不同不命中');
  assert.ok(!store.sourceInfoMatch(base, { ...base, parentCardId: 'c2' }), 'parentCardId 不同不命中');
  assert.ok(!store.sourceInfoMatch(base, { ...base, sourceText: '完全不同的选区' }), 'sourceText 不同不命中');
  assert.ok(!store.sourceInfoMatch(base, { parentCardId: 'c1', parentMessageId: 'm9', sourceText: '' }), '空 sourceText 不命中');
  assert.ok(!store.sourceInfoMatch(base, null), 'null 安全');
  // sourceBlockText 不参与匹配
  assert.ok(store.sourceInfoMatch(
    { ...base, sourceBlockText: '块A' },
    { ...base, sourceBlockText: '块B完全不同' },
  ), 'sourceBlockText 差异不影响命中');
  // 600 截断口径：前 600 字相同、尾部不同 → 命中（归一化后一致）
  const t600 = 'y'.repeat(600);
  assert.ok(store.sourceInfoMatch(
    { ...base, sourceText: t600 + '尾部甲' },
    { ...base, sourceText: t600 + '尾部乙完全不同' },
  ), '截断 600 后一致即命中');
});

test('findSourceInfoMatch：本树命中/跨树不去重/树不存在 null', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-xa', { title: '树A' });
    store.initTree(ws, 't-xb', { title: '树B' });
    const rootA = store.loadTree(ws, 't-xa').root;
    const rootB = store.loadTree(ws, 't-xb').root;
    const si = { parentCardId: rootA, parentMessageId: 'm1', sourceText: '选区文本甲' };
    // 未创建前无命中
    assert.equal(store.findSourceInfoMatch(ws, 't-xa', si), null);
    // 带 sourceInfo 创建 → 命中（whitespace 差异）
    const n = store.addNode(ws, 't-xa', { parentId: rootA, title: '选区卡', sourceInfo: si });
    const hit = store.findSourceInfoMatch(ws, 't-xa', { ...si, sourceText: '选区文本甲 ' });
    assert.ok(hit && hit.id === n.id, '同树命中既有卡');
    // 跨树不去重：同 sourceInfo 在树 B 查 → 无命中
    assert.equal(store.findSourceInfoMatch(ws, 't-xb', { ...si, parentCardId: rootB }), null);
    // 树不存在 → null 不抛
    assert.equal(store.findSourceInfoMatch(ws, 't-x-nope', si), null);
    // sourceInfo 缺省 → null
    assert.equal(store.findSourceInfoMatch(ws, 't-xa', null), null);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// titleManual 显式参数化——updateNode patch.manual /
// renameNode opts.manual；消灭「updateNode 隐含置 manual vs renameNode 不置」双路径语义。
test('titleManual 显式参数：updateNode manual:true 置 / 仅 title 不置；renameNode opts.manual 同语义', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-manual', {});
    const root = store.loadTree(ws, 't-manual').root;
    const a = store.addNode(ws, 't-manual', { parentId: root, title: 'A' });
    // updateNode title patch 无 manual → 不置 manual（AI 自动标题路径可继续升级默认标题）
    store.updateNode(ws, 't-manual', a.id, { title: 'A2' });
    assert.ok(!store.getNode(ws, 't-manual', a.id).titleManual, '仅 title patch 不置 manual');
    // 显式 manual:true → 置 manual（手动命名门：自动标题不再覆盖）
    store.updateNode(ws, 't-manual', a.id, { title: 'A3', manual: true });
    assert.equal(store.getNode(ws, 't-manual', a.id).titleManual, true, 'manual:true 置 manual');
    assert.equal(store.getNode(ws, 't-manual', a.id).title, 'A3');
    // manual:false/缺省不清除已置 manual（清除会让自动标题覆盖手动命名）
    store.updateNode(ws, 't-manual', a.id, { title: 'A4', manual: false });
    assert.equal(store.getNode(ws, 't-manual', a.id).titleManual, true, 'manual:false 不清除');
    // renameNode 默认（自动路径：AI 标题/根自动命名）→ 不置 manual
    const b = store.addNode(ws, 't-manual', { parentId: root, title: 'B' });
    store.renameNode(ws, 't-manual', b.id, 'B2');
    assert.ok(!store.getNode(ws, 't-manual', b.id).titleManual, 'renameNode 默认不置 manual（自动路径）');
    // renameNode opts.manual:true → 置 manual（与 updateNode 统一语义）
    store.renameNode(ws, 't-manual', b.id, 'B3', { manual: true });
    assert.equal(store.getNode(ws, 't-manual', b.id).titleManual, true, 'renameNode manual:true 置 manual');
    assert.equal(store.getNode(ws, 't-manual', b.id).title, 'B3');
    // manual 非落盘字段：patch.manual 不进 PATCHABLE_FIELDS 循环（node 无 manual 字段残留）
    assert.ok(!('manual' in store.getNode(ws, 't-manual', b.id)), 'manual 是动作参数非落盘字段');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
