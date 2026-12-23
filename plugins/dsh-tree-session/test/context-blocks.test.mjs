//  · 自动附加块单测（通用形态同构）：位置/路径（含 relation 入边）/最近交流/
// summary_scope/主题标签/单卡空块。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import {
  incomingOf, ancestorsOf, renderProjectMemoryBlockFor, renderSummaryScopeBlockFor,
  renderTopicTagFor, renderContextBlocks, renderContextGuide, PRIORITY_LINE,
} from '../lib/context-blocks.js';
import { writeProjectMemory } from '../lib/project-memory.js';
import { setTurnTitle } from '../lib/turn-titles.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-ctx-')); }
let s = 0;
const ev = (type, data, extra = {}) => ({ type, seq: ++s, time: 1000 + s, data, surfaceOp: 'append', ...extra });
const user = (text, id) => ev('user/message', { id, content: [{ type: 'text', text }], source: { kind: 'user' } });
const asst = (text, turn, id) => ev('assistant/message', { turn, step: 1, message: { id, content: [{ type: 'text', text }] } });
function turnEvents(turn, userText, aiText, uid, aid) {
  return [
    { type: 'turn/start', seq: ++s, time: 1000 + s, data: { turn } },
    user(userText, uid),
    asst(aiText, turn, aid),
    { type: 'turn/end', seq: ++s, time: 1000 + s, data: { turn, reason: { kind: 'completed' } } },
  ];
}

function fixture() {
  const ws = tmp();
  store.initTree(ws, 't-ctx', { rootTitle: '根节点' });
  const root = store.loadTree(ws, 't-ctx').root;
  const a = store.addNode(ws, 't-ctx', { parentId: root, title: '子卡A', id: 'aaaa0001' });
  store.updateNode(ws, 't-ctx', a.id, { sourceInfo: { parentCardId: root, parentMessageId: 'u-root-1' } });
  // 发散卡 D（parentId=null + parallelSourceId=root）——旧大纲从根沿 parentId 走不到它
  const d = store.addNode(ws, 't-ctx', { parentId: null, depth: 0, parallelSourceId: root, title: '旁问 · 地址', id: 'dddd0001' });
  // 发散卡的孩子 B：旧大纲同样到不了；新路径应 root › divergent D › child B
  const b = store.addNode(ws, 't-ctx', { parentId: d.id, title: '分页子卡', id: 'bbbb0001' });
  store.updateNode(ws, 't-ctx', b.id, { sourceInfo: { parentCardId: d.id, parentMessageId: 'u-d-2' } });
  const sm = store.addNode(ws, 't-ctx', { parentId: null, depth: 0, summarySourceId: a.id, title: '总结卡S', id: 'cccc0001' });
  store.setNodeSession(ws, 't-ctx', root, 's-root');
  store.setNodeSession(ws, 't-ctx', a.id, 's-a');
  store.setNodeSession(ws, 't-ctx', d.id, 's-d');
  store.setNodeSession(ws, 't-ctx', b.id, 's-b');
  store.setNodeSession(ws, 't-ctx', sm.id, 's-sm');
  const events = {
    's-root': turnEvents(1, '指针是什么？', '指针是存放地址的变量。', 'u-root-1', 'a-root-1'),
    's-a': turnEvents(1, '指针为什么需要类型？', '类型决定解引用宽度。', 'u-a-1', 'a-a-1'),
    's-d': [
      ...turnEvents(1, '请解释「地址」这个概念。', '地址是内存单元的编号。', 'u-d-1', 'a-d-1'),
      ...turnEvents(2, '内存地址怎么排布？', '按字节编址，经页表映射……', 'u-d-2', 'a-d-2'),
    ],
    's-b': turnEvents(1, '有趣。能详细讲一下页这个东西吗？', '分页把内存切成 4KB 的页……', 'u-b-1', 'a-b-1'),
    's-sm': [],
  };
  const readEvents = (sid) => events[sid] ?? null;
  return { ws, root, a, d, b, sm, readEvents };
}

