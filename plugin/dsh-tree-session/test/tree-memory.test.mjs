// Q 树会话记忆单测（prompt 功能锚点/适配 + 存储往返 + 编排 + 注入升级）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import {
  TREE_MEMORY_FILE,
  treeMemoryPath,
  treeMemoryMetaPath,
  readTreeMemory,
  writeTreeMemory,
  buildTreeMemorySystem,
  buildTreeMemoryUser,
  unwrapMemoryFence,
  updateTreeMemory,
} from '../lib/tree-memory.js';
import { renderSessionMemoryBlock, writeDigest } from '../lib/digest.js';
import { renderTreeStatusText } from '../lib/session.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-tm-'));
}

// mock llm：捕获 stream options（system + user 文本）供断言
const mkLlm = (text, capture) => ({
  stream: (options) => {
    if (capture) {
      capture.system = options.system;
      capture.user = options.messages?.[0]?.content?.[0]?.text ?? '';
    }
    return (async function* () {
      yield { type: 'text-delta', text };
      yield { type: 'finish', reason: { kind: 'stop' } };
    })();
  },
});

const CONFIG = { consultProvider: 'p1', consultModel: 'm1' };

test('树会话记忆 system prompt：功能锚点 + 适配点（想法树语境/消息→条目）', () => {
  const s = buildTreeMemorySystem();
  // 功能锚点（语义等价关键词）
  assert.ok(s.includes('总篇幅控制在约 3000 字以内'), '篇幅上限');
  for (const h of ['## 关于用户', '## 进行中的事项', '## 重要结论与决定', '## 尚未解决的问题', '## 交流约定', '## 近期对话脉络']) {
    assert.ok(s.includes(h), `Q 小节 ${h}`);
  }
  assert.ok(s.includes('整篇重写，不要只输出增量'), '整篇重写纪律');
  assert.ok(s.includes('只输出会话记忆正文本身'), '收尾行');
  assert.ok(s.includes('用第三人称来写'), '第三人称纪律');
  assert.ok(s.includes('某一节没有内容时写「暂无」'), '小节纪律');
  // 适配点（想法树语境映射）
  assert.ok(s.includes('想法树'), '想法树探索语境');
  assert.ok(s.includes('【新的对话条目】'), '消息→条目（输入面=树活动）');
});

test('Q user prompt 组装：当前/更早（仅第一次）/修正/条目四块', () => {
  const u1 = buildTreeMemoryUser({});
  assert.ok(u1.includes('【当前会话记忆】\n（空——这是第一次建立记忆）'), '当前记忆空形态');
  assert.ok(!u1.includes('【更早的历史总结】'), '无 earlier → 无块');
  assert.ok(u1.includes('【新的对话条目】\n（无）'), '条目空形态');
  const u2 = buildTreeMemoryUser({
    current: '## 关于用户\n用户是后端工程师。',
    earlier: { periodLabel: '周总结', periodStart: '2026-09-07', periodEnd: '2026-09-13', title: '上周主线', summary: '上周摘要' },
    corrections: [{ at: '2026-09-14T10:00:00.000Z', title: '卡A', summary: '修正后摘要' }],
    items: [{ index: 1, at: '2026-09-14T10:00:00.000Z', title: '卡A', text: '内容一' }],
  });
  assert.ok(u2.includes('【当前会话记忆】\n## 关于用户'), '当前记忆在位');
  assert.ok(u2.includes('【更早的历史总结】\n【上一次周总结】（2026-09-07 ~ 2026-09-13）'), 'earlier 块 j 标签对齐');
  assert.ok(u2.includes('【需要修正的内容】'), '修正块（近似口径）');
  assert.ok(u2.includes('#1 [2026-09-14T10:00:00.000Z] 卡A'), '条目编号+时间');
});

