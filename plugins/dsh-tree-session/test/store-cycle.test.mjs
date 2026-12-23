// 环安全单测：
// ① collectClosure 唯一闭包（seen 防环）——环下 deleteNode 正常返回（否则 OOM exit 134）；
// ② updateNode/addNode 写入侧拒绝成环重挂（自引用/后代回指抛错）；
// ③ normalizeTopology 环检测自愈（断回指边 + healedReason）；：
//    loadTree 读纯化——自愈只在内存视图，持久化走显式 repairTree（本文件迁移落盘断言）。
// 环的构造：updateNode 已拒绝成环 → 测试直接写 tree.json 造存量损坏数据（heal 的输入形态）。
// 关系源字段（parallel/branching/summarySourceId）环校验
// 与 parentId 同口径（写入侧拒绝，不再只靠读时 healCycles 断环）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-cyc-'));
}

// 直接写 tree.json 造环（绕过写入侧校验——模拟存量损坏数据/历史版本遗留）。
function forceTreeJson(ws, treeId, mutate) {
  const p = path.join(store.treeDir(ws, treeId), 'tree.json');
  const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  mutate(raw);
  fs.writeFileSync(p, JSON.stringify(raw, null, 2), 'utf8');
}

test('collectClosure：带 seen 防环——环下返回有限闭包（旧 deleteNode 无 seen 版 OOM）', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-c1', {});
    const tree = store.loadTree(ws, 't-c1');
    const a = store.addNode(ws, 't-c1', { parentId: tree.root, title: 'A' });
    const b = store.addNode(ws, 't-c1', { parentId: a.id, title: 'B' });
    // 造环：A.parent=B（B.parent=A 已是）→ A↔B 闭环
    forceTreeJson(ws, 't-c1', (raw) => { raw.nodes[a.id].parentId = b.id; });
    const t2 = store.loadTree(ws, 't-c1'); // loadTree 触发 healCycles 自愈
    // 自愈后无环：任一节点闭包有限且含自身
    for (const id of Object.keys(t2.nodes)) {
      const cl = store.collectClosure(t2, id);
      assert.ok(Array.isArray(cl) && cl.length > 0 && cl.includes(id), `闭包有限含自身 ${id}`);
      assert.equal(new Set(cl).size, cl.length, `闭包无重复 ${id}`);
    }
    // collectDeleteScope 环下正常返回（seen 防环——此处验证统一实现）
    const scope = store.collectDeleteScope(ws, 't-c1', a.id);
    assert.ok(scope.removed.includes(a.id));
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('环下 deleteNode 正常返回（探针场景：A↔B 环删 A 不再 OOM/死循环）', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-c2', {});
    const tree = store.loadTree(ws, 't-c2');
    const a = store.addNode(ws, 't-c2', { parentId: tree.root, title: 'A' });
    const b = store.addNode(ws, 't-c2', { parentId: a.id, title: 'B' });
    forceTreeJson(ws, 't-c2', (raw) => { raw.nodes[a.id].parentId = b.id; });
    // 直接调 deleteNode（不先 loadTree 自愈）——闭包走 collectClosure（seen）必返回
    const res = store.deleteNode(ws, 't-c2', a.id);
    assert.ok(res.removed.includes(a.id), '被删节点在闭包内');
    const after = store.loadTree(ws, 't-c2');
    assert.ok(!after.nodes[a.id], 'A 已删');
    assert.ok(after && after.nodes, '树仍可加载（未挂死/未损坏）');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('updateNode 拒绝成环重挂：自引用抛错 / 指向自己后代抛错', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-c3', {});
    const tree = store.loadTree(ws, 't-c3');
    const a = store.addNode(ws, 't-c3', { parentId: tree.root, title: 'A' });
    const b = store.addNode(ws, 't-c3', { parentId: a.id, title: 'B' });
    // 自引用
    assert.throws(() => store.updateNode(ws, 't-c3', a.id, { parentId: a.id }), /成环/, '自引用拒绝');
    // 后代回指：A.parent=B（B 是 A 的后代）→ 成环
    assert.throws(() => store.updateNode(ws, 't-c3', a.id, { parentId: b.id }), /成环/, '后代回指拒绝');
    // 关系字段回指同样拒绝（B.parallelSourceId=A 时把 A.parentId=B 也成环）
    store.updateNode(ws, 't-c3', b.id, { parallelSourceId: a.id });
    assert.throws(() => store.updateNode(ws, 't-c3', a.id, { parentId: b.id }), /成环/, '跨关系字段成环拒绝');
    // 合法重挂不受影响：C 挂 A 下后改挂 root
    const c = store.addNode(ws, 't-c3', { parentId: a.id, title: 'C' });
    assert.equal(store.updateNode(ws, 't-c3', c.id, { parentId: tree.root }).parentId, tree.root, '合法重挂放行');
    // 悬空父：维持旧行为（忽略该字段，不抛错）
    assert.doesNotThrow(() => store.updateNode(ws, 't-c3', a.id, { parentId: 'deadbeef' }), '悬空父忽略不抛');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('wouldCreateCycle：自引用/后代=true；兄弟/祖先=false', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-c4', {});
    const a = store.addNode(ws, 't-c4', { parentId: store.loadTree(ws, 't-c4').root, title: 'A' });
    const b = store.addNode(ws, 't-c4', { parentId: a.id, title: 'B' });
    const c = store.addNode(ws, 't-c4', { parentId: store.loadTree(ws, 't-c4').root, title: 'C' });
    // 重建于全部节点之后（持有旧 tree 引用会摸不到新节点）
    const tree = store.loadTree(ws, 't-c4');
    assert.equal(store.wouldCreateCycle(tree, a.id, a.id), true, '自引用');
    assert.equal(store.wouldCreateCycle(tree, a.id, b.id), true, '指向后代 B');
    assert.equal(store.wouldCreateCycle(tree, a.id, c.id), false, '兄弟 C 不成环');
    assert.equal(store.wouldCreateCycle(tree, a.id, tree.root), false, '指向祖先不成环');
    assert.equal(store.wouldCreateCycle(tree, a.id, null), false, 'null 父不成环');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('normalizeTopology 环检测自愈：断回指边 + healedReason + 落盘持久 + 幂等', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-c5', {});
    const tree = store.loadTree(ws, 't-c5');
    const a = store.addNode(ws, 't-c5', { parentId: tree.root, title: 'A' });
    const b = store.addNode(ws, 't-c5', { parentId: a.id, title: 'B' });
    // 造 3-环：root→A→B→root（A.parent=B, B.parent=root 已是, 再 C... 用 A↔B + 自引用混合）
    forceTreeJson(ws, 't-c5', (raw) => {
      raw.nodes[a.id].parentId = b.id;   // A.parent=B（B.parent=A → 2-环）
      raw.nodes[b.id].parallelSourceId = a.id; // 跨字段环素材
    });
    const t2 = store.loadTree(ws, 't-c5'); // 触发自愈（内存视图——读纯化）
    // 自愈后：无环（任一节点闭包有限）+ 至少一个节点带 healedReason
    const healed = Object.values(t2.nodes).filter((n) => n.healedReason);
    assert.ok(healed.length >= 1, '至少一个节点记 healedReason');
    assert.ok(healed.some((n) => /cycle-cut|self-ref/.test(n.healedReason)), 'healedReason 形态正确');
    // 迁移：loadTree 读纯化——自愈不落盘（盘上保持损坏态）；持久化走显式 repairTree
    const p = path.join(store.treeDir(ws, 't-c5'), 'tree.json');
    const disk0 = JSON.parse(fs.readFileSync(p, 'utf8'));
    assert.ok(!Object.values(disk0.nodes).some((n) => n.healedReason), 'loadTree 不写回：盘上无 healedReason');
    assert.equal(store.repairTree(ws, 't-c5'), true, 'repairTree 显式持久化');
    const disk = JSON.parse(fs.readFileSync(p, 'utf8'));
    const healedOnDisk = Object.values(disk.nodes).filter((n) => n.healedReason);
    assert.ok(healedOnDisk.length >= 1, 'healedReason 已落盘（repairTree）');
    // 幂等：再 load 不再变更（无新 healed）；持久化后 repairTree no-op
    const t3 = store.loadTree(ws, 't-c5');
    assert.deepEqual(
      Object.values(t3.nodes).filter((n) => n.healedReason).map((n) => n.healedReason).sort(),
      healed.map((n) => n.healedReason).sort(),
      '自愈幂等',
    );
    assert.equal(store.repairTree(ws, 't-c5'), false, '持久化后 repairTree no-op');
    // 自愈后 deleteNode 正常
    const res = store.deleteNode(ws, 't-c5', a.id);
    assert.ok(res.removed.includes(a.id));
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('addNode 成环防御：新节点无后代 → wouldCreateCycle 守卫恒放行（成环入口在 updateNode 重挂，已测）', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-c6', {});
    const root = store.loadTree(ws, 't-c6').root;
    const tree = store.loadTree(ws, 't-c6');
    // addNodeToTree 的自引用/悬空父按既有语义回退 activeNodeId（历史行为保持）；
    // 成环拒绝的真实入口是 updateNode 的 parentId 重挂（上一测试已覆盖）+ 本守卫防御性存在。
    const n = store.addNodeToTree(tree, { id: 'aabbccdd', parentId: 'aabbccdd' });
    assert.equal(n.parentId, root, '自引用回退 activeNodeId（历史语义）');
    assert.equal(store.wouldCreateCycle(tree, n.id, root), false, '新节点对祖先不成环');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// ---- ：关系源字段环校验 ----
// updateNode 的 wouldCreateCycle 若只覆盖 parentId 分支；RELATION_SOURCE_FIELDS
//（parallel/branching/summarySourceId）走通用分支只校验类型——patch parallelSourceId=
// <自己的后代> 即静默成环（下游 healCycles 下次读才断，拓扑语义被悄悄改写）。
// 现与 parentId 同口径写入侧拒绝；addNodeToTree 对 opts 关系源字段同样校验。

test('updateNode 关系源字段成环拒绝：parallel/branching/summary 三字段 + 自引用 + 跨字段闭合', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-r202', {});
    const tree = store.loadTree(ws, 't-r202');
    // 链：root → A → B → C（B/C 是 A 的后代）
    const a = store.addNode(ws, 't-r202', { parentId: tree.root, title: 'A' });
    const b = store.addNode(ws, 't-r202', { parentId: a.id, title: 'B' });
    const c = store.addNode(ws, 't-r202', { parentId: b.id, title: 'C' });
    // parallelSourceId 指向自己后代 C → 成环拒绝
    assert.throws(() => store.updateNode(ws, 't-r202', a.id, { parallelSourceId: c.id }), /成环/, 'parallel 后代回指拒绝');
    // branchingSourceId 指向自己后代 B → 成环拒绝
    assert.throws(() => store.updateNode(ws, 't-r202', a.id, { branchingSourceId: b.id }), /成环/, 'branching 后代回指拒绝');
    // summarySourceId 指向自己后代 C → 成环拒绝
    assert.throws(() => store.updateNode(ws, 't-r202', a.id, { summarySourceId: c.id }), /成环/, 'summary 后代回指拒绝');
    // 自引用（三字段）→ 拒绝
    assert.throws(() => store.updateNode(ws, 't-r202', b.id, { parallelSourceId: b.id }), /成环/, 'parallel 自引用拒绝');
    assert.throws(() => store.updateNode(ws, 't-r202', b.id, { branchingSourceId: b.id }), /成环/, 'branching 自引用拒绝');
    assert.throws(() => store.updateNode(ws, 't-r202', b.id, { summarySourceId: b.id }), /成环/, 'summary 自引用拒绝');
    // 拒绝后拓扑未被改写（错误抛出即不落盘；字段保持原状）
    const n = store.getNode(ws, 't-r202', a.id);
    assert.ok(!n.parallelSourceId && !n.branchingSourceId && !n.summarySourceId, '拒绝后关系字段未被写入');
    // 跨字段闭合环：X.parallelSourceId=Y 放行（Y 非 X 后代）后，再 patch Y.summarySourceId=X
    // → 沿 X 上溯祖先链经 parallelSourceId 命中 Y → 拒绝（环经两个关系字段闭合）
    const x = store.addNode(ws, 't-r202', { parentId: tree.root, title: 'X' });
    const y = store.addNode(ws, 't-r202', { parentId: tree.root, title: 'Y' });
    store.updateNode(ws, 't-r202', x.id, { parallelSourceId: y.id }); // 放行（Y 非 X 后代）
    assert.throws(
      () => store.updateNode(ws, 't-r202', y.id, { summarySourceId: x.id }),
      /成环/,
      '跨关系字段闭合环拒绝（X.parallel→Y 后 Y.summary→X）',
    );
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('关系源字段合法写入放行：祖先/兄弟/悬空源/重设同值；删除级联不受影响', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-r202b', {});
    const tree = store.loadTree(ws, 't-r202b');
    const root = tree.root;
    const a = store.addNode(ws, 't-r202b', { parentId: root, title: 'A' });
    const b = store.addNode(ws, 't-r202b', { parentId: root, title: 'B' }); // A 的兄弟
    const child = store.addNode(ws, 't-r202b', { parentId: a.id, title: 'C' }); // A 的后代
    // 指向祖先（root）→ 放行
    assert.equal(store.updateNode(ws, 't-r202b', a.id, { parallelSourceId: root }).parallelSourceId, root, '指向祖先放行');
    // 指向兄弟（B）→ 放行（不成环）
    assert.equal(store.updateNode(ws, 't-r202b', a.id, { branchingSourceId: b.id }).branchingSourceId, b.id, '指向兄弟放行');
    // 重设同值（A.parallelSourceId 已是 root）→ 放行（幂等）
    assert.equal(store.updateNode(ws, 't-r202b', a.id, { parallelSourceId: root }).parallelSourceId, root, '重设同值放行');
    // 悬空源（树内不存在）→ 放行（孤儿治愈路兜底，口径）
    assert.equal(store.updateNode(ws, 't-r202b', a.id, { summarySourceId: 'deadbeef' }).summarySourceId, 'deadbeef', '悬空源放行（治愈兜底）');
    // 非字符串 → null 收口（类型校验收口不变）
    assert.equal(store.updateNode(ws, 't-r202b', a.id, { parallelSourceId: 123 }).parallelSourceId, null, '非字符串收口 null');
    // 后代关系仍在：删 A 级联覆盖 C（关系字段写入不影响删除闭包）
    const res = store.deleteNode(ws, 't-r202b', a.id);
    assert.ok(res.removed.includes(child.id), '删除级联仍覆盖后代');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('addNodeToTree 关系源字段校验：类型收口 + 环守卫防御性存在', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-r202c', {});
    const tree = store.loadTree(ws, 't-r202c');
    const root = tree.root;
    // 合法关系创建（发散卡指 root）——与既有产品路径同形态
    const d = store.addNodeToTree(tree, { parentId: null, depth: 0, parallelSourceId: root, title: 'D' });
    assert.equal(d.parallelSourceId, root, '合法关系字段保留');
    // 非字符串源 → null 收口（updateNode 同口径）
    const d2 = store.addNodeToTree(tree, { parentId: null, depth: 0, parallelSourceId: 42, title: 'D2' });
    assert.equal(d2.parallelSourceId, null, '非字符串源收口 null');
    // 新节点是叶子：环守卫对任何源恒不触发（防御性存在——成环入口在 updateNode 重挂）
    assert.equal(store.wouldCreateCycle(tree, d.id, root), false, '新节点对 root 不成环');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