test('关系图：incoming 四类入边 + ancestors 覆盖发散卡及其子树', () => {
  const { ws, root, a, d, b, sm } = fixture();
  try {
    assert.equal(incomingOf(store.getNode(ws, 't-ctx', a.id)).kind, 'child');
    assert.equal(incomingOf(store.getNode(ws, 't-ctx', d.id)).kind, 'divergent');
    assert.equal(incomingOf(store.getNode(ws, 't-ctx', b.id)).kind, 'child');
    assert.equal(incomingOf(store.getNode(ws, 't-ctx', sm.id)).kind, 'summary');
    const tree = store.loadTree(ws, 't-ctx');
    const chain = ancestorsOf(tree, b.id).map((n) => n.id);
    assert.deepEqual(chain, [root, d.id, b.id], '发散卡及其孩子从根完整可达');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('project_memory：位置行+完整路径+回合锚点+最近交流（回合标题优先，排除当前卡）', () => {
  const { ws, root, a, d, b, readEvents } = fixture();
  try {
    setTurnTitle(ws, 't-ctx', d.id, 2, { title: '虚拟地址到物理地址的映射', hash: 'h', at: '2026-09-20T00:00:00Z' });
    const blk = renderProjectMemoryBlockFor({ store, workspace: ws, treeId: 't-ctx', nodeId: b.id, readEvents });
    assert.ok(blk.startsWith('<project_memory>') && blk.endsWith('</project_memory>'));
    assert.match(blk, /Auto-attached by the app, not written by the user/);
    assert.ok(blk.includes(`Current position: card [${b.id}] "分页子卡"`));
    assert.ok(blk.includes(`Path from root: root [${root}] "根节点" › divergent [${d.id}] "旁问 · 地址" › child (from turn #2) [${b.id}] "分页子卡"`), '发散卡与孩子都在路径里 + from turn 锚点');
    assert.ok(blk.includes('The project has 5 cards.'));
    assert.ok(blk.includes('Latest exchanges in other cards'), '其它卡最近交流段');
    assert.ok(blk.includes(`- [${d.id}#2] 虚拟地址到物理地址的映射 — in card "旁问 · 地址"`), '最新回合用 turnTitle');
    assert.ok(blk.includes(`- [${d.id}#1] 请解释「地址」这个概念。 — in card "旁问 · 地址"`), '无标题回落用户问题开头');
    assert.ok(blk.includes(`- [${root}#1] 指针是什么？ — in card "根节点"`));
    assert.ok(!blk.includes(`[${b.id}#1]`), '不列当前卡自己的回合');
    // 项目记忆全文（若存在）
    writeProjectMemory(ws, 't-ctx', '## 探索主线\n用户在探索指针与分页。');
    const blk2 = renderProjectMemoryBlockFor({ store, workspace: ws, treeId: 't-ctx', nodeId: b.id, readEvents });
    assert.ok(blk2.includes('Your memory of this project:\n## 探索主线\n用户在探索指针与分页。'));
    // 子卡 A：父卡 root 的锚点 from turn #1
    const blkA = renderProjectMemoryBlockFor({ store, workspace: ws, treeId: 't-ctx', nodeId: a.id, readEvents });
    assert.ok(blkA.includes(`child (from turn #1) [${a.id}] "子卡A"`));
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('project_memory：单卡无记忆无最近交流 → 整块为空（参照 cards<2 同语义）', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-one', { rootTitle: '根' });
    const tree = store.loadTree(ws, 't-one');
    assert.equal(renderProjectMemoryBlockFor({ store, workspace: ws, treeId: 't-one', nodeId: tree.root, readEvents: () => null }), '');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('summary_scope：原卡路径/范围统计/树行（含发散卡与孩子）/Related cards', () => {
  const { ws, root, a, d, b, sm, readEvents } = fixture();
  try {
    store.updateNode(ws, 't-ctx', d.id, { isUnread: true });
    store.linkNodes(ws, 't-ctx', a.id, root);
    const blk = renderSummaryScopeBlockFor({ store, workspace: ws, treeId: 't-ctx', nodeId: sm.id, readEvents });
    assert.ok(blk.startsWith('<summary_scope>') && blk.endsWith('</summary_scope>'));
    assert.ok(blk.includes(`Outline of the scope of this summary card (original card: [${a.id}] "子卡A")`));
    assert.ok(blk.includes('Path of the original card from root: root [' + root + '] "根节点" › child (from turn #1) [' + a.id + '] "子卡A"'));
    assert.ok(blk.includes(`- [${a.id}] "子卡A" — original card · 1 turn`), '范围含原卡');
    assert.ok(blk.includes(`[${b.id}#1] 有趣。能详细讲一下页这个东西吗？`) === false, '本总结卡不看发散卡分支（不在原卡派生闭包）');
    assert.ok(blk.includes('Related cards (linked with the original card by the user'));
    assert.ok(blk.includes('Scope (1 card · 1 turn'), 'Scope 统计行（原卡+派生闭包；本总结卡不计）');
    assert.ok(blk.includes('</summary_scope>'));
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('主题标签：child/background、divergent/related、summary/core；guide 含解读规则与优先级行', () => {
  const { ws, a, d, b, sm } = fixture();
  try {
    assert.equal(renderTopicTagFor({ store, workspace: ws, treeId: 't-ctx', nodeId: a.id }), '<background_topic>根节点</background_topic>');
    assert.equal(renderTopicTagFor({ store, workspace: ws, treeId: 't-ctx', nodeId: d.id }), '<related_topic>根节点</related_topic>');
    assert.equal(renderTopicTagFor({ store, workspace: ws, treeId: 't-ctx', nodeId: b.id }), '<background_topic>旁问 · 地址</background_topic>');
    assert.equal(renderTopicTagFor({ store, workspace: ws, treeId: 't-ctx', nodeId: sm.id }), '<core_topic>子卡A</core_topic>');
    const guide = renderContextGuide();
    assert.ok(guide.includes('<background_topic>xxx</background_topic>'));
    assert.ok(guide.includes('tree_read'));
    assert.ok(guide.includes(PRIORITY_LINE));
    // 组合块含 project_memory + topic tag；旧自造串不在
    const blocks = renderContextBlocks({ store, workspace: ws, treeId: 't-ctx', nodeId: b.id, readEvents: () => null });
    assert.ok(blocks.includes('<project_memory>') && blocks.endsWith('<background_topic>旁问 · 地址</background_topic>'));
    assert.ok(!blocks.includes('当前树状态') && !blocks.includes('卡片地图大纲'));
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
