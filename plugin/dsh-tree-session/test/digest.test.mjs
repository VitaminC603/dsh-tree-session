// resident 周期摘要单测（周期窗口/增量收集/prompt 组装/落盘读回/注入段/runDigest）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import {
  DIGEST_PERIODS,
  resolveDigestPeriod,
  periodBounds,
  fmtDate,
  collectDigestItemsFor,
  collectSummaryChanges,
  buildDigestSystemPrompt,
  buildDigestUserPrompt,
  parseDigestSegments,
  parseStructuredDigest,
  renderDigestContent,
  writeDigest,
  readLatestDigest,
  renderSessionMemoryBlock,
  runDigest,
  digestMetaPath,
} from '../lib/digest.js';
import { renderTreeStatusText } from '../lib/session.js';
import { useTempDshHome } from './_tmp-home.mjs';
// diag 隔离——DSH_HOME → tmp 目录，测试 diag 行不写生产 ~/.dsh/tree-diag.log（原理见 helper 头注）
useTempDshHome();

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-digest-'));
}

test('resolveDigestPeriod：缺省 week；合法透传；非法收敛', () => {
  assert.equal(resolveDigestPeriod(), 'week');
  assert.equal(resolveDigestPeriod({}), 'week');
  for (const p of DIGEST_PERIODS) assert.equal(resolveDigestPeriod({ digestPeriod: p }), p);
  assert.equal(resolveDigestPeriod({ digestPeriod: 'year' }), 'week');
});

test('periodBounds：week=ISO 周一~周日；month=自然月；semester=半年', () => {
  //  是周三
  const d = new Date(2026, 8, 16);
  const w = periodBounds('week', d);
  assert.equal(w.start, '2026-09-14'); // 周一
  assert.equal(w.end, '2026-09-20'); // 周日
  const m = periodBounds('month', d);
  assert.equal(m.start, '2026-09-01');
  assert.equal(m.end, '2026-09-30');
  const s1 = periodBounds('semester', new Date(2026, 2, 10)); // 3 月 → 上半年
  assert.equal(s1.start, '2026-01-01');
  assert.equal(s1.end, '2026-06-30');
  const s2 = periodBounds('semester', new Date(2025, 9, 10)); // 10 月 → 下半年
  assert.equal(s2.start, '2025-07-01');
  assert.equal(s2.end, '2025-12-31');
  // 周日归上一 ISO 周： 是周日 → 周一仍是 09-14
  const w2 = periodBounds('week', new Date(2026, 8, 20));
  assert.equal(w2.start, '2026-09-14');
  assert.equal(fmtDate(new Date(2026, 0, 5)), '2026-01-05');
});

