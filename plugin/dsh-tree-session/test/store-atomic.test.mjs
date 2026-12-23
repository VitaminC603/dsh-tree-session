// 存储原子化单测：
// ① writeJson 原子写（tmp+rename，无残留）；② readTreeFile 区分不存在/损坏——
// 坏 tree.json 改名隔离（.corrupt-<ts>）+ 绝不覆盖 + getOrCreateTree 重建不吞备份；
// ③ tree.json 顶层 rev 单调递增；④ mutateTree 唯一写入口（fn 同步契约）；
// ⑤ 连续两次 updateNode 不互相覆盖（同步事务语义）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import { useTempDshHome } from './_tmp-home.mjs';
// diag 隔离——DSH_HOME → tmp 目录，测试 diag 行不写生产 ~/.dsh/tree-diag.log（原理见 helper 头注）
useTempDshHome();

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-atom-'));
}

function treeJsonPath(ws, treeId) {
  return path.join(store.treeDir(ws, treeId), 'tree.json');
}

test('writeJson 原子写：保存后无 .tmp-* 残留，tree.json 内容完整', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-a1', {});
    store.updateNode(ws, 't-a1', store.loadTree(ws, 't-a1').root, { title: 'x' });
    const dir = store.treeDir(ws, 't-a1');
    const tmps = fs.readdirSync(dir).filter((f) => f.includes('.tmp-'));
    assert.equal(tmps.length, 0, '无 tmp 残留');
    const raw = JSON.parse(fs.readFileSync(treeJsonPath(ws, 't-a1'), 'utf8'));
    assert.ok(raw.nodes && raw.rev >= 1, 'tree.json 完整且带 rev');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('坏 tree.json：loadTree 返回 null + 改名隔离 + 绝不覆盖 + 备份可恢复', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-a2', {});
    const p = treeJsonPath(ws, 't-a2');
    // 模拟写一半崩溃：截断的 JSON
    fs.writeFileSync(p, '{"treeId":"t-a2","nodes":{aaa', 'utf8');
    const t = store.loadTree(ws, 't-a2');
    assert.equal(t, null, 'loadTree 损坏返回 null');
    assert.ok(!fs.existsSync(p), 'tree.json 已不在原位（被隔离改名）');
    const dir = store.treeDir(ws, 't-a2');
    const corrupts = fs.readdirSync(dir).filter((f) => f.startsWith('tree.json.corrupt-'));
    assert.equal(corrupts.length, 1, '坏文件已改名隔离为 .corrupt-<ts>');
    // 备份内容可恢复（仍是坏 JSON 原文——证明「绝不覆盖」）
    const backup = fs.readFileSync(path.join(dir, corrupts[0]), 'utf8');
    assert.ok(backup.startsWith('{"treeId":"t-a2","nodes":{aaa'), '备份保留原始损坏内容');
    // getOrCreateTree：隔离后重建新树（旧数据在备份里，不丢）
    const fresh = store.getOrCreateTree(ws, 't-a2', { title: '重建' });
    assert.ok(fresh && fresh.nodes && fresh.rev === 1, '重建新树 rev=1');
    const corrupts2 = fs.readdirSync(dir).filter((f) => f.startsWith('tree.json.corrupt-'));
    assert.equal(corrupts2.length, 1, '重建后备份仍在（未被覆盖）');
    assert.ok(fs.existsSync(p), '新 tree.json 已生成');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('readTreeFile：不存在/损坏/合法三态区分', () => {
  const ws = tmp();
  try {
    const r0 = store.readTreeFile(ws, 't-a3');
    assert.equal(r0.exists, false);
    assert.equal(r0.corrupt, false, '不存在 ≠ 损坏');
    store.initTree(ws, 't-a3', {});
    const r1 = store.readTreeFile(ws, 't-a3');
    assert.equal(r1.exists, true);
    assert.equal(r1.corrupt, false);
    assert.ok(r1.tree.nodes);
    // 非对象 JSON（合法 JSON 但非树）也判损坏
    fs.writeFileSync(treeJsonPath(ws, 't-a3'), '42', 'utf8');
    const r2 = store.readTreeFile(ws, 't-a3');
    assert.equal(r2.exists, false);
    assert.equal(r2.corrupt, true, '合法 JSON 非树形态 → 损坏隔离');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('rev 单调递增：initTree=1；每次 mutateTree 系写 +1；读不 bump', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-a4', {});
    const t0 = store.loadTree(ws, 't-a4');
    assert.equal(t0.rev, 1, 'initTree rev=1');
    const root = t0.root;
    // 纯读不 bump（拓扑无变化 → loadTree 不写回）
    store.loadTree(ws, 't-a4');
    assert.equal(store.loadTree(ws, 't-a4').rev, 1, '读不 bump rev');
    store.setNodeSummary(ws, 't-a4', root, 's1');
    assert.equal(store.loadTree(ws, 't-a4').rev, 2, 'setNodeSummary +1');
    store.setActiveNode(ws, 't-a4', root);
    assert.equal(store.loadTree(ws, 't-a4').rev, 3, 'setActiveNode +1');
    const a = store.addNode(ws, 't-a4', { parentId: root, title: 'A' });
    assert.equal(store.loadTree(ws, 't-a4').rev, 4, 'addNode +1');
    store.updateNode(ws, 't-a4', a.id, { title: '' });
    assert.equal(store.loadTree(ws, 't-a4').rev, 5, 'updateNode +1');
    store.deleteNode(ws, 't-a4', a.id);
    assert.equal(store.loadTree(ws, 't-a4').rev, 6, 'deleteNode +1');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('mutateTree：唯一写入口——fn 同步契约（Promise 抛错）+ 返回值透传 + rev bump', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-a5', {});
    const root = store.loadTree(ws, 't-a5').root;
    const r = store.mutateTree(ws, 't-a5', (tree) => {
      tree.nodes[root].title = 'via-mutate';
      return { ok: true };
    });
    assert.deepEqual(r, { ok: true }, 'fn 返回值透传');
    assert.equal(store.getNode(ws, 't-a5', root).title, 'via-mutate');
    assert.equal(store.loadTree(ws, 't-a5').rev, 2, 'mutateTree rev +1');
    // 异步 fn 拒绝（load 与 save 之间禁止 await 的契约守卫）
    assert.throws(
      () => store.mutateTree(ws, 't-a5', async () => 1),
      /同步完成/,
      'async fn 抛错',
    );
    // create=false：树不存在抛错
    assert.throws(() => store.mutateTree(ws, 't-a5-ghost', () => 1, { create: false }), /树不存在/);
    // fn 抛错不落盘（事务性：tree.json 保持原状）
    const before = fs.readFileSync(treeJsonPath(ws, 't-a5'), 'utf8');
    assert.throws(() => store.mutateTree(ws, 't-a5', () => { throw new Error('boom'); }));
    assert.equal(fs.readFileSync(treeJsonPath(ws, 't-a5'), 'utf8'), before, 'fn 抛错不写盘');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('连续两次 updateNode 不互相覆盖（同步事务：后写不吞先写）', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-a6', {});
    const a = store.addNode(ws, 't-a6', { parentId: store.loadTree(ws, 't-a6').root, title: 'N' });
    // 两个不同字段的连续写——各自 load→patch→save，互不覆盖
    store.updateNode(ws, 't-a6', a.id, { title: '改名' });
    store.updateNode(ws, 't-a6', a.id, { brightness: 0.5 });
    const n = store.getNode(ws, 't-a6', a.id);
    assert.equal(n.title, '改名', '先写保留');
    assert.equal(n.brightness, 0.5, '后写生效');
    // 并发形态（Promise.all 包同步调用）：Node 单线程下各自完整事务，两改皆存
    await Promise.all([
      store.updateNode(ws, 't-a6', a.id, { summary: 's-甲' }),
      store.updateNode(ws, 't-a6', a.id, { isFavorite: true }),
    ]);
    const n2 = store.getNode(ws, 't-a6', a.id);
    assert.equal(n2.summary, 's-甲');
    assert.equal(n2.isFavorite, true);
    assert.equal(n2.title, '改名', '历史字段不受影响');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
// deleteNode sidecar 收口——unindex + nodes/*.md 删除
// 移到 tree.json 保存成功后——若 fn 内先删文件再 saveTree，save 失败会产生「文件没了
// 节点还在」半态。本测试锁定成功路径的完整清理（返回后 sidecar 必已清）。
test('deleteNode sidecar 收口：成功删除后 nodes/*.md 已删 + 索引已注销 + tree.json 无节点', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-r205', {});
    const a = store.addNode(ws, 't-r205', { title: 'A' });
    store.setNodeSession(ws, 't-r205', a.id, 'session-r205-card');
    const mdPath = path.join(store.treeDir(ws, 't-r205'), 'nodes', `${a.id}.md`);
    assert.ok(fs.existsSync(mdPath), 'md 伴生文件存在（addNode 落盘）');
    const res = store.deleteNode(ws, 't-r205', a.id);
    assert.ok(res.removed.includes(a.id));
    assert.deepEqual(res.removedSessionIds, ['session-r205-card'], '返回形态保持（removedSessionIds）');
    assert.ok(!fs.existsSync(mdPath), 'deleteNode 返回后 md 伴生文件已删');
    assert.equal(store.resolveTreeForSession(ws, 'session-r205-card'), null, '索引已注销');
    const t = store.loadTree(ws, 't-r205');
    assert.ok(!t.nodes[a.id], 'tree.json 无该节点');
    // 抛错路径零副作用：根节点不可删 → 任何 sidecar 不动
    assert.throws(() => store.deleteNode(ws, 't-r205', t.root), /根节点不可删除/);
    const t2 = store.loadTree(ws, 't-r205');
    assert.ok(t2.nodes[t2.root], '根节点仍在');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('treeDir 穿越守卫：../ 越界 treeId 抛错；合法 treeId 放行', () => {
  const ws = tmp();
  try {
    // 合法 treeId（会话 id 形态）放行
    const d = store.treeDir(ws, 'session-12345678-1234-1234-1234-123456789abc');
    assert.ok(d.includes('.dsh-trees'));
    // ../ 穿越抛错（防 delete-tree/removeTree rmSync 越界删 .dsh-trees 之外目录）
    assert.throws(() => store.treeDir(ws, '../../evil'), /穿越/, '../ 穿越被拒');
    assert.throws(() => store.treeDir(ws, '..'), /穿越/, '.. 被拒');
    assert.throws(() => store.treeDir(ws, 'a/../../b'), /穿越/, '内嵌穿越被拒');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('id 校验白名单：treeId/nodeId/sessionId 形态', () => {
  assert.equal(store.isValidTreeId('session-12345678-1234-1234-1234-123456789abc'), true);
  assert.equal(store.isValidTreeId('api-t2'), true);
  assert.equal(store.isValidTreeId('../../evil'), false, '../ 穿越');
  assert.equal(store.isValidTreeId('.hidden'), false, '. 开头');
  assert.equal(store.isValidTreeId('..'), false, '.. 纯点');
  assert.equal(store.isValidTreeId(''), false, '空');
  assert.equal(store.isValidNodeId('aabbccdd'), true);
  assert.equal(store.isValidNodeId('AABBCCDD'), false, '大写非 hex');
  assert.equal(store.isValidNodeId('aabbcc'), false, '长度不足');
  assert.equal(store.isValidSessionId('session-12345678-1234-1234-1234-123456789abc'), true);
  assert.equal(store.isValidSessionId('sess-title-1'), true);
  assert.equal(store.isValidSessionId('ab'), false, '长度不足');
});

test('safeName 经 artifact 路径：. / .. 纯点名转安全字面文件名（不致 EISDIR/静默失败）', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-sn', {});
    // writeArtifact('..') 若 safeName('..')='..' → join(artifacts,'..')=树目录 → EISDIR；
    // 现纯点名转 _ 前缀安全字面文件名（artifacts/_..）。
    const p = store.writeArtifact(ws, 't-sn', '..', 'x');
    assert.ok(fs.existsSync(p), '产物文件已创建（非 EISDIR）');
    assert.ok(p.endsWith('_..'), '纯点名转 _.. 安全字面名');
    assert.ok(p.includes('artifacts'), '产物在树 artifacts 内');
    // 读取往返（readArtifact 同经 safeName——'..' 会静默 null）
    assert.equal(store.readArtifact(ws, 't-sn', '..'), 'x', '读取往返一致');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
