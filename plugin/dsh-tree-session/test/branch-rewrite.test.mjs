// 分支点/源回合消息删除重写单测：
// fake readMsgs 四场景（cut 在 / 被删回溯 / 全删 START / parallel 清空）+ 幂等 + 跳过纪律。
// 回溯锚点：cut 时间 ≤ 分支节点 createdAt（硬上界）；按 log 返回序（=时间序）回溯，
// 取最后一条 time ≤ cap 的消息；全无候选 → "START"。注意：回溯扫整个源 log——
// 源会话里的任何消息（含发散卡的源消息）都是合法 cut 候选，fixture 时间戳须递增（真实 log 契约）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import { rewriteStaleRefs } from '../lib/branch-rewrite.js';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-bwr-')); }

const T0 = 1797650000000; // epoch ms 基准（任意值，仅内部比较）
const iso = (ms) => new Date(ms).toISOString();

// 手工 tree.json：关系节点 createdAt 需精确可控（addNode 的 createdAt 是 now()）。
// 树形：root r1 ← src（源卡，绑 sessionId）；br=分支卡（cut=cut-m2，createdAt=T0+500）；
// pv=发散卡（pm=pm-1，createdAt=T0+500）。关系节点 parentId=null + depth=源.depth
// （对齐 normalizeTopology 迁移后形态，loadTree 零改动不触发 治愈：源都在树内）。
function writeTree(ws, treeId, { cut = 'cut-m2', pmsg = 'pm-1', brCreatedAt = T0 + 500, srcSession = 'src-sess' } = {}) {
  const ts = iso(T0);
  const dir = path.join(store.treesRoot(ws), treeId);
  fs.mkdirSync(dir, { recursive: true });
  const tree = {
    treeId, sessionId: treeId, title: 'T', createdAt: ts, updatedAt: ts,
    root: 'r1', activeNodeId: 'r1',
    nodes: {
      r1: { id: 'r1', parentId: null, depth: 0, kind: 'root', title: 'root', createdAt: ts, updatedAt: ts, sessionId: null },
      src: { id: 'src', parentId: 'r1', depth: 1, kind: 'branch', title: '源卡', createdAt: ts, updatedAt: ts, sessionId: srcSession },
      br: { id: 'br', parentId: null, depth: 1, kind: 'branch', title: '分支卡', createdAt: typeof brCreatedAt === 'number' ? iso(brCreatedAt) : brCreatedAt, updatedAt: ts, sessionId: null, branchingSourceId: 'src', branchingSourceMessageId: cut },
      pv: { id: 'pv', parentId: null, depth: 1, kind: 'branch', title: '发散卡', createdAt: typeof brCreatedAt === 'number' ? iso(brCreatedAt) : brCreatedAt, updatedAt: ts, sessionId: null, parallelSourceId: 'src', parallelSourceMessageId: pmsg },
    },
    order: ['r1', 'src', 'br', 'pv'],
  };
  const p = path.join(dir, 'tree.json');
  fs.writeFileSync(p, JSON.stringify(tree, null, 2));
  return p;
}

const treeJsonPath = (ws, treeId) => path.join(store.treesRoot(ws), treeId, 'tree.json');

// fake readMsgs：只认 'src-sess'，其余 null；带调用计数（验证 log 缓存：同源多关系节点只读一次）。
function fakeReadMsgs(log) {
  const state = { calls: 0 };
  const fn = (sid) => {
    state.calls += 1;
    return sid === 'src-sess' ? log : null;
  };
  return { fn, state };
}