test('collectDigestItemsFor：_global 条目+节点增量；since 过滤；升序编号', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-dg', { rootTitle: '根' });
    const tree = store.loadTree(ws, 't-dg');
    const n = store.addNode(ws, 't-dg', { parentId: tree.root, title: '子卡', summary: '结论甲' });
    store.summarizeGlobal(ws, { name: 'g-early', content: '早期提炼', treeId: 't-dg' });
    // 手工把早期条目 createdAt 拨旧（since 过滤验证用）
    const idx = JSON.parse(fs.readFileSync(path.join(ws, '.dsh-trees', '_global', 'index.json'), 'utf8'));
    idx.entries[0].createdAt = '2020-01-01T00:00:00.000Z';
    fs.writeFileSync(path.join(ws, '.dsh-trees', '_global', 'index.json'), JSON.stringify(idx));
    // since=2026 年前 → 只取新条目（子卡 + 无 g-early）
    const items = collectDigestItemsFor(ws, { since: '2026-01-01T00:00:00.000Z' });
    assert.ok(items.length >= 1, '有增量条目');
    assert.ok(items.every((it) => it.index >= 1));
    assert.deepEqual(items.map((it) => it.index), items.map((_, i) => i + 1), 'index 连续');
    assert.ok(!items.some((it) => it.name === 'g-early'), 'since 过滤旧条目');
    assert.ok(items.some((it) => it.source === 'node' && it.nodeId === n.id), '节点增量在列');
    assert.ok(!items.some((it) => it.source === 'node' && it.nodeId === tree.root), '根节点不算增量');
    // 无 since → 全量（含 g-early）
    const all = collectDigestItemsFor(ws, {});
    assert.ok(all.some((it) => it.name === 'g-early'), '无 since 全量');
    // 升序
    const ats = all.map((it) => it.at);
    assert.deepEqual(ats, [...ats].sort((a, b) => a.localeCompare(b)), '按 at 升序');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('collectSummaryChanges：pendingCorrections 近似——近期改过 summary 的节点', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-sc', { rootTitle: '根' });
    const tree = store.loadTree(ws, 't-sc');
    const a = store.addNode(ws, 't-sc', { parentId: tree.root, title: '卡A' });
    store.setNodeSummary(ws, 't-sc', a.id, '摘要甲'); // updatedAt 现在
    const b = store.addNode(ws, 't-sc', { parentId: tree.root, title: '卡B' }); // 无 summary
    const future = new Date(Date.now() + 1000).toISOString();
    assert.deepEqual(collectSummaryChanges(ws, { since: new Date(Date.now() - 1000).toISOString() }).map((c) => c.nodeId), [a.id], '只有改过 summary 的节点');
    assert.deepEqual(collectSummaryChanges(ws, { since: future }), [], 'since 未来 → 空');
    assert.ok(b, '卡B 存在（无 summary 不入清单）');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('prompt 组装：【上一次X】接续块+【需要修正的内容】+条目列表；system=q 功能锚点+格式契约', () => {
  const system = buildDigestSystemPrompt();
  assert.ok(system.includes('1~4 个主题段'), '归纳段落数契约（q）');
  assert.ok(system.includes('fromIndex / toIndex'), 'q 结构化字段 fromIndex/toIndex');
  assert.ok(system.includes('extendsPrevious'), 'q 结构化字段 extendsPrevious');
  assert.ok(system.includes('只给结构化结果本身'), 'q 收尾');
  assert.ok(system.includes('JSON 数组') && system.includes('DSH 适配·实现契约'), '格式契约行（适配，非原文）');
  assert.ok(!system.includes('### 段落标题'), 'markdown 小节旧契约移除');
  const user = buildDigestUserPrompt({
    period: 'week',
    previous: { title: '上周主线', summary: '上周摘要', periodStart: '2026-09-07', periodEnd: '2026-09-13' },
    corrections: [{ at: '2026-09-14T10:00:00.000Z', title: '卡A', summary: '修正后摘要' }],
    items: [{ index: 1, at: '2026-09-14T10:00:00.000Z', title: '卡A', text: '内容一' }],
  });
  assert.ok(user.includes('【上一次周总结】（2026-09-07 ~ 2026-09-13）'), '【上一次X】块（j 标签对齐）');
  assert.ok(user.includes('标题：上周主线'), '上一次标题');
  assert.ok(user.includes('【需要修正的内容】'), 'pendingCorrections 近似块');
  assert.ok(user.includes('#1 [2026-09-14T10:00:00.000Z] 卡A'), '条目编号+时间');
  const noPrev = buildDigestUserPrompt({ period: 'month', items: [] });
  assert.ok(!noPrev.includes('【上一次'), '无 previous → 无接续块');
  assert.ok(noPrev.includes('【待总结的条目】'), '待总结块恒在');
});

test('q parseStructuredDigest：合法 JSON/剥代码块/覆盖校验矩阵/extendsPrevious', () => {
  const ok = [
    { title: '甲', summary: '摘要甲', fromIndex: 1, toIndex: 2, extendsPrevious: false },
    { title: '乙', summary: '摘要乙', fromIndex: 3, toIndex: 5, extendsPrevious: true },
  ];
  // 合法：字段+覆盖（1..5 恰好一次连续）
  const r1 = parseStructuredDigest(JSON.stringify(ok), 5);
  assert.ok(r1 && r1.length === 2);
  assert.equal(r1[1].extendsPrevious, true);
  // 代码块包裹
  const r2 = parseStructuredDigest('```json\n' + JSON.stringify(ok) + '\n```', 5);
  assert.ok(r2 && r2.length === 2, 'fence 剥除');
  // 段序错乱 → 重排后覆盖成立
  const r3 = parseStructuredDigest(JSON.stringify([ok[1], ok[0]]), 5);
  assert.ok(r3 && r3[0].fromIndex === 1 && r3[1].fromIndex === 3, '按 fromIndex 重排');
  // 覆盖缝隙 → null
  assert.equal(parseStructuredDigest(JSON.stringify([ok[0], { title: '丙', summary: 'x', fromIndex: 4, toIndex: 5 }]), 5), null, '缝隙 #2 未覆盖');
  // 覆盖重叠 → null
  assert.equal(parseStructuredDigest(JSON.stringify([ok[0], { title: '乙', summary: 'x', fromIndex: 2, toIndex: 5 }]), 5), null, '重叠 #2');
  // 起点非 1 / 终点非 n → null
  assert.equal(parseStructuredDigest(JSON.stringify([{ title: '甲', summary: 'x', fromIndex: 2, toIndex: 5 }]), 5), null, '起点≠1');
  assert.equal(parseStructuredDigest(JSON.stringify([{ title: '甲', summary: 'x', fromIndex: 1, toIndex: 4 }]), 5), null, '终点≠n');
  // 越界 / 非法字段 → null
  assert.equal(parseStructuredDigest(JSON.stringify([{ title: '甲', summary: 'x', fromIndex: 1, toIndex: 9 }]), 5), null, 'toIndex 越界');
  assert.equal(parseStructuredDigest(JSON.stringify([{ title: '甲', summary: 'x', fromIndex: 1.5, toIndex: 5 }]), 5), null, '非整数 index');
  // 字符串数字 index 宽容收编（LLM 常见形态，Number 收编无歧义）
  const rS = parseStructuredDigest(JSON.stringify([{ title: '甲', summary: 'x', fromIndex: '1', toIndex: '5' }]), 5);
  assert.ok(rS && rS[0].fromIndex === 1 && rS[0].toIndex === 5, '字符串数字收编');
  assert.equal(parseStructuredDigest(JSON.stringify([{ title: '', summary: 'x', fromIndex: 1, toIndex: 5 }]), 5), null, '空 title');
  // 非数组 / 空 → null
  assert.equal(parseStructuredDigest('{"a":1}', 5), null);
  assert.equal(parseStructuredDigest('完全没有结构', 5), null);
  // extendsPrevious 缺省 → false（布尔收紧）
  const r4 = parseStructuredDigest(JSON.stringify([{ title: '甲', summary: 'x', fromIndex: 1, toIndex: 1 }]), 1);
  assert.equal(r4[0].extendsPrevious, false);
  // itemCount 未知 → 跳过覆盖校验（基础校验仍执行）
  const r5 = parseStructuredDigest(JSON.stringify(ok), null);
  assert.ok(r5 && r5.length === 2);
});

test('q parseStructuredDigest：单段对象形态收编（真实模型输出形态回归）', () => {
  //  真实捕获：模型对 1 段场景返裸对象而非数组 → 旧解析 null → runDigest 抛错（tree_digest e2e 失败根因）
  const one = { title: '蒸馏测试卡记录', summary: '该条目为一张标记为「蒸馏测试卡」的测试卡片。', fromIndex: 1, toIndex: 1, extendsPrevious: false };
  const r1 = parseStructuredDigest(JSON.stringify(one), 1);
  assert.ok(r1 && r1.length === 1 && r1[0].title === '蒸馏测试卡记录', '单对象收编');
  assert.equal(r1[0].extendsPrevious, false);
  // 散文包裹单对象（{...} 提取）
  const r2 = parseStructuredDigest('归纳结果如下：\n' + JSON.stringify(one) + '\n以上。', 1);
  assert.ok(r2 && r2.length === 1, '散文包裹 {...} 提取');
  // 数组形态回归
  const r3 = parseStructuredDigest(JSON.stringify([one]), 1);
  assert.ok(r3 && r3.length === 1, '数组形态回归');
  // 收编不放松校验：单对象缺 title/summary 仍 null
  assert.equal(parseStructuredDigest(JSON.stringify({ a: 1 }), 1), null);
  // 单对象覆盖越界仍 null
  assert.equal(parseStructuredDigest(JSON.stringify({ ...one, toIndex: 5 }), 1), null);
  // 嵌套数组字段形态（segments/digest 等键下嵌段数组）收编
  const r6 = parseStructuredDigest(JSON.stringify({ segments: [one] }), 1);
  assert.ok(r6 && r6.length === 1 && r6[0].title === '蒸馏测试卡记录', '嵌套数组字段收编');
  // 散文包裹的嵌套对象同款
  const r7 = parseStructuredDigest('结果：\n' + JSON.stringify({ digest: [one] }) + '\n完。', 1);
  assert.ok(r7 && r7.length === 1, '散文嵌套数组收编');
});

test('runDigest：解析失败错误带原始产出摘录（诊断面——本轮调试痛点：原始输出不日志）', async () => {
  const fsMod = await import('node:fs');
  const osMod = await import('node:os');
  const pathMod = await import('node:path');
  const store = await import('../lib/store.js');
  const ws = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'tree-dg-err-'));
  try {
    store.initTree(ws, 't-dg-err', { rootTitle: '根' });
    const tree0 = store.loadTree(ws, 't-dg-err');
    store.addNode(ws, 't-dg-err', { parentId: tree0.root, title: '卡A', summary: '结论甲' });
    const garbage = '完全无结构的散文产出甲乙丙丁';
    const llm = { stream: () => (async function* () { yield { type: 'text-delta', text: garbage }; yield { type: 'finish', reason: { kind: 'stop' } }; })() };
    await assert.rejects(
      () => runDigest({ llm, config: { consultProvider: 'p1', consultModel: 'm1' }, workspace: ws }),
      (e) => /无法解析/.test(String(e.message)) && /原始产出前 200 字/.test(String(e.message)) && String(e.message).includes(garbage.slice(0, 20)),
    );
  } finally { fsMod.rmSync(ws, { recursive: true, force: true }); }
});

