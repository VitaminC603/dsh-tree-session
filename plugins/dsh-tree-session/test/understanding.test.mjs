// 理解检验 digest 单测（prompt 组装/结论解析/store 计数/工具面两通道）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import {
  UNDERSTANDING_CRITERIA,
  buildUnderstandingCheckSystem,
  buildUnderstandingCheckUser,
  parseUnderstandingVerdict,
} from '../lib/understanding.js';
import { buildTools } from '../lib/tools.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-und-'));
}

// ---- prompt 组装（context 态处理 + C 判断标准 + 单行结论）----

test('buildUnderstandingCheck：system 含 C 标准+单行结论契约；user 含 <understanding> 块', () => {
  const system = buildUnderstandingCheckSystem();
  assert.ok(system.includes('理解检验'), '把关人角色');
  assert.ok(system.includes(UNDERSTANDING_CRITERIA), 'C 判断标准全文在位（别自创标准）');
  assert.ok(system.includes('可收入：'), '单行结论契约');
  assert.ok(system.includes('不可收入：'), '单行结论契约');
  assert.ok(system.includes('<conversation>'), 'conversation 态处理');
  assert.ok(system.includes('自成一体'), 'none 态自成一体要求');
  const user = buildUnderstandingCheckUser({ understanding: '惯性是物体对运动状态改变的抵抗' });
  assert.ok(user.includes('<understanding>\n惯性是物体对运动状态改变的抵抗\n</understanding>'), 'eh(e) user 组装');
  assert.ok(!user.includes('<conversation>'), '无 context → 无 conversation 块');
  const withCtx = buildUnderstandingCheckUser({ understanding: 'U', context: '前文讨论' });
  assert.ok(withCtx.startsWith('<conversation>\n前文讨论\n</conversation>'), 'conversation 态前文块');
});

test('parseUnderstandingVerdict：可收入/不可收入/未明确三态', () => {
  const ok = parseUnderstandingVerdict('可收入：机制与因果完整且正确');
  assert.equal(ok.accepted, true);
  assert.equal(ok.verdict, 'accepted');
  assert.equal(ok.reason, '机制与因果完整且正确');
  const no = parseUnderstandingVerdict('不可收入：存在事实性错误，混淆了质量与重量');
  assert.equal(no.accepted, false);
  assert.equal(no.verdict, 'rejected');
  assert.ok(no.reason.includes('事实性错误'));
  const unclear = parseUnderstandingVerdict('我觉得写得还行');
  assert.equal(unclear.verdict, 'unclear');
  assert.equal(unclear.accepted, false);
  assert.equal(parseUnderstandingVerdict('').verdict, 'unclear');
});

// ---- store：digestCount 迁移 + understanding 写入 + 检验回写计数 ----