// fixture：源卡 src（绑 src-sess）+ 选区卡 ch（sourceInfo 锚 cut-m2）
// + 无锚卡 ch2（sourceInfo 无 parentMessageId）。
function writeTreeSi(ws, treeId, { srcSession = 'src-sess' } = {}) {
  const ts = iso(T0);
  const dir = path.join(store.treesRoot(ws), treeId);
  fs.mkdirSync(dir, { recursive: true });
  const tree = {
    treeId, sessionId: treeId, title: 'T', createdAt: ts, updatedAt: ts,
    root: 'r1', activeNodeId: 'r1',
    nodes: {
      r1: { id: 'r1', parentId: null, depth: 0, kind: 'root', title: 'root', createdAt: ts, updatedAt: ts, sessionId: null },
      src: { id: 'src', parentId: 'r1', depth: 1, kind: 'branch', title: '源卡', createdAt: ts, updatedAt: ts, sessionId: srcSession },
      ch: { id: 'ch', parentId: 'r1', depth: 1, kind: 'branch', title: '选区卡', createdAt: ts, updatedAt: ts, sessionId: null, sourceInfo: { parentCardId: 'src', parentMessageId: 'cut-m2', sourceText: '选区文本' } },
      ch2: { id: 'ch2', parentId: 'r1', depth: 1, kind: 'branch', title: '无锚卡', createdAt: ts, updatedAt: ts, sessionId: null, sourceInfo: { parentCardId: 'src', sourceText: '无消息锚' } },
    },
    order: ['r1', 'src', 'ch', 'ch2'],
  };
  const p = path.join(dir, 'tree.json');
  fs.writeFileSync(p, JSON.stringify(tree, null, 2));
  return p;
}