test('段落解析/渲染往返；writeDigest+readLatestDigest 读回', () => {
  const ws = tmp();
  try {
    const segments = [
      { title: '主题一', summary: '摘要一内容' },
      { title: '主题二', summary: '摘要二内容' },
    ];
    const content = renderDigestContent(segments);
    assert.deepEqual(parseDigestSegments(content), segments);
    const { name } = writeDigest(ws, 'week', segments, new Date(2026, 8, 18));
    assert.equal(name, 'digest-week-2026-09-18', '条目族命名');
    const latest = readLatestDigest(ws, 'week');
    assert.ok(latest);
    assert.equal(latest.name, name);
    assert.equal(latest.title, '主题一');
    assert.equal(latest.summary, '摘要一内容');
    assert.equal(latest.periodStart, '2026-09-14'); // 09-18 所在 ISO 周
    assert.equal(latest.periodEnd, '2026-09-20');
    assert.equal(readLatestDigest(ws, 'month'), null, 'period 过滤无命中 → null');
    assert.equal(readLatestDigest(tmp(), 'week'), null, '空工作区 → null');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('renderSessionMemoryBlock：session_memory 块+coveredUntilLabel+【上一次X】；截断；无摘要空', () => {
  const ws = tmp();
  try {
    assert.equal(renderSessionMemoryBlock(ws, {}), '', '无摘要 → 空串不注入');
    const longSummary = '很长的摘要'.repeat(200); // 1000 字 → 截断 400
    const { name } = writeDigest(ws, 'week', [{ title: '本周主线', summary: longSummary }], new Date(2026, 8, 18));
    const block = renderSessionMemoryBlock(ws, {});
    assert.ok(block.includes('## 会话记忆（自动注入）'), '注入段标题');
  assert.ok(block.includes('<session_memory>'), 'session_memory 块');
    assert.ok(block.includes('已吸收截至'), 'coveredUntilLabel 适配');
    assert.ok(block.includes('【上一次周总结】（2026-09-14 ~ 2026-09-20）'), '【上一次X】段（j 标签对齐）');
    assert.ok(block.includes('标题：本周主线'), '标题行');
    const m = block.match(/摘要：([^\n]+)/);
    assert.ok(m && m[1].length <= 401, '摘要截断 400');
    assert.ok(name.startsWith('digest-week-'), '条目族');
    // month 档无摘要 → 空
    assert.equal(renderSessionMemoryBlock(ws, { digestPeriod: 'month' }), '');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('renderTreeStatusText 注入：有摘要 → 树状态带会话记忆段；无摘要零回归', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-rt', { rootTitle: '根' });
    const plain = renderTreeStatusText(store, ws, 't-rt');
    assert.ok(!plain.includes('会话记忆'), '无摘要 → 不注入（既有输出零回归）');
    writeDigest(ws, 'week', [{ title: '主线', summary: '摘要' }], new Date());
    const withDigest = renderTreeStatusText(store, ws, 't-rt', {});
    assert.ok(withDigest.includes('## 会话记忆（自动注入）'), '有摘要 → 注入会话记忆段');
    assert.ok(withDigest.includes('【上一次周总结】'), '【上一次X】');
    assert.ok(withDigest.includes('当前树状态'), '树状态主体不受影响');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('runDigest：mock llm 全链路（落盘+计数）；无增量 skipped；llm 失败抛出', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-rd', { rootTitle: '根' });
    const tree = store.loadTree(ws, 't-rd');
    store.addNode(ws, 't-rd', { parentId: tree.root, title: '子卡', summary: '结论甲' });
    const mkLlm = (text) => ({
      stream: () => (async function* () {
        yield { type: 'text-delta', text };
        yield { type: 'finish', reason: { kind: 'stop' } };
      })(),
    });
    const config = { consultProvider: 'p1', consultModel: 'm1' };
    // 无增量（刚建的树，节点 updatedAt=现在，since=30 天前 → 其实有增量；先验证全链路）
    const out = await runDigest({ llm: mkLlm('### 主题一\n子卡得出的结论甲。\n\n### 主题二\n后续计划。'), config, workspace: ws });
    assert.equal(out.ok, true);
    assert.equal(out.segments, 2);
    assert.ok(out.name.startsWith('digest-week-'), '落盘条目族');
    assert.ok(store.readGlobal(ws, out.name).includes('主题一'), '内容可读回');
    // 再跑一次：since=最新摘要 → 无新增量 → skipped
    const out2 = await runDigest({ llm: mkLlm('### x\ny'), config, workspace: ws });
    assert.equal(out2.skipped, 'no-increments', '无增量跳过');
    // llm 失败 → 抛出（调用方降级）——先造一个新增量（否则提前 skipped 不触 llm）
    store.addNode(ws, 't-rd', { parentId: tree.root, title: '新子卡', summary: '新结论' });
    await assert.rejects(
      () => runDigest({ llm: { stream: () => { throw new Error('llm down'); } }, config, workspace: ws }),
      /llm down/,
    );
    // q 结构化 JSON 产出 → 结构化路径采纳（覆盖校验过；落盘仍 markdown 渲染）
    const jsonOut = '[{"title":"本周探索","summary":"新子卡得出的结论。","fromIndex":1,"toIndex":1,"extendsPrevious":false}]';
    const out3 = await runDigest({ llm: mkLlm(jsonOut), config, workspace: ws });
    assert.equal(out3.ok, true);
    assert.equal(out3.segments, 1);
    assert.ok(store.readGlobal(ws, out3.name).includes('本周探索'), 'JSON 产出渲染为 markdown 落盘');
    // 结构化产出但覆盖破坏 + 无 markdown 小节 → 抛出（诚实失败，调用方降级）
    store.addNode(ws, 't-rd', { parentId: tree.root, title: '再一卡', summary: '结论丙' });
    await assert.rejects(
      () => runDigest({ llm: mkLlm('[{"title":"甲","summary":"x","fromIndex":1,"toIndex":99}]'), config, workspace: ws }),
      /无法解析/,
    );
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
// ---- ：游标=收集时刻（sidecar collectedAt）----

test('digest 游标=收集时刻：LLM 窗口期内的节点更新下轮被吸收（假时钟）', async () => {
  const ws = tmp();
  const realDate = globalThis.Date;
  let fakeNow = realDate.parse('2026-06-01T00:00:00.000Z');
  class FakeDate extends realDate {
    constructor(...args) { if (args.length === 0) super(fakeNow); else super(...args); }
    static now() { return fakeNow; }
  }
  globalThis.Date = FakeDate;
  try {
    store.initTree(ws, 't-r406d', { rootTitle: '根' });
    const tree = store.loadTree(ws, 't-r406d');
    store.addNode(ws, 't-r406d', { parentId: tree.root, title: 'A', summary: '内容甲' });
    fakeNow += 1000;
    const T1 = fakeNow; // 第一轮收集时刻
    // llm：窗口期内推进时钟 + 建节点 B
    const llmMid = {
      stream: () => {
        fakeNow = T1 + 5000;
        store.addNode(ws, 't-r406d', { parentId: tree.root, title: 'B', summary: '内容乙' });
        return (async function* () {
          yield { type: 'text-delta', text: '## 主题\n摘要内容。' };
          yield { type: 'finish', reason: { kind: 'stop' } };
        })();
      },
    };
    const r1 = await runDigest({ llm: llmMid, config: { consultProvider: 'p1', consultModel: 'm1' }, workspace: ws });
    assert.equal(r1.ok, true);
    assert.equal(r1.items, 1, '第一轮收 A');
    // 第二轮：since=sidecar week.collectedAt=T1 → B（T1+5000 > T1）被吸收
    // （若 since=上一份 digest createdAt=写入时刻 T1+5000，B 被过滤——永久跳过）。
    fakeNow = T1 + 10000;
    const capture2 = {};
    const llm2 = {
      stream: (options) => {
        capture2.user = options.messages?.[0]?.content?.[0]?.text ?? '';
        return (async function* () {
          yield { type: 'text-delta', text: '## 主题\n更新摘要。' };
          yield { type: 'finish', reason: { kind: 'stop' } };
        })();
      },
    };
    const r2 = await runDigest({ llm: llm2, config: { consultProvider: 'p1', consultModel: 'm1' }, workspace: ws });
    assert.equal(r2.ok, true);
    assert.equal(r2.items, 1, '第二轮只收 B');
    assert.ok(capture2.user.includes('内容乙'), '窗口期活动下轮被吸收');
    assert.ok(!capture2.user.includes('内容甲'), '第一轮活动不重复喂');
    // sidecar 落盘形态
    const meta = JSON.parse(fs.readFileSync(digestMetaPath(ws), 'utf8'));
    assert.equal(meta.week.collectedAt, new Date(T1 + 10000).toISOString(), 'sidecar=第二轮收集时刻');
  } finally {
    globalThis.Date = realDate;
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
