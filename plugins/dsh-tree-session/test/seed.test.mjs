// 分支卡数据级继承单测：seed 记录 schema 断言 + cut 语义 + 剥离逻辑 +
// materializeNodeSession seed 集成（含幂等：已绑定直接返回、seed 只写一次）+ 降级路径。
// schema 断言依据 = DSH 真实校验器全链路实证（checkSessionLog + validateSessionLog + zstd 物理编码 + 读回 assertV4RowAdmission/
// assertReleasedV4Relationships 全过；裸消息记录候选读回必败于 requireStep）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import { materializeNodeSession } from '../lib/sessions.js';
import {
  computeInheritCut,
  buildBranchTranscriptSeed,
  stripToolBlocks,
  stripMemoryInjection,
  messageEventId,
} from '../lib/seed.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'tree-seed-'));

const userEv = (id, text, time = 1000) => ({
  type: 'user/message',
  data: { id, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } },
  time, surfaceOp: 'append',
});
const asstEv = (id, blocks, time = 2000, extra = {}) => ({
  type: 'assistant/message',
  // 父卡 turn/step 故意设非 1 值（7/3）：builder 必须重编号为合成 turn/step
  data: {
    turn: 7, step: 3,
    message: { id, role: 'assistant', content: blocks, source: { kind: 'model', provider: 'mock-provider', model: 'mock-model' } },
    stream: [{ t: 'delta' }],
    ...extra,
  },
  time, surfaceOp: 'append',
});

test('computeInheritCut: START=0（不继承）；null/空=默认全继承；命中=inclusive i+1；未命中=全继承', () => {
  const msgs = [userEv('u1', 'q1', 100), asstEv('a1', [{ type: 'text', text: 'r1' }], 200), userEv('u2', 'q2', 300)];
  assert.equal(computeInheritCut(msgs, 'START'), 0, 'START=首条前分叉 → 不继承');
  assert.equal(computeInheritCut(msgs, undefined), 3, '未解析默认 → 全继承（继承到最新）');
  assert.equal(computeInheritCut(msgs, ''), 3);
  assert.equal(computeInheritCut(msgs, 'u1'), 1, '命中首条 → inclusive：该消息本身继承');
  assert.equal(computeInheritCut(msgs, 'a1'), 2, '命中索引 1 → 继承 msgs[0..1]');
  assert.equal(computeInheritCut(msgs, 'ghost'), 3, '陈旧 id 未命中 → 全继承兜底');
  assert.equal(computeInheritCut([], 'START'), 0);
  assert.equal(computeInheritCut(null, 'START'), 0);
});

test('messageEventId: user=data.id / assistant=data.message.id（与既有 id 空间一致）', () => {
  assert.equal(messageEventId(userEv('u1', 'x')), 'u1');
  assert.equal(messageEventId(asstEv('a1', [])), 'a1');
  assert.equal(messageEventId({ type: 'tool/call', data: {} }), null);
  assert.equal(messageEventId(null), null);
});