test('store：digestCount 缺省 0 迁移；understanding 经 updateNode 落字段（setNodeUnderstanding 死导出已删）', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-und', { rootTitle: '根' });
    let tree = store.loadTree(ws, 't-und');
    assert.equal(tree.digestCount, 0, 'initTree 落 digestCount:0');
    // 旧树迁移：手写无 digestCount 的 tree.json → loadTree 内存补 0
    const p = path.join(ws, '.dsh-trees', 't-und', 'tree.json');
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    delete raw.digestCount;
    fs.writeFileSync(p, JSON.stringify(raw));
    tree = store.loadTree(ws, 't-und');
    assert.equal(tree.digestCount, 0, '旧树缺省迁移 0');
    // understanding 写入
    const n = store.addNode(ws, 't-und', { title: '卡', parentId: tree.root });
    store.updateNode(ws, 't-und', n.id, { understanding: '用户自述：惯性的理解' });
    const node = store.getNode(ws, 't-und', n.id);
    assert.equal(node.understanding, '用户自述：惯性的理解');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('recordUnderstandingCheck：accepted 回写 summary+digestCount++；rejected/unclear 回写不计数', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-und2', { rootTitle: '根' });
    const tree = store.loadTree(ws, 't-und2');
    const n = store.addNode(ws, 't-und2', { title: '卡', parentId: tree.root });
    const s1 = store.recordUnderstandingCheck(ws, 't-und2', n.id, { accepted: true, verdict: 'accepted', reason: '机制完整' });
    assert.equal(s1, '可收入：机制完整');
    assert.equal(store.getNode(ws, 't-und2', n.id).summary, '可收入：机制完整');
    assert.equal(store.loadTree(ws, 't-und2').digestCount, 1, 'accepted 计数');
    const s2 = store.recordUnderstandingCheck(ws, 't-und2', n.id, { accepted: false, verdict: 'rejected', reason: '欠严谨' });
    assert.equal(s2, '不可收入：欠严谨');
    assert.equal(store.loadTree(ws, 't-und2').digestCount, 1, 'rejected 不计数');
    const s3 = store.recordUnderstandingCheck(ws, 't-und2', n.id, { verdict: 'unclear', raw: '含糊其辞' });
    assert.ok(s3.includes('未明确'), 'unclear summary');
    assert.equal(store.loadTree(ws, 't-und2').digestCount, 1, 'unclear 不计数');
    const chk = store.getNode(ws, 't-und2', n.id).understandingCheck;
    assert.equal(chk.verdict, 'unclear');
    assert.ok(chk.checkedAt, '检验时间戳');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// ---- 工具面：tree_consult 检验通道----

function mockLlm(chunks) {
  return {
    lastOptions: null,
    stream(options) {
      mockLlm.last = options;
      return (async function* () { for (const c of chunks) yield c; })();
    },
  };
}

test('tree_consult 检验通道：mock analyst 可收入 → accepted+digestCount++；降级不崩不计数', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-tc', { rootTitle: '根' });
    const tree = store.loadTree(ws, 't-tc');
    const n = store.addNode(ws, 't-tc', { title: '理解卡', parentId: tree.root });
    store.updateNode(ws, 't-tc', n.id, { understanding: '惯性是物体对运动状态改变的抵抗' });
    const exec = { agent: { session: { header: { cwd: ws, id: 't-tc' } } } };
    const consult = buildTools({ config: { consultProvider: 'p1', consultModel: 'm1' }, llm: mockLlm([
      { type: 'text-delta', text: '可收入：机制与因果完整且正确' },
      { type: 'finish', reason: { kind: 'stop' } },
    ]) }).find((t) => t.name === 'tree_consult');
    const out = await consult.execute({ understanding: '惯性是物体对运动状态改变的抵抗', nodeId: n.id, context: '前文讨论了牛顿第一定律' }, exec);
    assert.equal(out.status, 'ok');
    assert.equal(out.accepted, true);
    assert.equal(out.verdict, 'accepted');
    assert.equal(store.loadTree(ws, 't-tc').digestCount, 1, 'accepted 计数');
    assert.equal(store.getNode(ws, 't-tc', n.id).summary, '可收入：机制与因果完整且正确');
    // 检验通道用专用 prompt（非 ANALYST_SYSTEM_PROMPT）
    assert.ok(mockLlm.last.system.includes('理解检验'), '检验 system prompt');
    assert.ok(mockLlm.last.messages[0].content[0].text.includes('<understanding>'), '检验 user prompt');
    // 降级路径：llm 抛错 → status degraded + 原因，不崩、不计数
    const brokenTools = buildTools({ config: { consultProvider: 'p1', consultModel: 'm1' }, llm: { stream: () => { throw new Error('boom'); } } });
    const consult2 = brokenTools.find((t) => t.name === 'tree_consult');
    const out2 = await consult2.execute({ understanding: 'X 理解', nodeId: n.id }, exec);
    assert.equal(out2.status, 'degraded');
    assert.ok(out2.reason.includes('boom'), '降级原因记录');
    assert.equal(store.loadTree(ws, 't-tc').digestCount, 1, '降级不计数');
    // 回归：question 通道——无 llm → degraded，不产节点
    const consult3 = buildTools({}).find((t) => t.name === 'tree_consult');
    const nodesBefore = Object.keys(store.loadTree(ws, 't-tc').nodes).length;
    const out3 = await consult3.execute({ question: '测试问题' }, exec);
    assert.equal(out3.status, 'degraded');
    assert.ok(out3.reason, '降级原因记录');
    assert.equal(out3.nodeId, undefined, 'question 通道不建节点');
    assert.equal(Object.keys(store.loadTree(ws, 't-tc').nodes).length, nodesBefore, '节点数不变');
    // question 通道成功路径：reasoning 并入简报交 analyst（不建节点）
    const mockLlm2 = mockLlm([{ type: 'text-delta', text: 'analyst 结论' }, { type: 'finish', reason: { kind: 'stop' } }]);
    const consult4 = buildTools({ config: { consultProvider: 'p1', consultModel: 'm1' }, llm: mockLlm2 }).find((t) => t.name === 'tree_consult');
    const out4 = await consult4.execute({ question: '测试问题', reasoning: '我的初步推演' }, exec);
    assert.equal(out4.status, 'ok');
    assert.ok(mockLlm.last.messages[0].content[0].text.includes('我的初步推演'), 'reasoning 并入简报');
    assert.equal(out4.nodeId, undefined, '成功路径也不建节点');
    // question/understanding 均缺 → 抛错
    await assert.rejects(() => consult3.execute({}, exec), /question 或 understanding 必填/);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
