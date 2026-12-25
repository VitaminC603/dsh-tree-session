// dsh-tree-session · 版本分叉单测：回合区间/版本选取/cut/seed 装配/START 哨兵/越界拒绝/物化降级。
// 判据：单测 + headless 物化检查。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import { buildBranchTranscriptSeed } from '../lib/seed.js';
import { turnBoundaries, pickVersionEvent, resolveVersionBranch, buildVersionSeedEvents } from '../lib/branch-version.js';
import { materializeNodeSession } from '../lib/sessions.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bv-'));
const ev = (type, id, text) => (type === 'user/message'
  ? { type, time: 1000, data: { id, content: [{ type: 'text', text }] }, surfaceOp: 'append' }
  : { type, time: 2000, data: { message: { id, content: [{ type: 'text', text }] } }, surfaceOp: 'append' });
// 两回合 fixture：turn0=[u1,a1,a2]（两版本），turn1=[u2,a3]
const FIX = [
  ev('user/message', 'u1', '第一个问题'),
  ev('assistant/message', 'a1', '第一个回答版本一'),
  ev('assistant/message', 'a2', '第一个回答版本二'),
  ev('user/message', 'u2', '第二个问题'),
  ev('assistant/message', 'a3', '第二个回答'),
];

test('turnBoundaries：相邻 user/message 定回合区间；无 user → []', () => {
  assert.deepEqual(turnBoundaries(FIX), [{ start: 0, end: 3 }, { start: 3, end: 5 }]);
  assert.deepEqual(turnBoundaries([ev('assistant/message', 'a1', 'x')]), []);
});

test('pickVersionEvent：版本选取（0-based）+ 三路拒绝', () => {
  assert.equal(pickVersionEvent(FIX, 0, 0).event.data.message.id, 'a1');
  assert.equal(pickVersionEvent(FIX, 0, 1).event.data.message.id, 'a2');
  assert.equal(pickVersionEvent(FIX, 1, 0).event.data.message.id, 'a3');
  assert.equal(pickVersionEvent(FIX, 0, 2).code, 'version_out_of_range');
  assert.equal(pickVersionEvent(FIX, 2, 0).code, 'turn_out_of_range');
  assert.equal(pickVersionEvent([ev('user/message', 'u1', 'x'), ev('user/message', 'u2', 'y')], 1, 0).code, 'turn_no_assistant');
});

test('resolveVersionBranch：cut=回合前一条消息 id；首回合 START 哨兵', () => {
  const r0 = resolveVersionBranch(FIX, 0, 0);
  assert.equal(r0.ok, true);
  assert.equal(r0.cutCount, 0);
  assert.equal(r0.cutId, 'START');
  const r1 = resolveVersionBranch(FIX, 1, 0);
  assert.equal(r1.cutCount, 3);
  assert.equal(r1.cutId, 'a2', 'cut=回合首前一条消息 id');
  assert.equal(r1.versionEvent.data.message.id, 'a3');
  assert.equal(resolveVersionBranch(FIX, 1, 1).code, 'version_out_of_range');
  assert.equal(resolveVersionBranch(FIX, 9, 0).code, 'turn_out_of_range');
});

test('seed 装配：继承前缀+版本消息；end-seed 收尾；inheritedEventCount 对齐', () => {
  const seedEvents = buildVersionSeedEvents(FIX, 3, FIX[4]);
  assert.deepEqual(seedEvents.map((e) => e.data.id || (e.data.message && e.data.message.id)), ['u1', 'a1', 'a2', 'a3']);
  const built = buildBranchTranscriptSeed(seedEvents, 4);
  assert.ok(built, 'seed 非空');
  assert.equal(built.stats.users, 1, '继承前缀=turn0 历史（1 条 user）');
  assert.equal(built.stats.assistants, 3, '继承 a1/a2 + 版本 a3');
  assert.equal(built.seed[built.seed.length - 1].type, 'session/end-seed');
  assert.equal(built.inheritedEventCount, built.seed.length - 1);
  assert.ok(JSON.stringify(built.seed).includes('第二个回答'), '版本消息入 seed');
  // 首回合版本分叉：无继承前缀 → seed 仅版本消息包裹，无 user/message
  const b0 = buildBranchTranscriptSeed(buildVersionSeedEvents(FIX, 0, FIX[1]), 1);
  assert.equal(b0.stats.users, 0);
  assert.equal(b0.stats.assistants, 1);
  assert.ok(!b0.seed.some((e) => e.type === 'user/message'), '首回合不继承 user');
});

test('物化版本路径：seed=继承+版本入 agents.create；降级路径无 seed', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'bv-tree', { title: 'T' });
    const rootId = store.loadTree(ws, 'bv-tree').root;
    const rootSessId = store.getNode(ws, 'bv-tree', rootId).sessionId;
    const nVer = store.addNode(ws, 'bv-tree', {
      parentId: rootId, title: '版本卡', branchingSourceId: rootId, branchingSourceMessageId: 'a2',
      branchingTurnIndex: 1, branchingVersionIndex: 0,
    });
    const captured = [];
    const agents = { create: async (opts) => { captured.push(opts); return { agent: { id: 'sess-captured' } }; } };
    const readMsgs = () => FIX;
    const sid = await materializeNodeSession({ store, agents, workspace: ws, treeId: 'bv-tree', nodeId: nVer.id, readMessageEvents: readMsgs, readSystemHead: () => null });
    assert.equal(sid, 'sess-captured');
    const opt = captured[0];
    assert.ok(opt.seed, '版本路径带 seed');
    assert.equal(opt.meta.isSeeded, true);
    assert.ok(JSON.stringify(opt.seed).includes('第二个回答'), '版本消息入 log');
    assert.ok(JSON.stringify(opt.seed).includes('第一个回答版本一'), '继承前缀入 log');
    assert.equal(opt.parentSource.sessionId, rootSessId);
    assert.equal(opt.parentSource.endSeq, opt.inheritedEventCount);
    // 越界版本字段 → 降级无 seed 物化
    const nBad = store.addNode(ws, 'bv-tree', {
      parentId: rootId, title: '越界卡', branchingSourceId: rootId, branchingSourceMessageId: 'START',
      branchingTurnIndex: 9, branchingVersionIndex: 0,
    });
    captured.length = 0;
    await materializeNodeSession({ store, agents, workspace: ws, treeId: 'bv-tree', nodeId: nBad.id, readMessageEvents: readMsgs, readSystemHead: () => null });
    assert.equal(captured[0].seed, undefined, '越界降级无 seed');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('store：版本字段可 patch 持久（RELATION_FIELDS 收录）', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 'bv-patch', { title: 'T' });
    const root = store.loadTree(ws, 'bv-patch').root;
    const n = store.addNode(ws, 'bv-patch', { parentId: root, title: '卡', branchingSourceId: root, branchingTurnIndex: 1, branchingVersionIndex: 2 });
    const got = store.getNode(ws, 'bv-patch', n.id);
    assert.equal(got.branchingTurnIndex, 1);
    assert.equal(got.branchingVersionIndex, 2);
    store.updateNode(ws, 'bv-patch', n.id, { branchingVersionIndex: 3 });
    assert.equal(store.getNode(ws, 'bv-patch', n.id).branchingVersionIndex, 3);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