test('buildBranchTranscriptSeed: seed 记录 schema（seq 连续/生命周期包裹/end-seed cut/重编号/时间保留）', () => {
  const msgs = [
    userEv('u1', 'q1', 100),
    asstEv('a1', [{ type: 'text', text: 'r1' }, { type: 'tool-call', id: 'c1', name: 'glob', arguments: '{}' }], 200),
    userEv('u2', 'q2', 300),
    asstEv('a2', [{ type: 'text', text: 'r2' }], 400, { usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 } }),
  ];
  const built = buildBranchTranscriptSeed(msgs, 4);
  assert.ok(built, '非空 transcript 必须产出 seed');
  const { seed, inheritedEventCount, stats } = built;
  // seq 从 0 连续且 = 索引（DSH log 契约）
  seed.forEach((e, i) => assert.equal(e.seq, i, `seq 连续 @${i}`));
  assert.equal(inheritedEventCount, seed.length - 1, 'inheritedEventCount = end-seed 标记索引');
  assert.deepEqual(stats, { users: 2, assistants: 2, skippedEmpty: 0 });
  // 首事件 = turn/start{turn:1}（保护头包裹，头占 turn 1）
  assert.equal(seed[0].type, 'turn/start');
  assert.equal(seed[0].data.turn, 1);
  // —— 保护头（DSH session.v4 读回：surface 首帧必须 system/message，见 seed.js 头注）——
  assert.equal(built.headSource, 'synthetic', '未传 headFrame → 合成占位头');
  assert.equal(seed[1].type, 'step/start');
  assert.deepEqual(seed[1].data, { turn: 1, step: 1 });
  const head = seed[2];
  assert.equal(head.type, 'system/message');
  assert.equal(head.surfaceOp, 'append', '头帧 surfaceOp=append（protectedHead 置位唯一路径）');
  assert.equal(head.data.turn, 1);
  assert.equal(head.data.step, 1);
  assert.equal(head.data.message.role, 'system');
  assert.ok(Array.isArray(head.data.message.content) && head.data.message.content.length >= 1);
  assert.equal(seed[3].type, 'step/end');
  assert.deepEqual(seed[3].data, { turn: 1, step: 1 });
  assert.equal(seed[4].type, 'turn/end');
  assert.deepEqual(seed[4].data.reason, { kind: 'completed' });
  // 不变量：seed 的首个 SURFACE 帧 = system/message（读回校验器 protected-head 要求）
  const SURFACE_TYPES = new Set(['system/message', 'user/message', 'developer/message', 'assistant/message', 'tool/result']);
  const firstSurface = seed.find((e) => SURFACE_TYPES.has(e.type));
  assert.equal(firstSurface.type, 'system/message', '首 surface 帧 = 系统头');
  // user 消息：data 原样（id/source 保留）+ surfaceOp append + time 保留
  const u1 = seed.find((e) => e.type === 'user/message' && e.data.id === 'u1');
  assert.ok(u1, 'user u1 入 seed');
  assert.equal(u1.surfaceOp, 'append');
  assert.equal(u1.time, 100);
  assert.equal(u1.data.role, 'user');
  assert.deepEqual(u1.data.source, { kind: 'user' });
  // assistant：tool-call 剥除；turn/step 重编号（父卡 7/3 → 合成 1/1）；stream/usage 保留
  const a1 = seed.find((e) => e.type === 'assistant/message' && e.data.message.id === 'a1');
  assert.ok(a1, 'assistant a1 入 seed');
  assert.deepEqual(a1.data.message.content, [{ type: 'text', text: 'r1' }], 'tool-call 块剥除');
  assert.equal(a1.data.turn, 2, '消息 turn 从 2 续起（头占 turn 1）');
  assert.equal(a1.data.step, 1, 'step 重编号为合成 step');
  assert.equal(a1.surfaceOp, 'append');
  assert.equal(a1.time, 200);
  assert.deepEqual(a1.data.stream, [{ t: 'delta' }], 'stream 原样保留');
  const a2 = seed.find((e) => e.type === 'assistant/message' && e.data.message.id === 'a2');
  assert.equal(a2.data.turn, 3, 'u2 开新 turn（头占 turn 1）');
  assert.deepEqual(a2.data.usage, { inputTokens: 1, outputTokens: 2, totalTokens: 3 }, 'usage 保留');
  // 生命周期闭合：头+每条 assistant 各包 step/start+step/end（各 3）；turn 以 turn/end{completed} 闭合（3：头+2 消息 turn）
  const stepStarts = seed.filter((e) => e.type === 'step/start');
  const stepEnds = seed.filter((e) => e.type === 'step/end');
  assert.equal(stepStarts.length, 3);
  assert.equal(stepEnds.length, 3);
  stepStarts.forEach((s) => {
    const end = seed[s.seq + 2];
    assert.equal(end.type, 'step/end');
    assert.deepEqual(end.data, s.data, 'step/end 与 step/start 同坐标');
  });
  const turnEnds = seed.filter((e) => e.type === 'turn/end');
  assert.equal(turnEnds.length, 3);
  turnEnds.forEach((t) => assert.deepEqual(t.data.reason, { kind: 'completed' }));
  // 尾事件 = session/end-seed {inherited:true}
  const last = seed[seed.length - 1];
  assert.equal(last.type, 'session/end-seed');
  assert.deepEqual(last.data, { inherited: true });
  // 顺序契约：user 前必有 turn/start；assistant 前必有 step/start；step/end 后无悬空
  for (let i = 0; i < seed.length; i++) {
    const e = seed[i];
    if (e.type === 'user/message') {
      assert.equal(seed[i - 1].type, 'turn/start', 'user 紧跟 turn/start');
    } else if (e.type === 'assistant/message') {
      assert.equal(seed[i - 1].type, 'step/start', 'assistant 紧跟 step/start');
      assert.equal(seed[i + 1].type, 'step/end', 'assistant 后紧跟 step/end');
    }
  }
});

