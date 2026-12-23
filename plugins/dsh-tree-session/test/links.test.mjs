// 手动 links（无向关系）单测 —  验收标准：
// ①对称幂等 ②存在性拒绝 ③删除清引用 ④prompt 行出现 ⑤summary scope 排除 linked。
// 锚点：（links 增删/存在性校验/
// 删卡清引用/"linked by the user"）+ （summary scope 不含 linked）。
// 运行：node test/links.test.mjs（逐文件直跑；沙箱 per-file spawn EPERM quirk）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import { renderTreeStatusText } from '../lib/session.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-links-'));
}

function readRaw(ws, treeId) {
  return JSON.parse(fs.readFileSync(path.join(store.treeDir(ws, treeId), 'tree.json'), 'utf8'));
}

// 落盘边总数（单向折叠纪律：每条边只存一次）
function diskEdgeCount(links) {
  if (!links || typeof links !== 'object') return 0;
  return Object.values(links).reduce((n, arr) => n + (Array.isArray(arr) ? arr.length : 0), 0);
}

// ① 对称幂等：读时对称 / 落盘单向 / 重复 link（含反向）no-op / unlink 幂等 + 空键收拢
test('links ①对称幂等：读时对称、落盘单向、重复 link/unlink no-op', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-link', { sessionId: 't-link' });
    const a = store.addNode(ws, 't-link', { title: 'A' });
    const b = store.addNode(ws, 't-link', { parentId: a.id, title: 'B' });
    const r1 = store.linkNodes(ws, 't-link', a.id, b.id);
    assert.equal(r1.created, true);
    assert.ok(r1.neighbors.includes(b.id));
    // 读时对称（loadTree 对称化）：a→b 与 b→a 都在
    let t = store.loadTree(ws, 't-link');
    assert.ok(t.links[a.id].includes(b.id), 'a→b');
    assert.ok(t.links[b.id].includes(a.id), 'b→a（读时对称补全）');
    // 落盘单向：边只存一次（折叠规则=字典序较小 id 为键）
    assert.equal(diskEdgeCount(readRaw(ws, 't-link').links), 1, '落盘单向：每条边只存一次');
    const rawBefore = fs.readFileSync(path.join(store.treeDir(ws, 't-link'), 'tree.json'), 'utf8');
    // 重复 link → 对称幂等（反向调用同样幂等——无向）：created:false、无重复边、文件字节不变
    const r2 = store.linkNodes(ws, 't-link', a.id, b.id);
    assert.equal(r2.created, false, '重复 link 幂等');
    const r2rev = store.linkNodes(ws, 't-link', b.id, a.id);
    assert.equal(r2rev.created, false, '反向重复 link 同样幂等（无向）');
    t = store.loadTree(ws, 't-link');
    assert.equal(t.links[a.id].filter((x) => x === b.id).length, 1, '无重复边');
    assert.equal(fs.readFileSync(path.join(store.treeDir(ws, 't-link'), 'tree.json'), 'utf8'), rawBefore, '幂等不写盘（文件字节不变）');
    // 多边：a↔b、a↔c 并存；unlink 单边 → 另一边保留、对侧键收拢
    const c = store.addNode(ws, 't-link', { parentId: a.id, title: 'C' });
    store.linkNodes(ws, 't-link', a.id, c.id);
    const ru = store.unlinkNodes(ws, 't-link', a.id, b.id);
    assert.equal(ru.removed, true);
    assert.deepEqual(ru.neighbors, [c.id], 'unlink 后 neighbors 只剩另一边');
    t = store.loadTree(ws, 't-link');
    assert.ok(t.links[a.id].includes(c.id), '另一边保留');
    assert.ok(!t.links[b.id], 'b 侧空键收拢');
    assert.equal(diskEdgeCount(readRaw(ws, 't-link').links), 1, '落盘仍单向');
    // 重复 unlink → 幂等 no-op（removed:false、文件字节不变）
    const raw2 = fs.readFileSync(path.join(store.treeDir(ws, 't-link'), 'tree.json'), 'utf8');
    const ru2 = store.unlinkNodes(ws, 't-link', a.id, b.id);
    assert.equal(ru2.removed, false, '重复 unlink 幂等');
    assert.equal(fs.readFileSync(path.join(store.treeDir(ws, 't-link'), 'tree.json'), 'utf8'), raw2, 'unlink no-op 不写盘');
    // initTree 缺省 links={}
    const fresh = store.loadTree(ws, 't-link');
    assert.ok(fresh.links && typeof fresh.links === 'object');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// ② 存在性拒绝：树/节点不存在、自链接
test('links ②存在性拒绝：树不存在/节点不存在/自链接均抛错', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-ex', { sessionId: 't-ex' });
    const a = store.addNode(ws, 't-ex', { title: 'A' });
    assert.throws(() => store.linkNodes(ws, 't-ex', a.id, 'nosuch'), /节点不存在/, '目标不存在');
    assert.throws(() => store.linkNodes(ws, 't-ex', 'nosuch', a.id), /节点不存在/, '本源不存在');
    assert.throws(() => store.linkNodes(ws, 't-ex', a.id, a.id), /不能自链接/, '自链接拒绝');
    assert.throws(() => store.linkNodes(ws, 'ghost-tree', a.id, a.id), /树不存在/, '树不存在（先于其他校验）');
    assert.throws(() => store.unlinkNodes(ws, 't-ex', a.id, 'nosuch'), /节点不存在/);
    assert.throws(() => store.unlinkNodes(ws, 't-ex', 'nosuch', a.id), /节点不存在/);
    assert.throws(() => store.unlinkNodes(ws, 't-ex', a.id, a.id), /不能自链接/);
    assert.throws(() => store.unlinkNodes(ws, 'ghost-tree', a.id, a.id), /树不存在/);
    // 拒绝后无任何写盘副作用
    assert.deepEqual(store.loadTree(ws, 't-ex').links, {});
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// ③ 删除清引用：links 不参与级联闭包（link 不是关系边）；跨删除集边双侧清；被删节点键整体移除
test('links ③删除清引用：跨删除集边清除、非后代 linked 节点不连带、无残留键', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-dl', { sessionId: 't-dl' });
    const root = store.loadTree(ws, 't-dl').root;
    const a = store.addNode(ws, 't-dl', { parentId: root, title: 'A' });    // 删除源
    const b = store.addNode(ws, 't-dl', { parentId: a.id, title: 'B' });   // A 的关系后代 → 级联
    const c = store.addNode(ws, 't-dl', { parentId: root, title: 'C' });   // 存活兄弟
    const d = store.addNode(ws, 't-dl', { parentId: root, title: 'D' });   // 仅被 link 的非后代 → 不得连带
    store.linkNodes(ws, 't-dl', a.id, c.id); // 跨删除集边（a 删、c 活）→ 从 c 侧清
    store.linkNodes(ws, 't-dl', a.id, b.id); // 两端都在删除集 → 随键移除消失
    store.linkNodes(ws, 't-dl', a.id, d.id); // d 非 a 的关系后代：删 a 只清引用、不连带删 d
    store.linkNodes(ws, 't-dl', c.id, d.id); // 存活-存活边 → 保留
    const res = store.deleteNode(ws, 't-dl', a.id);
    assert.deepEqual(res.removed.slice().sort(), [a.id, b.id].sort(), '级联=关系闭包（A→B），links 不扩大删除集');
    const t = store.loadTree(ws, 't-dl');
    assert.ok(t.nodes[d.id], 'D 仅被 link 非关系后代 → 不连带删除（已知坑）');
    assert.ok(t.nodes[c.id], 'C 存活');
    assert.ok(!t.links[a.id] && !t.links[b.id], '被删节点 links 键整体移除');
    assert.ok(!t.links[c.id].includes(a.id) && !t.links[c.id].includes(b.id), 'C 清掉全部被删集引用（跨删除集边）');
    assert.ok(t.links[c.id].includes(d.id), '存活-存活边保留');
    assert.ok(t.links[d.id].includes(c.id), 'D 侧对称同步保留');
    assert.ok(!t.links[d.id].includes(a.id), 'D 清掉对 A 的引用');
    // 落盘同步（saveTree 折叠后）
    const raw = readRaw(ws, 't-dl');
    assert.ok(!raw.links[a.id] && !raw.links[b.id], '落盘无被删节点键');
    assert.equal(diskEdgeCount(raw.links), 1, '落盘只剩存活-存活单边');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// ④a normalizeTree 迁移：缺省 {} / 单向盘读时对称 / 悬空·自引用·非法过滤
test('links ④a迁移：normalizeTree 缺省 {}、读时对称、悬空/自引用/非法过滤', () => {
  const ws = tmp();
  try {
    const dir = store.treeDir(ws, 't-old-links');
    const base = {
      treeId: 't-old-links', sessionId: 't-old-links', title: '旧树', createdAt: 'x', updatedAt: 'y',
      root: 'aaaaaaaa', activeNodeId: 'aaaaaaaa',
      nodes: {
        aaaaaaaa: { id: 'aaaaaaaa', parentId: null, title: '旧根', depth: 0, kind: 'root', createdAt: 'x', summary: '' },
        bbbbbbbb: { id: 'bbbbbbbb', parentId: 'aaaaaaaa', title: '子', depth: 1, kind: 'branch', createdAt: 'x', summary: '' },
      },
      order: ['aaaaaaaa', 'bbbbbbbb'],
    };
    // 无 links 字段的 tree.json → 缺省 {}
    fs.mkdirSync(path.join(dir, 'nodes'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tree.json'), JSON.stringify(base), 'utf8');
    const t0 = store.loadTree(ws, 't-old-links');
    assert.deepEqual(t0.links, {}, 'normalizeTree 迁移缺省 {}');
    // 单向盘（a→b 只存 a 侧）+ 脏条目（悬空 deadbeef/自引用/非法 42/悬空键 cccccccc）
    fs.writeFileSync(path.join(dir, 'tree.json'), JSON.stringify({
      ...base,
      links: {
        aaaaaaaa: ['bbbbbbbb', 'deadbeef', 'aaaaaaaa', 42],
        cccccccc: ['aaaaaaaa'], // 悬空键（节点不存在）
      },
    }), 'utf8');
    const t1 = store.loadTree(ws, 't-old-links');
    assert.deepEqual(t1.links.aaaaaaaa, ['bbbbbbbb'], '合法边保留（悬空/自引用/非法过滤）');
    assert.deepEqual(t1.links.bbbbbbbb, ['aaaaaaaa'], '读时对称补全');
    assert.ok(!('cccccccc' in t1.links), '悬空键丢弃');
    // treeStructure 带 links（tree_read/get-tree/树状态注入共用面）
    const st = store.treeStructure(ws, 't-old-links');
    assert.deepEqual(st.links.aaaaaaaa, ['bbbbbbbb']);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// ④b prompt 行出现：renderTreeStatusText（树级成对）。/：renderCardContext 已删（死代码），
// 卡片自身 links 行由 context-blocks 注入面承担（summary_scope/linked 覆盖见 context-blocks.test）。
test('links ④b prompt 行：renderTreeStatusText 出 "linked by the user"（成对）', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-pr', { rootTitle: '根' });
    const root = store.loadTree(ws, 't-pr').root;
    const x = store.addNode(ws, 't-pr', { parentId: root, title: '卡X' });
    const y = store.addNode(ws, 't-pr', { parentId: root, title: '卡Y' });
    store.setNodeSession(ws, 't-pr', x.id, 'sess-pr-x');
    store.linkNodes(ws, 't-pr', x.id, y.id);
    // 树状态：成对列出（去重规则=id 字典序较小者在前——随机 id 需按此推期望）
    const treeOut = renderTreeStatusText(store, ws, 't-pr');
    const pair = x.id < y.id ? '卡X↔卡Y' : '卡Y↔卡X';
    assert.ok(treeOut.includes(`linked by the user: ${pair}`), '树状态 linked 行（成对）');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// links ⑤ summary scope 排除 linked 测试已删——renderCardContext 已删（死代码）；
// summary_scope 的 linked 排除/范围统计/派生清单覆盖由 context-blocks.test.mjs 承担。