test('sourceInfo：parentMessageId 存活→不动；亡→整个 sourceInfo 删除；无 parentMessageId→不动；幂等', () => {
  const ws = tmp();
  try {
    // 场景1：cut-m2 存活 → 零变更
    writeTreeSi(ws, 't-a3-alive');
    const logAlive = [{ id: 'cut-m1', role: 'user', text: 'a', time: T0 + 100 }, { id: 'cut-m2', role: 'assistant', text: 'b', time: T0 + 200 }];
    const res1 = rewriteStaleRefs(store, ws, 't-a3-alive', fakeReadMsgs(logAlive).fn);
    assert.equal(res1.changed, 0, '存活 → 零变更');
    assert.ok(store.loadTree(ws, 't-a3-alive').nodes.ch.sourceInfo, 'sourceInfo 保留');
    // 场景2：cut-m2 亡（只剩 cut-m1）→ ch.sourceInfo 删除；ch2 无 parentMessageId 不动
    writeTreeSi(ws, 't-a3-dead');
    const logDead = [{ id: 'cut-m1', role: 'user', text: 'a', time: T0 + 100 }];
    const res2 = rewriteStaleRefs(store, ws, 't-a3-dead', fakeReadMsgs(logDead).fn);
    assert.equal(res2.changed, 1, '仅 ch 一条重写');
    assert.deepEqual(res2.rewrites, [{ nodeId: 'ch', field: 'sourceInfo', from: 'cut-m2', to: null }]);
    const t2 = store.loadTree(ws, 't-a3-dead');
    assert.equal(t2.nodes.ch.sourceInfo, null, 'sourceInfo 整体删除');
    assert.ok(t2.nodes.ch2.sourceInfo, '无 parentMessageId → 不动');
    const disk2 = JSON.parse(fs.readFileSync(treeJsonPath(ws, 't-a3-dead'), 'utf8'));
    assert.equal(disk2.nodes.ch.sourceInfo, null, '删除落盘');
    // 幂等：二轮零变更
    const res2b = rewriteStaleRefs(store, ws, 't-a3-dead', fakeReadMsgs(logDead).fn);
    assert.equal(res2b.changed, 0, '幂等');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('sourceInfo 跳过纪律：源未物化/无 log/读抛错 → 不臆测不动', () => {
  const ws = tmp();
  try {
    writeTreeSi(ws, 't-a3-skip', { srcSession: null }); // 源卡未物化
    const res = rewriteStaleRefs(store, ws, 't-a3-skip', () => null);
    assert.equal(res.changed, 0, '源未物化 → 跳过');
    assert.ok(store.loadTree(ws, 't-a3-skip').nodes.ch.sourceInfo, 'sourceInfo 保留');
    // 源物化但读抛错 → 跳过不崩
    writeTreeSi(ws, 't-a3-throw');
    const res2 = rewriteStaleRefs(store, ws, 't-a3-throw', () => { throw new Error('boom'); });
    assert.equal(res2.changed, 0, '读抛错 → 跳过');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('场景1 cut 在 → 零变更（branching 与 parallel 都不动，不写盘）', () => {
  const ws = tmp();
  try {
    const p = writeTree(ws, 't-bwr-alive');
    const log = [ // 时间序递增；cut-m2 与 pm-1 都存活
      { id: 'cut-m1', role: 'user', text: 'a', time: T0 + 100 },
      { id: 'cut-m2', role: 'assistant', text: 'b', time: T0 + 200 },
      { id: 'pm-1', role: 'user', text: 'd', time: T0 + 300 },
      { id: 'cut-m3', role: 'user', text: 'c', time: T0 + 400 },
    ];
    const { fn, state } = fakeReadMsgs(log);
    const bytes0 = fs.readFileSync(p);
    const res = rewriteStaleRefs(store, ws, 't-bwr-alive', fn);
    assert.equal(res.changed, 0);
    assert.deepEqual(res.rewrites, []);
    const t = store.loadTree(ws, 't-bwr-alive');
    assert.equal(t.nodes.br.branchingSourceMessageId, 'cut-m2', 'cut 存活不动');
    assert.equal(t.nodes.pv.parallelSourceMessageId, 'pm-1', 'parallel 存活不动');
    assert.deepEqual(fs.readFileSync(p), bytes0, '零变更不写盘');
    assert.equal(state.calls, 1, '同源两关系节点共享一次 log 读取（缓存）');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('场景2 cut 被删 → 回溯最近存活前驱（time ≤ createdAt 上界，晚于创建时间的不取）', () => {
  const ws = tmp();
  try {
    const p = writeTree(ws, 't-bwr-back'); // br.createdAt=T0+500 → cap=T0+500；cut=cut-m2（已删）
    // 原会话时序：cut-m1(100) → cut-m2(200，被删的 cut) → pm-1(600) → cut-m3(900)。
    // 删 cut-m2 后 log=[cut-m1(100), pm-1(600), cut-m3(900)]。
    // cap=500：cut-m1 候选；pm-1(600>500)、cut-m3(900>500) 晚于分支创建 → 不取。
    // 回溯=最后一条候选 → cut-m1（真前驱）。pm-1 在 id 集 → pv 存活不动。
    const log = [
      { id: 'cut-m1', role: 'user', text: 'a', time: T0 + 100 },
      { id: 'pm-1', role: 'user', text: 'd', time: T0 + 600 },
      { id: 'cut-m3', role: 'user', text: 'c', time: T0 + 900 },
    ];
    const { fn } = fakeReadMsgs(log);
    const res = rewriteStaleRefs(store, ws, 't-bwr-back', fn);
    assert.equal(res.changed, 1);
    assert.deepEqual(res.rewrites, [{ nodeId: 'br', field: 'branchingSourceMessageId', from: 'cut-m2', to: 'cut-m1' }]);
    const t = store.loadTree(ws, 't-bwr-back');
    assert.equal(t.nodes.br.branchingSourceMessageId, 'cut-m1', '回溯到最近存活前驱');
    assert.equal(t.nodes.pv.parallelSourceMessageId, 'pm-1', 'parallel 存活不动');
    // 写回落盘 + updatedAt 推进（updateNode 路径）
    const disk = JSON.parse(fs.readFileSync(p, 'utf8'));
    assert.equal(disk.nodes.br.branchingSourceMessageId, 'cut-m1');
    assert.notEqual(disk.nodes.br.updatedAt, iso(T0), 'updateNode 推进 updatedAt');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('场景3 全删 → "START"（空 log / 全部晚于创建时间两变体；parallel 同步清空）', () => {
  const ws = tmp();
  try {
    // 变体 A：空 log（源会话被清空）→ br 全无候选 → START；pv 源消息也无 → 清空
    const pA = writeTree(ws, 't-bwr-start-empty');
    const resA = rewriteStaleRefs(store, ws, 't-bwr-start-empty', fakeReadMsgs([]).fn);
    assert.equal(resA.changed, 2, 'branching→START + parallel→清空');
    const tA = store.loadTree(ws, 't-bwr-start-empty');
    assert.equal(tA.nodes.br.branchingSourceMessageId, 'START');
    assert.equal(tA.nodes.pv.parallelSourceMessageId, null);
    assert.ok(resA.rewrites.some((r) => r.nodeId === 'br' && r.field === 'branchingSourceMessageId' && r.to === 'START'));
    assert.ok(resA.rewrites.some((r) => r.nodeId === 'pv' && r.field === 'parallelSourceMessageId' && r.to === null));
    assert.ok(fs.readFileSync(pA, 'utf8').includes('"START"'), 'START 落盘');
    // 变体 B：log 非空但全部晚于 createdAt（cap=T0+500）→ 无候选 → START
    writeTree(ws, 't-bwr-start-late');
    const logLate = [{ id: 'x1', role: 'user', text: 'late', time: T0 + 600 }];
    const resB = rewriteStaleRefs(store, ws, 't-bwr-start-late', fakeReadMsgs(logLate).fn);
    assert.equal(resB.changed, 2);
    const tB = store.loadTree(ws, 't-bwr-start-late');
    assert.equal(tB.nodes.br.branchingSourceMessageId, 'START', '全部晚于创建时间 → START');
    assert.equal(tB.nodes.pv.parallelSourceMessageId, null);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('场景4 parallel 清空：源消息不在 log → null；存活 → 不动', () => {
  const ws = tmp();
  try {
    // 清空变体：cut 存活（branching 不动），pm-1 不在 log → parallel 清空
    writeTree(ws, 't-bwr-par-clear');
    const log = [
      { id: 'cut-m2', role: 'assistant', text: 'b', time: T0 + 200 }, // cut 存活
    ];
    const res = rewriteStaleRefs(store, ws, 't-bwr-par-clear', fakeReadMsgs(log).fn);
    assert.equal(res.changed, 1);
    assert.deepEqual(res.rewrites, [{ nodeId: 'pv', field: 'parallelSourceMessageId', from: 'pm-1', to: null }]);
    const t = store.loadTree(ws, 't-bwr-par-clear');
    assert.equal(t.nodes.pv.parallelSourceMessageId, null, 'parallel 清空为 null');
    assert.equal(t.nodes.br.branchingSourceMessageId, 'cut-m2', 'branching 不受影响');
    // 存活变体：pm-1 在 log → 不动
    writeTree(ws, 't-bwr-par-alive');
    const log2 = [
      { id: 'cut-m2', role: 'assistant', text: 'b', time: T0 + 200 },
      { id: 'pm-1', role: 'user', text: 'd', time: T0 + 300 },
    ];
    const res2 = rewriteStaleRefs(store, ws, 't-bwr-par-alive', fakeReadMsgs(log2).fn);
    assert.equal(res2.changed, 0);
    assert.equal(store.loadTree(ws, 't-bwr-par-alive').nodes.pv.parallelSourceMessageId, 'pm-1');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('幂等：重写后二次运行零变更零写盘；START 哨兵稳定', () => {
  const ws = tmp();
  try {
    const p = writeTree(ws, 't-bwr-idem');
    // log=[cut-m1(100)]：br 的 cut-m2 已删 → 回溯 cut-m1；pv 的 pm-1 不在 → 清空。
    const log = [{ id: 'cut-m1', role: 'user', text: 'a', time: T0 + 100 }];
    const { fn } = fakeReadMsgs(log);
    const r1 = rewriteStaleRefs(store, ws, 't-bwr-idem', fn);
    assert.equal(r1.changed, 2, '首轮：br 回溯 + pv 清空');
    const bytes1 = fs.readFileSync(p);
    const r2 = rewriteStaleRefs(store, ws, 't-bwr-idem', fn);
    assert.equal(r2.changed, 0, '二轮零变更（新值在 id 集/已清空）');
    assert.deepEqual(r2.rewrites, []);
    assert.deepEqual(fs.readFileSync(p), bytes1, '二轮不写盘');
    const t = store.loadTree(ws, 't-bwr-idem');
    assert.equal(t.nodes.br.branchingSourceMessageId, 'cut-m1');
    assert.equal(t.nodes.pv.parallelSourceMessageId, null);
    // START 哨兵稳定：全删重写为 START 后，二轮不再动（START 永不重写）
    writeTree(ws, 't-bwr-idem-start');
    const empty = fakeReadMsgs([]).fn;
    const s1 = rewriteStaleRefs(store, ws, 't-bwr-idem-start', empty);
    assert.equal(s1.changed, 2);
    assert.equal(store.loadTree(ws, 't-bwr-idem-start').nodes.br.branchingSourceMessageId, 'START');
    const bytesS = fs.readFileSync(treeJsonPath(ws, 't-bwr-idem-start'));
    const s2 = rewriteStaleRefs(store, ws, 't-bwr-idem-start', empty);
    assert.equal(s2.changed, 0, 'START 哨兵不再重写');
    assert.deepEqual(fs.readFileSync(treeJsonPath(ws, 't-bwr-idem-start')), bytesS);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('跳过纪律：源未物化/无 log/读抛错/START 哨兵/无 message id 字段 → 不动不臆测', () => {
  const ws = tmp();
  try {
    // 源卡未物化（sessionId=null）→ readMsgs 不应被调用
    writeTree(ws, 't-bwr-nosrc', { srcSession: null });
    const { fn, state } = fakeReadMsgs([{ id: 'cut-m2', time: T0 + 200 }]);
    let res = rewriteStaleRefs(store, ws, 't-bwr-nosrc', fn);
    assert.equal(res.changed, 0, '源未物化跳过');
    assert.equal(state.calls, 0, '源未物化不读 log');
    let t = store.loadTree(ws, 't-bwr-nosrc');
    assert.equal(t.nodes.br.branchingSourceMessageId, 'cut-m2');
    assert.equal(t.nodes.pv.parallelSourceMessageId, 'pm-1');
    // readMsgs 返回 null（会话文件缺失）→ 跳过
    writeTree(ws, 't-bwr-null');
    res = rewriteStaleRefs(store, ws, 't-bwr-null', () => null);
    assert.equal(res.changed, 0, '无 log 跳过');
    // readMsgs 抛错 → 吞掉不传播、跳过
    writeTree(ws, 't-bwr-throw');
    res = rewriteStaleRefs(store, ws, 't-bwr-throw', () => { throw new Error('boom'); });
    assert.equal(res.changed, 0, '读抛错跳过不崩');
    // START 哨兵：不在 log id 集也不重写
    writeTree(ws, 't-bwr-start-sentinel', { cut: 'START' });
    res = rewriteStaleRefs(store, ws, 't-bwr-start-sentinel', fakeReadMsgs([{ id: 'pm-1', time: T0 + 150 }]).fn);
    assert.equal(res.changed, 0, 'START 哨兵永不重写');
    assert.equal(store.loadTree(ws, 't-bwr-start-sentinel').nodes.br.branchingSourceMessageId, 'START');
    // 无 branchingSourceMessageId / 无 parallelSourceMessageId 字段 → 不动
    const p = writeTree(ws, 't-bwr-nomsg');
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    delete raw.nodes.br.branchingSourceMessageId;
    delete raw.nodes.pv.parallelSourceMessageId;
    fs.writeFileSync(p, JSON.stringify(raw, null, 2));
    res = rewriteStaleRefs(store, ws, 't-bwr-nomsg', fakeReadMsgs([]).fn);
    assert.equal(res.changed, 0, '无 message id 字段不动');
    // 树不存在 → 零变更不抛
    res = rewriteStaleRefs(store, ws, 't-bwr-ghost', fakeReadMsgs([]).fn);
    assert.equal(res.changed, 0, '树不存在零变更');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('退化与边界：createdAt 不可解析 → 取 log 顺序最后一条；缺 time 视同候选', () => {
  const ws = tmp();
  try {
    // createdAt 不可解析（NaN cap）→ 无上界，取 log 顺序最后一条有 id 的消息（pm-1 在集 → pv 不动）
    writeTree(ws, 't-bwr-nan', { brCreatedAt: 'not-a-date' });
    const log = [
      { id: 'cut-m1', role: 'user', text: 'a', time: T0 + 100 },
      { id: 'pm-1', role: 'user', text: 'd', time: T0 + 150 },
      { id: 'cut-m9', role: 'assistant', text: 'z', time: T0 + 900 },
    ];
    const res = rewriteStaleRefs(store, ws, 't-bwr-nan', fakeReadMsgs(log).fn);
    const br = res.rewrites.find((r) => r.nodeId === 'br');
    assert.ok(br, 'br 应被重写');
    assert.equal(br.to, 'cut-m9', 'cap 失效退化=取 log 顺序最后一条');
    assert.equal(res.changed, 1, 'pm-1 存活 → pv 不动');
    // 缺 time（null）→ 无法证明晚于 cut 点，视同候选（宽进）：最后一条缺 time 的成为回溯目标
    writeTree(ws, 't-bwr-notime');
    const log2 = [
      { id: 'cut-m1', role: 'user', text: 'a', time: T0 + 100 },
      { id: 'cut-m2x', role: 'assistant', text: 'b', time: null }, // 缺 time → 候选
    ];
    const res2 = rewriteStaleRefs(store, ws, 't-bwr-notime', fakeReadMsgs(log2).fn);
    assert.equal(res2.rewrites.find((r) => r.nodeId === 'br').to, 'cut-m2x', '缺 time 宽进为候选');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('与 正交：治愈已清关系字段的节点不再被 碰；正常关系节点照常重写', () => {
  const ws = tmp();
  try {
    // 手工树：x1 悬空发散（parallelSourceId 指向不存在节点）→ loadTree 治愈清字段；
    // br 正常分支（源存在）→ 重写 cut。二者互不干扰。
    const ts = iso(T0);
    const dir = path.join(store.treesRoot(ws), 't-bwr-ortho');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'tree.json'), JSON.stringify({
      treeId: 't-bwr-ortho', sessionId: 't-bwr-ortho', title: 'T', createdAt: ts, updatedAt: ts,
      root: 'r1', activeNodeId: 'r1',
      nodes: {
        r1: { id: 'r1', parentId: null, depth: 0, kind: 'root', title: 'root', createdAt: ts, updatedAt: ts, sessionId: null },
        src: { id: 'src', parentId: 'r1', depth: 1, kind: 'branch', title: '源卡', createdAt: ts, updatedAt: ts, sessionId: 'src-sess' },
        x1: { id: 'x1', parentId: null, depth: 1, parallelSourceId: 'gone', parallelSourceMessageId: 'm-gone', title: '悬空发散', createdAt: ts, updatedAt: ts, sessionId: null },
        br: { id: 'br', parentId: null, depth: 1, kind: 'branch', title: '分支卡', createdAt: iso(T0 + 500), updatedAt: ts, sessionId: null, branchingSourceId: 'src', branchingSourceMessageId: 'cut-m2' },
      },
      order: ['r1', 'src', 'x1', 'br'],
    }, null, 2));
    const log = [{ id: 'cut-m1', role: 'user', text: 'a', time: T0 + 100 }];
    const res = rewriteStaleRefs(store, ws, 't-bwr-ortho', fakeReadMsgs(log).fn);
    assert.equal(res.changed, 1, '只重写正常分支节点');
    assert.equal(res.rewrites[0].nodeId, 'br');
    const t = store.loadTree(ws, 't-bwr-ortho');
    assert.ok(t.nodes.x1.healed, '悬空源被孤儿治愈');
    assert.ok(!('parallelSourceMessageId' in t.nodes.x1), '治愈已清 parallel 字段 → 惰性重写不碰');
    assert.equal(t.nodes.br.branchingSourceMessageId, 'cut-m1', '正常分支照常重写');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