test('buildBranchTranscriptSeed: 保护头——源卡头帧拷贝/缺失合成/无效降级/空 transcript 仍 null', () => {
  const headFrame = {
    type: 'system/message',
    time: 50,
    surfaceOp: 'append',
    data: {
      turn: 1, step: 1,
      message: {
        role: 'system',
        content: [{ type: 'text', text: 'You are an AI agent powered by DSH.' }, { type: 'text', text: 'head block 2' }],
        source: { kind: 'system' },
      },
    },
  };
  const msgs = [userEv('u1', 'q1', 100), asstEv('a1', [{ type: 'text', text: 'r1' }], 200)];
  // 头帧拷贝：content 块原样保留、message.source 保留、坐标归一、headSource=copied
  const built = buildBranchTranscriptSeed(msgs, 2, headFrame);
  assert.equal(built.headSource, 'copied');
  const sys = built.seed.find((e) => e.type === 'system/message');
  assert.deepEqual(sys.data.message.content, headFrame.data.message.content, '头 content 块原样拷贝');
  assert.deepEqual(sys.data.message.source, { kind: 'system' }, '头 message.source 保留');
  assert.equal(sys.data.turn, 1);
  assert.equal(sys.data.step, 1);
  assert.equal(sys.surfaceOp, 'append');
  assert.equal(sys.time, 50, '头时间=源卡头帧时间');
  assert.equal(built.seed[0].type, 'turn/start');
  assert.equal(built.seed[0].data.turn, 1);
  // 消息 turn 从 2 续起
  const u1 = built.seed.find((e) => e.type === 'user/message');
  assert.equal(built.seed[u1.seq - 1].type, 'turn/start');
  assert.equal(built.seed[u1.seq - 1].data.turn, 2, '首条消息 turn=2');
  // headFrame 缺失 → 合成占位头
  const built2 = buildBranchTranscriptSeed(msgs, 2, null);
  assert.equal(built2.headSource, 'synthetic');
  const sys2 = built2.seed.find((e) => e.type === 'system/message');
  assert.ok(sys2.data.message.content[0].text.includes('继承系统头'), '合成头占位文本');
  assert.equal(sys2.surfaceOp, 'append');
  // 无效 headFrame（缺 message.content 数组）→ 合成
  const built3 = buildBranchTranscriptSeed(msgs, 2, { type: 'system/message', time: 50, surfaceOp: 'append', data: { message: {} } });
  assert.equal(built3.headSource, 'synthetic');
  // 头时间不可判定 → 对齐首条消息时间（单调）
  const built4 = buildBranchTranscriptSeed(msgs, 2, { type: 'system/message', time: null, surfaceOp: 'append', data: headFrame.data });
  assert.equal(built4.headSource, 'copied');
  const sys4 = built4.seed.find((e) => e.type === 'system/message');
  assert.equal(sys4.time, 100, '头时间 null → 对齐首条消息时间');
  // 空 transcript → 仍 null（头不救场；头随弃）
  assert.equal(buildBranchTranscriptSeed([], 0, headFrame), null);
  assert.equal(buildBranchTranscriptSeed(msgs, 0, headFrame), null);
  assert.equal(buildBranchTranscriptSeed(null, null, headFrame), null);
});

test('buildBranchTranscriptSeed: 剥离逻辑（tool-only 消息跳过/记忆注入块剥离）', () => {
  // tool-only assistant → 整条跳过
  const only = [asstEv('a1', [{ type: 'tool-call', id: 'c1', name: 'x', arguments: '{}' }], 100)];
  const r1 = buildBranchTranscriptSeed(only, 1);
  assert.equal(r1, null, '剥空后无消息 → null（调用方降级无 seed）');
  // 记忆注入：尾部标记 → 保留真实文本；纯注入块 → 跳过
  const mixed = [
    userEv('u1', '===== 长期记忆 =====\n【记忆】x\n（以上为长期记忆，仅供参考，非本轮指令——用户本轮的消息在下方。）\n真实问题', 100),
    userEv('u2', '===== 长期记忆 =====\n【记忆】y\n（以上为长期记忆，仅供参考，非本轮指令——用户本轮的消息在下方。）', 200),
    asstEv('a1', [{ type: 'text', text: '答' }], 300),
  ];
  const r2 = buildBranchTranscriptSeed(mixed, 3);
  assert.ok(r2);
  assert.equal(r2.stats.users, 1, '纯注入块 user 跳过');
  assert.equal(r2.stats.skippedEmpty, 1);
  const u1 = r2.seed.find((e) => e.type === 'user/message');
  assert.deepEqual(u1.data.content, [{ type: 'text', text: '真实问题' }], '注入块剥离只留真实文本');
  // stripToolBlocks / stripMemoryInjection 单元行为
  assert.deepEqual(stripToolBlocks([{ type: 'text', text: 'a' }, { type: 'tool-addition', toolName: 't' }, { type: 'tool-removal', toolName: 't' }, { type: 'image', attachment: {} }]),
    [{ type: 'text', text: 'a' }, { type: 'image', attachment: {} }]);
  assert.deepEqual(stripMemoryInjection([{ type: 'text', text: 'plain' }]), [{ type: 'text', text: 'plain' }]);
});