test('Q 存储往返：写→读（text+updatedAtIso）；缺→null；fence 剥离', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-tm', { rootTitle: '根' });
    assert.equal(readTreeMemory(ws, 't-tm'), null, '无文件 → null');
    const p = writeTreeMemory(ws, 't-tm', '## 关于用户\n用户是后端工程师。');
    assert.equal(path.basename(p), TREE_MEMORY_FILE, '树目录内 session-memory.md');
    assert.equal(p, treeMemoryPath(ws, 't-tm'));
    const m = readTreeMemory(ws, 't-tm');
    assert.ok(m && m.text.includes('后端工程师'));
    assert.ok(Number.isFinite(m.updatedAt), 'mtime ms');
    assert.ok(/^\d{4}-\d{2}-\d{2}T/.test(m.updatedAtIso), 'ISO 形态（与 digest createdAt 可比）');
    // 整篇覆盖（Q 整篇重写语义的存储形态）
    writeTreeMemory(ws, 't-tm', '## 关于用户\n用户是后端工程师，正在做树。');
    assert.ok(readTreeMemory(ws, 't-tm').text.includes('正在做树'), '覆盖式更新');
    assert.equal(unwrapMemoryFence('```markdown\n正文\n```'), '正文', 'fence 剥离');
    assert.equal(unwrapMemoryFence('正文'), '正文', '无 fence 原样');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('Q updateTreeMemory 编排：首次（条目+earlier digest 背景）→ 无增量 skip → since 过滤', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-tmu', { rootTitle: '根' });
    const tree = store.loadTree(ws, 't-tmu');
    // 首次：无条目无 digest → nothing-to-remember（不调 llm）
    const r0 = await updateTreeMemory({ llm: mkLlm('不该被调用'), config: CONFIG, workspace: ws, treeId: 't-tmu' });
    assert.equal(r0.skipped, 'nothing-to-remember');
    // 造增量 + digest 背景（earlier 历史总结来源）
    store.addNode(ws, 't-tmu', { parentId: tree.root, title: '子卡', summary: '结论甲' });
    writeDigest(ws, 'week', [{ title: '上周主线', summary: '上周摘要内容' }], new Date());
    // 首次有增量：写记忆；system=Q 功能锚点；user 含 earlier 块（j 标签）+ 条目
    const capture = {};
    const r1 = await updateTreeMemory({ llm: mkLlm('## 关于用户\n用户在探索树。', capture), config: CONFIG, workspace: ws, treeId: 't-tmu' });
    assert.equal(r1.ok, true);
    assert.equal(r1.first, true);
    assert.ok(fs.existsSync(r1.path));
    assert.ok(capture.system.includes('总篇幅控制在约 3000 字以内'), 'system=Q 功能锚点');
    assert.ok(capture.user.includes('【更早的历史总结】'), '首次带 earlier digest 背景');
    assert.ok(capture.user.includes('【上一次周总结】'), 'earlier 标签 j 对齐');
    assert.ok(capture.user.includes('#1') && capture.user.includes('子卡'), '条目列表');
    // 二次：无新增量 → skip（mtime since）
    const r2 = await updateTreeMemory({ llm: mkLlm('不该被调用'), config: CONFIG, workspace: ws, treeId: 't-tmu' });
    assert.equal(r2.skipped, 'no-increments');
    // 新增量：since=记忆 mtime 过滤（旧条目不进；错开毫秒避边界）
    await new Promise((r) => setTimeout(r, 10));
    store.addNode(ws, 't-tmu', { parentId: tree.root, title: '新子卡', summary: '新结论' });
    const capture2 = {};
    const r3 = await updateTreeMemory({ llm: mkLlm('## 关于用户\n更新了。', capture2), config: CONFIG, workspace: ws, treeId: 't-tmu' });
    assert.equal(r3.ok, true);
    assert.equal(r3.first, false);
    assert.ok(capture2.user.includes('新结论'), '新增量在列');
    assert.ok(!capture2.user.includes('结论甲'), '旧条目被 since 过滤');
    assert.ok(!capture2.user.includes('【更早的历史总结】'), '非首次无 earlier 块');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('Q updateTreeMemory：llm 失败抛出（调用方降级）；缺参抛出', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-tme', { rootTitle: '根' });
    const tree = store.loadTree(ws, 't-tme');
    store.addNode(ws, 't-tme', { parentId: tree.root, title: '子卡', summary: '结论甲' });
    await assert.rejects(
      () => updateTreeMemory({ llm: { stream: () => { throw new Error('llm down'); } }, config: CONFIG, workspace: ws, treeId: 't-tme' }),
      /llm down/,
    );
    await assert.rejects(() => updateTreeMemory({ workspace: ws }), /workspace\/treeId 必填/);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('Q renderSessionMemoryBlock 升级：树记忆整篇优先（host 提示行）/非 host 无提示/无记忆回落 digest/旧签名兼容', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-tmi', { rootTitle: '根' });
    // 无记忆无 digest → 空串不注入
    assert.equal(renderSessionMemoryBlock(ws, 't-tmi', {}), '');
    // 回落：有 digest → 【上一次周总结】段（既有行为）
    writeDigest(ws, 'week', [{ title: '主线', summary: '摘要' }], new Date());
    const fb = renderSessionMemoryBlock(ws, 't-tmi', {});
    assert.ok(fb.includes('【上一次周总结】'), '无树记忆 → digest 回落');
    // 树记忆在 → 整篇优先
  writeTreeMemory(ws, 't-tmi', '## 关于用户\n用户在探索树。\n## 进行中的事项\nC1 迁移。');
    const full = renderSessionMemoryBlock(ws, 't-tmi', {});
    assert.ok(full.includes('用户在探索树。'), '整篇注入');
  assert.ok(full.includes('C1 迁移。'), '整篇不截断（与 digest 回落段的 400 截断不同）');
  assert.ok(full.includes('这份记忆是概括性的——需要原话或更多细节时，用 tree_lookup_history 查阅。'), 'host 提示行（j 语义，工具名映射）');
    assert.ok(!full.includes('【上一次'), '整篇形态取代【上一次X】段');
    assert.ok(full.includes('已吸收截至'), 'coveredUntil=mtime');
    assert.ok(full.includes('<session_memory>') && full.includes('</session_memory>'), '块包裹');
    // 非 host 模式 → 无提示行
    const concise = renderSessionMemoryBlock(ws, 't-tmi', { treeAgentMode: 'concise' });
    assert.ok(!concise.includes('tree_lookup_history 查阅'), '非 host 无提示');
    // 兼容 shim：旧签名 (workspace, config)
    const old = renderSessionMemoryBlock(ws, {});
    assert.ok(old.includes('【上一次周总结】'), '旧签名→config 兼容（treeId=null → digest 回落）');
    // renderTreeStatusText 传 treeId → 整篇进树状态
    const state = renderTreeStatusText(store, ws, 't-tmi', {});
    assert.ok(state.includes('用户在探索树。'), 'tree-state 注入树记忆整篇');
    assert.ok(state.includes('当前树状态'), '树状态主体不受影响');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
// ---- ：per-treeKey 互斥锁内聚 ----

test('updateTreeMemory per-tree 互斥：并发×2 串行（第二路无增量 skip 不重复计费）、后续增量正常吸收', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-tmlock', { rootTitle: '根' });
    const tree = store.loadTree(ws, 't-tmlock');
    store.addNode(ws, 't-tmlock', { parentId: tree.root, title: '子卡', summary: '结论甲' });
    const runLog = [];
    const delay = (ms) => new Promise((r) => setTimeout(r, ms));
    const mkDelayedLlm = (tag) => ({
      stream: () => {
        runLog.push({ tag, phase: 'start' });
        return (async function* () {
          await delay(30);
          runLog.push({ tag, phase: 'end' });
          yield { type: 'text-delta', text: '## 关于用户\n用户在探索树。' };
          yield { type: 'finish', reason: { kind: 'stop' } };
        })();
      },
    });
    const p1 = updateTreeMemory({ llm: mkDelayedLlm('A'), config: CONFIG, workspace: ws, treeId: 't-tmlock' });
    const p2 = updateTreeMemory({ llm: mkDelayedLlm('B'), config: CONFIG, workspace: ws, treeId: 't-tmlock' });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.ok, true);
    assert.equal(r1.first, true);
    // 串行 + 不重复计费：A 的 LLM 恰调一次；B 入锁后游标已推进到 A 的写入时刻 → 无增量 skip。
    // （无锁时两路都读到 current=null、都收集条目、都调 LLM → start 计数=2 失败。）
    assert.equal(r2.skipped, 'no-increments', '第二路无增量 skip（游标已推进到首写时刻）');
    assert.equal(runLog.filter((e) => e.phase === 'start').length, 1, 'LLM 只调一次（串行+不重复计费）');
    assert.equal(runLog[0].tag, 'A', '先入队者先执行');
    // 增量不丢：首写之后的新节点更新 → 第三轮正常收集（游标未跳帧跳过窗口期活动）。
    await new Promise((r) => setTimeout(r, 10));
    store.addNode(ws, 't-tmlock', { parentId: tree.root, title: '新子卡', summary: '结论乙' });
    const capture3 = {};
    const r3 = await updateTreeMemory({ llm: mkLlm('## 关于用户\n更新了。', capture3), config: CONFIG, workspace: ws, treeId: 't-tmlock' });
    assert.equal(r3.ok, true);
    assert.equal(r3.items, 1, '新条目被吸收');
    assert.ok(capture3.user.includes('结论乙'), '新条目在列');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// ---- ：游标=收集时刻（sidecar collectedAt）----

test('tree-memory 游标=收集时刻：LLM 窗口期内的节点更新下轮被吸收（假时钟）', async () => {
  const ws = tmp();
  const realDate = globalThis.Date;
  let fakeNow = realDate.parse('2026-06-01T00:00:00.000Z');
  class FakeDate extends realDate {
    constructor(...args) { if (args.length === 0) super(fakeNow); else super(...args); }
    static now() { return fakeNow; }
  }
  globalThis.Date = FakeDate;
  try {
    store.initTree(ws, 't-r406', { rootTitle: '根' });
    const tree = store.loadTree(ws, 't-r406');
    // 节点 A：updatedAt=T0（假时钟）
    store.addNode(ws, 't-r406', { parentId: tree.root, title: 'A', summary: '内容甲' });
    fakeNow += 1000;
    const T1 = fakeNow; // 第一轮收集时刻
    // llm：窗口期内推进时钟 + 建节点 B（模拟 LLM 窗口期内的树活动）
    const llmMid = {
      stream: () => {
        fakeNow = T1 + 5000;
        store.addNode(ws, 't-r406', { parentId: tree.root, title: 'B', summary: '内容乙' });
        return (async function* () {
          yield { type: 'text-delta', text: '## 关于用户\n第一轮。' };
          yield { type: 'finish', reason: { kind: 'stop' } };
        })();
      },
    };
    const r1 = await updateTreeMemory({ llm: llmMid, config: CONFIG, workspace: ws, treeId: 't-r406' });
    assert.equal(r1.ok, true);
    assert.equal(r1.items, 1, '第一轮收 A');
    // 第二轮：收集时刻 T2；since=sidecar collectedAt=T1 → B（T1+5000 > T1）被吸收
    // （若 since=文件 mtime=写入时刻 T1+5000，B 被过滤——永久跳过）。
    fakeNow = T1 + 10000;
    const capture2 = {};
    const r2 = await updateTreeMemory({ llm: mkLlm('## 关于用户\n第二轮。', capture2), config: CONFIG, workspace: ws, treeId: 't-r406' });
    assert.equal(r2.ok, true);
    assert.equal(r2.items, 1, '第二轮只收 B（A 已覆盖不重喂）');
    assert.ok(capture2.user.includes('内容乙'), '窗口期活动下轮被吸收');
    assert.ok(!capture2.user.includes('内容甲'), '第一轮活动不重复喂');
    // sidecar 落盘形态
    const meta = JSON.parse(fs.readFileSync(treeMemoryMetaPath(ws, 't-r406'), 'utf8'));
    assert.equal(meta.collectedAt, new Date(T1 + 10000).toISOString(), 'sidecar=第二轮收集时刻');
  } finally {
    globalThis.Date = realDate;
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
