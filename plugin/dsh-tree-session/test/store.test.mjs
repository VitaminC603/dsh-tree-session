// dsh-tree-session 存储层单测：node test/store.test.mjs
// 验收：全部断言通过、exit 0。临时工作区用 os.tmpdir 子目录，结束清理。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';

const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-test-'));
const tid = 'test-tree-0001';

try {
  // initTree 幂等
  const t1 = store.initTree(ws, tid, { title: '我的第一棵树' });
  assert.equal(t1.treeId, tid);
  assert.match(t1.root, /^[a-f0-9]{8}$/, 'root 应为 8-hex id');
  assert.equal(t1.title, '我的第一棵树');
  assert.equal(t1.activeNodeId, t1.root);
  const t1b = store.initTree(ws, tid);
  assert.equal(t1b.root, t1.root, '二次 init 不新建 root');
  assert.ok(fs.existsSync(store.treeDir(ws, tid)));
  assert.ok(fs.existsSync(path.join(store.treeDir(ws, tid), 'tree.json')));
  assert.ok(fs.existsSync(path.join(store.treeDir(ws, tid), 'nodes')));
  assert.ok(fs.existsSync(path.join(store.treeDir(ws, tid), 'artifacts')));

  // addNode：无 parentId 挂到活跃节点（=root）；活跃指针前移
  const a = store.addNode(ws, tid, { title: '子问题 A', kind: 'branch', note: 'A 的推演' });
  assert.equal(a.parentId, t1.root, '缺省 parentId 应挂到活跃节点(root)');
  assert.equal(a.depth, 1);
  assert.equal(a.kind, 'branch');
  const active1 = store.loadTree(ws, tid).activeNodeId;
  assert.equal(active1, a.id, '新节点应成为活跃节点');

  // 分叉：B 挂在 A 下
  const b = store.addNode(ws, tid, { title: '子问题 B', parentId: a.id, kind: 'branch' });
  assert.equal(b.parentId, a.id);
  assert.equal(b.depth, 2);

  // 节点正文读写（writeNodeContent 死导出已删——生产路=writeNodeFile，addNode/
  // create-node 在 tree.json 保存成功后调用）
  store.writeNodeFile(ws, tid, b.id, 'B 的详细内容');
  assert.equal(store.readNodeContent(ws, tid, b.id), 'B 的详细内容');

  // setNodeSummary + structure
  store.setNodeSummary(ws, tid, b.id, 'B 的摘要');
  const st = store.treeStructure(ws, tid);
  assert.equal(st.root, t1.root);
  assert.equal(st.activeNodeId, b.id);
  assert.equal(st.nodes.length, 3, 'root + A + B');
  const bNode = st.nodes.find((n) => n.id === b.id);
  assert.equal(bNode.summary, 'B 的摘要');
  assert.equal(bNode.parentId, a.id);

  // 产物：save + list + read + safeName 防穿越
  store.writeArtifact(ws, tid, 'result.txt', 'hello artifact');
  store.writeArtifact(ws, tid, '../evil.txt', '穿越尝试');
  const arts = store.listArtifacts(ws, tid);
  assert.ok(arts.includes('result.txt'));
  assert.ok(!arts.includes('../evil.txt'), '穿越名应被 sanitize');
  assert.ok(arts.every((n) => !n.includes('/') && !n.includes('\\')), '产物名不应含路径分隔符');
  assert.equal(store.readArtifact(ws, tid, 'result.txt'), 'hello artifact');

  // summarizeGlobal：写 _global + index 登记（opts 签名）
  store.summarizeGlobal(ws, { treeId: tid, content: '这是树的全局提炼', name: 'tree-summary', scope: 'global' });
  assert.equal(store.readGlobal(ws, 'tree-summary'), '这是树的全局提炼');
  const gl = store.listGlobal(ws);
  assert.ok(gl.some((g) => g.name === 'tree-summary'));
  assert.ok(fs.existsSync(path.join(store.globalDir(ws), 'index.json')));

  // 二次提炼同名 = 覆盖
  store.summarizeGlobal(ws, { treeId: tid, content: '提炼 v2', name: 'tree-summary' });
  assert.equal(store.readGlobal(ws, 'tree-summary'), '提炼 v2');

  // removeTree 清理
  store.removeTree(ws, tid);
  assert.ok(!fs.existsSync(store.treeDir(ws, tid)), 'removeTree 后目录应消失');

  // 无 tree.json 时 loadTree 返回 null（防御）；treeStructure 同样 null
  assert.equal(store.loadTree(ws, 'nonexistent'), null);
  assert.equal(store.treeStructure(ws, 'nonexistent'), null);

  console.log('PASS: all store tests passed');
} finally {
  fs.rmSync(ws, { recursive: true, force: true });
}