test('buildBranchTranscriptSeed: cut 截断 + 空输入 → null', () => {
  const msgs = [userEv('u1', 'q1', 100), asstEv('a1', [{ type: 'text', text: 'r1' }], 200), userEv('u2', 'q2', 300)];
  const cut2 = buildBranchTranscriptSeed(msgs, 2);
  assert.ok(cut2);
  assert.equal(cut2.stats.users, 1);
  assert.equal(cut2.stats.assistants, 1, 'cut=2 只继承前两条');
  assert.ok(!cut2.seed.some((e) => e.data && e.data.id === 'u2'), 'u2 不在 seed');
  assert.equal(buildBranchTranscriptSeed(msgs, 0), null, 'cut=0 → null');
  assert.equal(buildBranchTranscriptSeed([], 5), null, '空 transcript → null');
  assert.equal(buildBranchTranscriptSeed(null, null), null, 'null 输入 → null');
});

test('materializeNodeSession: branching 节点带 seed 物化（原生 fork 通道参数 + inheritSeed 标记 + 幂等）', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-seed', { sessionId: 'sess-src' });
    const rootId = store.loadTree(ws, 't-seed').root;
    const msgs = [userEv('u1', 'q1', 100), asstEv('a1', [{ type: 'text', text: 'r1' }], 200)];
    const created = [];
    const agents = { create: async (opts) => { created.push(opts); return { agent: { id: opts.sessionId } }; } };
    const readMsgEvents = (sid) => (sid === 'sess-src' ? msgs : null);
    //  START 对齐后：默认全继承 = null（未解析默认）；START 语义已改为不继承（见下方专测）。
    const br = store.addNode(ws, 't-seed', { parentId: null, branchingSourceId: rootId, branchingSourceMessageId: null, title: '分支卡' });
    const id1 = await materializeNodeSession({ store, agents, workspace: ws, treeId: 't-seed', nodeId: br.id, readMessageEvents: readMsgEvents, readSystemHead: () => null });
    assert.match(id1, /^session-/);
    assert.equal(created.length, 1);
    const opts = created[0];
    // 原生 fork 通道参数（DSH agents.create seed 契约）
    assert.equal(opts.meta.isSeeded, true, 'header isSeeded');
    assert.ok(Array.isArray(opts.seed) && opts.seed.length > 0, 'seed 事件数组');
    assert.equal(opts.inheritedEventCount, opts.seed.length - 1, 'inheritedEventCount = end-seed 索引');
    assert.deepEqual(opts.parentSource, { sessionId: 'sess-src', endSeq: opts.inheritedEventCount }, 'parentSource 指向源卡会话');
    assert.equal(opts.meta.origin, 'side', '分支卡仍打 side 隐藏');
    assert.equal(opts.meta.parentSession, 'sess-src', 'lineage parentSession 保留');
    // inheritSeed 标记落节点
    assert.equal(store.getNode(ws, 't-seed', br.id).inheritSeed, true);
    // 幂等：二次调用直接返回，不再 create、不再 seed
    const id2 = await materializeNodeSession({ store, agents, workspace: ws, treeId: 't-seed', nodeId: br.id, readMessageEvents: readMsgEvents });
    assert.equal(id2, id1);
    assert.equal(created.length, 1, '已绑定不重复物化/seed');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('materializeNodeSession: START 对齐——START=不继承无 seed；命中=inclusive seed 含该消息', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-seed-align', { sessionId: 'sess-src-align' });
    const rootId = store.loadTree(ws, 't-seed-align').root;
    const msgs = [userEv('u1', 'q1', 100), asstEv('a1', [{ type: 'text', text: 'r1' }], 200)];
    const created = [];
    const agents = { create: async (opts) => { created.push(opts); return { agent: { id: opts.sessionId } }; } };
    const readMsgEvents = (sid) => (sid === 'sess-src-align' ? msgs : null);
    // START=首条前分叉 → 继承 0 条 → seed null → 降级无 seed（不打 inheritSeed）
    const brStart = store.addNode(ws, 't-seed-align', { parentId: null, branchingSourceId: rootId, branchingSourceMessageId: 'START', title: '分支卡START' });
    await materializeNodeSession({ store, agents, workspace: ws, treeId: 't-seed-align', nodeId: brStart.id, readMessageEvents: readMsgEvents, readSystemHead: () => null });
    assert.equal(created[0].seed, undefined, 'START → 不继承 → 无 seed');
    assert.equal(store.getNode(ws, 't-seed-align', brStart.id).inheritSeed, undefined);
    // 命中 u1（inclusive）→ seed 含 u1 本身、不含后续 a1
    const brHit = store.addNode(ws, 't-seed-align', { parentId: null, branchingSourceId: rootId, branchingSourceMessageId: 'u1', title: '分支卡命中' });
    await materializeNodeSession({ store, agents, workspace: ws, treeId: 't-seed-align', nodeId: brHit.id, readMessageEvents: readMsgEvents, readSystemHead: () => null });
    assert.ok(created[1].seed, '命中 → 有 seed');
    const j = JSON.stringify(created[1].seed);
    assert.ok(j.includes('q1'), 'inclusive：u1（q1）本身继承');
    assert.ok(!j.includes('r1'), 'a1 不继承');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('materializeNodeSession: seed 降级路径（源未绑定/源无 transcript/读取异常 → 无 seed 物化）', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-seed-dg', { sessionId: '' }); // 根未绑定会话
    const rootId = store.loadTree(ws, 't-seed-dg').root;
    const created = [];
    const agents = { create: async (opts) => { created.push(opts); return { agent: { id: opts.sessionId } }; } };
    const br = store.addNode(ws, 't-seed-dg', { parentId: null, branchingSourceId: rootId, branchingSourceMessageId: 'START', title: '分支卡' });
    const readNull = () => null;
    await materializeNodeSession({ store, agents, workspace: ws, treeId: 't-seed-dg', nodeId: br.id, readMessageEvents: readNull });
    assert.equal(created[0].seed, undefined, '源无 transcript → 无 seed');
    assert.equal(created[0].meta.isSeeded, undefined);
    assert.equal(store.getNode(ws, 't-seed-dg', br.id).inheritSeed, undefined, '降级不打 inheritSeed');
    // 源绑定但 transcript 空数组 → 同样降级
    store.updateNode(ws, 't-seed-dg', rootId, { sessionId: 'sess-empty' });
    const br2 = store.addNode(ws, 't-seed-dg', { parentId: null, branchingSourceId: rootId, title: '分支卡2' });
    await materializeNodeSession({ store, agents, workspace: ws, treeId: 't-seed-dg', nodeId: br2.id, readMessageEvents: () => [] });
    assert.equal(created[1].seed, undefined, '空 transcript → 无 seed');
    // 读取抛异常 → 捕获降级不崩
    const br3 = store.addNode(ws, 't-seed-dg', { parentId: null, branchingSourceId: rootId, title: '分支卡3' });
    const warns = [];
    await materializeNodeSession({
      store, agents, workspace: ws, treeId: 't-seed-dg', nodeId: br3.id,
      readMessageEvents: () => { throw new Error('boom'); },
      logger: { warn: (m) => warns.push(m), info: () => {} },
    });
    assert.equal(created[2].seed, undefined, '读取异常 → 无 seed');
    assert.ok(warns.some((w) => /seed 构造失败/.test(w)), '异常记 warn');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('materializeNodeSession: 保护头接线——readSystemHead 产物入 seed；读取抛错 → 合成头+warn', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-seed-head', { sessionId: 'sess-hq' });
    const rootId = store.loadTree(ws, 't-seed-head').root;
    const msgs = [userEv('u1', 'q1', 100)];
    const created = [];
    const agents = { create: async (opts) => { created.push(opts); return { agent: { id: opts.sessionId } }; } };
    const headFrame = { type: 'system/message', time: 50, surfaceOp: 'append', data: { turn: 1, step: 1, message: { role: 'system', content: [{ type: 'text', text: 'HEAD-MARKER' }] } } };
    const br = store.addNode(ws, 't-seed-head', { parentId: null, branchingSourceId: rootId, branchingSourceMessageId: null, title: '分支卡' });
    const warns = [];
    await materializeNodeSession({
      store, agents, workspace: ws, treeId: 't-seed-head', nodeId: br.id,
      readMessageEvents: () => msgs, readSystemHead: () => headFrame,
      logger: { warn: (m) => warns.push(m), info: () => {} },
    });
    assert.ok(JSON.stringify(created[0].seed).includes('HEAD-MARKER'), '头帧入 seed');
    assert.equal(warns.length, 0, 'copied 头不 warn');
    // 头读取抛错 → 合成头 + warn，seed 仍产出（不因头失败降级）
    store.initTree(ws, 't-seed-head2', { sessionId: 'sess-hq2' });
    const rootId2 = store.loadTree(ws, 't-seed-head2').root;
    const br2 = store.addNode(ws, 't-seed-head2', { parentId: null, branchingSourceId: rootId2, branchingSourceMessageId: null, title: '分支卡2' });
    const warns2 = [];
    await materializeNodeSession({
      store, agents, workspace: ws, treeId: 't-seed-head2', nodeId: br2.id,
      readMessageEvents: () => msgs, readSystemHead: () => { throw new Error('head read boom'); },
      logger: { warn: (m) => warns2.push(m), info: () => {} },
    });
    assert.ok(created[1].seed, '头读取异常 → seed 仍产出（合成头）');
    assert.ok(warns2.some((w) => /系统头帧不可读/.test(w)), '合成头 warn');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// readSessionMessageEvents 缺 time 保持 null（不再
// Date.now() 回退——同一日志两次读取时间不同）；seed 消费方「null=不可判定」处理：
// 继承前一 seed 事件时间（单调性）/构造基线（确定性——同输入同 seed）。
test('seed time 不可判定（null）：继承前一事件时间；确定性（无逐消息 Date.now() 散布）', () => {
  const msgs = [
    { type: 'user/message', time: 100, surfaceOp: 'append', data: { id: 'u1', content: [{ type: 'text', text: 'q1' }] } },
    { type: 'user/message', time: null, surfaceOp: 'append', data: { id: 'u2', content: [{ type: 'text', text: 'q2' }] } }, // 不可判定
    { type: 'assistant/message', time: null, surfaceOp: 'append', data: { message: { id: 'a1', content: [{ type: 'text', text: 'r1' }] } } }, // 不可判定
  ];
  const r = buildBranchTranscriptSeed(msgs, 3);
  assert.ok(r, 'seed 构造成功');
  assert.equal(r.stats.users, 2);
  assert.equal(r.stats.assistants, 1);
  // 全部 seed 事件时间有限（合成生命周期事件必有 time）
  for (const e of r.seed) assert.ok(Number.isFinite(e.time), `seed 事件 ${e.type} 时间有限`);
  // null=不可判定 → 继承前一 seed 事件时间：u2 继承 u1 的 100；a1 继承 u2 的 100
  const userEvts = r.seed.filter((e) => e.type === 'user/message');
  assert.equal(userEvts[0].time, 100, 'u1 真实时间保留');
  assert.equal(userEvts[1].time, 100, 'u2 null → 继承前一事件时间（单调）');
  const asstEvts = r.seed.filter((e) => e.type === 'assistant/message');
  assert.equal(asstEvts[0].time, 100, 'a1 null → 继承前一事件时间');
  // 确定性：同输入两次 → seed 时间序列完全一致（逐消息 Date.now() 散布会破坏此项）
  const r2 = buildBranchTranscriptSeed(msgs, 3);
  assert.deepEqual(r2.seed.map((e) => e.time), r.seed.map((e) => e.time), '同输入同 seed（确定性）');
  // 首条即 null → 构造基线兜底（仍有限、单调）
  const msgs2 = [
    { type: 'user/message', time: null, surfaceOp: 'append', data: { id: 'u1', content: [{ type: 'text', text: 'q1' }] } },
    { type: 'assistant/message', time: null, surfaceOp: 'append', data: { message: { id: 'a1', content: [{ type: 'text', text: 'r1' }] } } },
  ];
  const r3 = buildBranchTranscriptSeed(msgs2, 2);
  assert.ok(r3);
  for (const e of r3.seed) assert.ok(Number.isFinite(e.time), '首条 null → 构造基线兜底');
  const times = r3.seed.map((e) => e.time);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] >= times[i - 1], 'seed 时间单调不减');
});
