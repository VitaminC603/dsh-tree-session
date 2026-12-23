// e7 项目会话记忆单测（prompt 功能锚点/适配 + 跨卡片 turn 收集管线 + 编排 + 注入）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import { stripMemoryInjection } from '../lib/message-io.js';
import {
  PROJECT_MEMORY_FILE,
  projectMemoryPath,
  readProjectMemory,
  writeProjectMemory,
  collectTreeTurns,
  buildProjectMemorySystem,
  buildProjectMemoryUser,
  updateProjectMemory,
  renderProjectMemoryBlock,
  readProjectMemoryMeta,
  projectMemoryMetaPath,
} from '../lib/project-memory.js';
import { renderTreeStatusText } from '../lib/session.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-pm-'));
}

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

// 脚本化会话事件（readSessionMessageEvents 同形态：{type, data, time, surfaceOp}）
const ev = (type, text, time) => ({
  type,
  data: type === 'user/message'
    ? { id: null, content: [{ type: 'text', text }] }
    : { id: null, message: { id: null, content: [{ type: 'text', text }] } },
  time,
  surfaceOp: 'append',
});

test('e7 system prompt：功能锚点 + 适配点（想法树项目/引用形态/材料句休眠）', () => {
  const s = buildProjectMemorySystem();
  assert.ok(s.includes('3000 字左右') && s.includes('7500 字'), 'e7 篇幅（回补数字）');
  for (const h of ['## 探索主线', '## 卡片地图', '## 探索轨迹', '## 资料要点', '## 关键结论与未决问题']) {
    assert.ok(s.includes(h), `e7 小节 ${h}`);
  }
  assert.ok(s.includes('整篇重写，不要只输出增量'), '整篇重写纪律');
  assert.ok(s.includes('只输出项目记忆正文本身'), '收尾行');
  assert.ok(s.includes('第一人称视角来写'), '第一人称');
  assert.ok(s.includes('记忆按时间远近分层'), '分层压缩纪律');
  assert.ok(s.includes('某一节没有内容时写「暂无」'), '小节纪律');
  // 适配点
  assert.ok(s.includes('想法树项目'), '项目语境映射为想法树');
  assert.ok(s.includes('[<nodeId>]') && s.includes('[<nodeId>#<n>]'), '引用示例 形态');
  assert.ok(s.includes('有的轮次还会附上'), '材料输入句保留（v1 休眠态，v2 收集）');
});

test('e7 stripMemoryInjection：注入块剥离（喂 LLM 纪律）', () => {
  assert.equal(stripMemoryInjection('===== 长期记忆\n【user】画像 blob\n用户本轮的消息在下方。真实问题'), '真实问题');
  assert.equal(stripMemoryInjection('普通消息'), '普通消息');
  assert.equal(stripMemoryInjection('===== 长期记忆\n纯注入块'), '');
});

test('e7 collectTreeTurns：位置六型矩阵+路径链+seed 跳过+注入剥离+全时序排序', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-pm', { rootTitle: '根' });
    const tree0 = store.loadTree(ws, 't-pm');
    const R = tree0.root;
    const c1 = store.addNode(ws, 't-pm', { id: 'c1000001', parentId: R, title: 'C1卡' });
    const c2 = store.addNode(ws, 't-pm', { id: 'c2000002', parentId: R, title: 'C2卡' });
    const d = store.addNode(ws, 't-pm', { id: 'd1000003', parentId: null, title: '发散卡', parallelSourceId: R, depth: c1.depth });
    const b = store.addNode(ws, 't-pm', { id: 'b1000004', parentId: null, title: '分支卡', branchingSourceId: c1.id, depth: c1.depth });
    const s = store.addNode(ws, 't-pm', { id: 's1000005', parentId: null, title: '总结卡', summarySourceId: c1.id, depth: c1.depth });
    store.setNodeSession(ws, 't-pm', R, 's-root');
    store.setNodeSession(ws, 't-pm', c1.id, 's-c1');
    store.setNodeSession(ws, 't-pm', c2.id, 's-c2');
    store.setNodeSession(ws, 't-pm', d.id, 's-d');
    store.setNodeSession(ws, 't-pm', b.id, 's-b', { inheritSeed: true });
    store.setNodeSession(ws, 't-pm', s.id, 's-s');
    // T0 在全部 addNode 之后捕获（节点 createdAt ≤ T0；seed 过滤边界稳定）
    const T0 = Date.now();
    const inject = '===== 长期记忆\n【user】后端工程师画像 blob\n用户本轮的消息在下方。';
    const eventsMap = {
      's-root': [ev('user/message', inject + '根问题', T0 - 9000), ev('assistant/message', '根回答', T0 - 8900), ev('user/message', '回根提问', T0 - 7000), ev('assistant/message', '根回答2', T0 - 6900)],
      's-c1': [ev('user/message', '子卡问题', T0 - 8000), ev('assistant/message', '子卡回答', T0 - 7900), ev('user/message', '子卡追问', T0 - 7500), ev('assistant/message', '子卡追问回答', T0 - 7400), ev('user/message', '子卡新回合', T0 - 6000), ev('assistant/message', '子卡新回答', T0 - 5900), ev('user/message', '子卡第四轮', T0 + 3000), ev('assistant/message', '子卡四回答', T0 + 3100)],
      's-c2': [ev('user/message', 'C2问题', T0 + 2000), ev('assistant/message', 'C2回答', T0 + 2100)],
      's-d': [ev('user/message', '发散话题', T0 - 6500), ev('assistant/message', '发散回答', T0 - 6400)],
      // 分支卡：继承段（T0-5000/-4900 < createdAt）应被 seed 过滤，只收自己的 turn（T0+1000）
      's-b': [ev('user/message', '继承的旧消息', T0 - 5000), ev('assistant/message', '继承的旧回答', T0 - 4900), ev('user/message', '分支问题', T0 + 1000), ev('assistant/message', '分支回答', T0 + 1100)],
      's-s': [ev('user/message', '总结请求', T0 + 4000), ev('assistant/message', '总结回答', T0 + 4100)],
    };
    const readEvents = (sid) => eventsMap[sid] ?? null;
    const { turns, total, omittedOlder } = collectTreeTurns(ws, 't-pm', { readEvents });
    assert.equal(total, 10, 'seed 继承 turn 被跳过（否则 11）');
    assert.equal(omittedOlder, 0);
    assert.deepEqual(turns.map((t) => t.position), [
      '首轮（起点）',            // R t1
      '新建了子卡片深入',        // C1 t1（prev R）
      '同一张卡片里继续追问',    // C1 t2
      '跳回父卡片',              // R t2（prev C1）
      '发散到相关主题',          // D（prev R，parallelSource=R）
      '切换到其它卡片',          // C1 t3（prev D）
      '分支重来',                // B（prev C1，branchingSource=C1）
      '切换到其它卡片',          // C2（prev B）
      '切换到其它卡片',          // C1 t4（prev C2）
      '建立总结卡收拢',          // S（prev C1，summarySource=C1）
    ], '位置六型矩阵');
    // seed 跳过直证：B 只贡献 1 个 turn（自己的）
    const bTurns = turns.filter((t) => t.nodeId === b.id);
    assert.equal(bTurns.length, 1);
    assert.equal(bTurns[0].userText, '分支问题');
    assert.equal(bTurns[0].time, T0 + 1000);
    // 注入剥离直证：R 首轮用户文本已剥记忆块
    assert.equal(turns[0].userText, '根问题');
    // 路径链（关系节点沿源链上溯）
    assert.equal(turns[0].path, '根');
    assert.equal(turns[4].path, '根 → 发散卡');
    assert.equal(turns[6].path, '根 → C1卡 → 分支卡');
    assert.equal(turns[9].path, '根 → C1卡 → 总结卡');
    // 引用标注要素
    assert.equal(turns[1].nodeId, 'c1000001');
    assert.equal(turns[1].turnNo, 1);
    assert.ok(turns[1].cardTitle === 'C1卡');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('e7 collectTreeTurns：TURN_CAP 截断保留最新+omittedOlder 注记', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-pmc', { rootTitle: '根' });
    const tree0 = store.loadTree(ws, 't-pmc');
    const R = tree0.root;
    const c1 = store.addNode(ws, 't-pmc', { parentId: R, title: '子卡' });
    store.setNodeSession(ws, 't-pmc', c1.id, 's-cap');
    const T0 = Date.now();
    const events = [];
    for (let i = 0; i < 62; i++) {
      events.push(ev('user/message', `问题${i}`, T0 - 62000 + i * 100));
      events.push(ev('assistant/message', `回答${i}`, T0 - 61900 + i * 100));
    }
    const readEvents = (sid) => (sid === 's-cap' ? events : null);
    const { turns, total, omittedOlder } = collectTreeTurns(ws, 't-pmc', { readEvents });
    assert.equal(total, 62);
    assert.equal(omittedOlder, 2, '62-60');
    assert.equal(turns.length, 60);
    assert.equal(turns[0].userText, '问题2', '保留最新 60 轮（丢弃最旧 2 轮）');
    assert.equal(turns[turns.length - 1].userText, '问题61');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('e7 user prompt 组装：当前/新对话块+逐轮标注+截断+上限注记', () => {
  const u1 = buildProjectMemoryUser({});
  assert.ok(u1.includes('【当前项目记忆】\n（空——这是第一次建立记忆）'));
  assert.ok(u1.includes('【新的对话】\n（无）'));
  const longUser = '用户'.repeat(150); // 300 字 > USER_CAP 200
  const longAi = 'AI'.repeat(100); // 200 字 > AI_CAP 120
  const u2 = buildProjectMemoryUser({
    current: '## 探索主线\n旧记忆',
    turns: [{ nodeId: 'abcd1234', turnNo: 3, path: '根 → 卡A', position: '同一张卡片里继续追问', cardTitle: '卡A', time: Date.UTC(2026, 11, 19, 2, 0), userText: longUser, aiText: longAi }],
    omittedOlder: 2,
  });
  assert.ok(u2.includes('另有更早的 2 轮因长度上限未列出'), '上限注记');
  assert.ok(u2.includes('### 回合 [abcd1234#3] · 根 → 卡A'), '回合标注行（引用形态）');
  assert.ok(u2.includes('位置：同一张卡片里继续追问 · 卡片「卡A」'), '位置+卡片标题');
  const uLine = u2.split('\n').find((l) => l.startsWith('用户：'));
  assert.ok(uLine.length <= 205 && uLine.endsWith('…'), 'USER_CAP 截断');
  const aLine = u2.split('\n').find((l) => l.startsWith('AI：'));
  assert.ok(aLine.length <= 125 && aLine.endsWith('…'), 'AI_CAP 截断');
});

test('e7 updateProjectMemory 编排：首次（turn 标注+e7 system）→ 无增量 skip → since 过滤', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-pmo', { rootTitle: '根' });
    const tree0 = store.loadTree(ws, 't-pmo');
    const R = tree0.root;
    store.setNodeSession(ws, 't-pmo', R, 's-o1');
    const T0 = Date.now();
    const eventsMap = {
      's-o1': [ev('user/message', '首轮问题', T0 - 5000), ev('assistant/message', '首轮回答', T0 - 4900)],
    };
    const readEvents = (sid) => eventsMap[sid] ?? null;
    const capture = {};
    const r1 = await updateProjectMemory({ llm: mkLlm('## 探索主线\n用户在探索树。', capture), config: CONFIG, workspace: ws, treeId: 't-pmo', readEvents });
    assert.equal(r1.ok, true);
    assert.equal(r1.first, true);
    assert.equal(r1.turns, 1);
    assert.equal(path.basename(r1.path), PROJECT_MEMORY_FILE);
    assert.ok(fs.existsSync(r1.path));
    assert.ok(capture.system.includes('3000 字左右') && capture.system.includes('7500 字'), 'system=e7 功能锚点');
    assert.ok(capture.user.includes(`[${R}#1]`), 'turn 引用标注（nodeId#回合）');
    assert.ok(capture.user.includes('首轮（起点）') && capture.user.includes('首轮问题'), '位置+用户摘录');
    // 二次：无新 turn → skip
    const r2 = await updateProjectMemory({ llm: mkLlm('不该被调用', capture), config: CONFIG, workspace: ws, treeId: 't-pmo', readEvents });
    assert.equal(r2.skipped, 'no-increments');
    // 新 turn（time > mtime）→ since 过滤只收它；位置=全时序 prev（首轮）→ 同卡追问
    await new Promise((r) => setTimeout(r, 10));
    eventsMap['s-o1'].push(ev('user/message', '二轮问题', Date.now() + 60000), ev('assistant/message', '二轮回答', Date.now() + 60100));
    const capture2 = {};
    const r3 = await updateProjectMemory({ llm: mkLlm('## 探索主线\n更新了。', capture2), config: CONFIG, workspace: ws, treeId: 't-pmo', readEvents });
    assert.equal(r3.ok, true);
    assert.equal(r3.first, false);
    assert.equal(r3.turns, 1);
    assert.ok(capture2.user.includes('二轮问题'), '新 turn 在列');
    assert.ok(!capture2.user.includes('首轮问题'), '旧 turn 被 since 过滤');
    assert.ok(capture2.user.includes('同一张卡片里继续追问'), '位置按全时序 prev 推导');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('e7 updateProjectMemory：llm 失败抛出；缺参抛出；空树 nothing-to-remember', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-pme', { rootTitle: '根' });
    const tree0 = store.loadTree(ws, 't-pme');
    const R = tree0.root;
    store.setNodeSession(ws, 't-pme', R, 's-e1');
    const T0 = Date.now();
    const eventsMap = { 's-e1': [ev('user/message', '问题', T0 - 5000), ev('assistant/message', '回答', T0 - 4900)] };
    const readEvents = (sid) => eventsMap[sid] ?? null;
    await assert.rejects(
      () => updateProjectMemory({ llm: { stream: () => { throw new Error('llm down'); } }, config: CONFIG, workspace: ws, treeId: 't-pme', readEvents }),
      /llm down/,
    );
    await assert.rejects(() => updateProjectMemory({ workspace: ws }), /workspace\/treeId 必填/);
    // 空树（无绑定会话）→ nothing-to-remember
    store.initTree(ws, 't-pme-empty', { rootTitle: '根' });
    const r = await updateProjectMemory({ llm: mkLlm('x'), config: CONFIG, workspace: ws, treeId: 't-pme-empty', readEvents: () => null });
    assert.equal(r.skipped, 'nothing-to-remember');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// sanitizeEvents 已删（旧 reminder/注入剥离预处理，turn-model.collectRealTurns 取代）。
// reminder 不占 turn / 内联块剥离的行为断言保留（collectTreeTurns + eventText 仍承担）。
test('e7 reminder 事件不占 turn / 内联块剥离（turn-model + eventText 路径）', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-rem', { rootTitle: '根' });
    const tree0 = store.loadTree(ws, 't-rem');
    store.setNodeSession(ws, 't-rem', tree0.root, 's-rem');
    const t = Date.now() - 10000;
    const events = [
      ev('user/message', '<system-reminder> Time sampled while preparing turn 1, step 1. </system-reminder>', t), // reminder-only
      ev('user/message', '真实问题', t + 1000),
      ev('assistant/message', '真实回答', t + 2000), // reminder 事件不计 → 回答并入真实问题 turn
      ev('user/message', '真实文本<system-reminder>noise</system-reminder>尾巴', t + 3000), // 内联 → 剥
      ev('assistant/message', '回答二', t + 4000),
      ev('user/message', '', t + 5000), // 无文本 → 不占 turn
    ];
    const { turns } = collectTreeTurns(ws, 't-rem', { readEvents: () => events });
    assert.equal(turns.length, 2, 'reminder/无文本事件不占 turn');
    assert.equal(turns[0].userText, '真实问题');
    assert.equal(turns[0].aiText, '真实回答', 'reminder 事件不计 → 答案并入前一真实 turn');
    assert.ok(turns[1].userText.includes('真实文本') && turns[1].userText.includes('尾巴') && !turns[1].userText.includes('noise'), '内联 reminder 剥离');
    assert.equal(turns[1].aiText, '回答二');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('e7 存储往返 + renderProjectMemoryBlock/renderTreeStatusText 注入', () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-pmb', { rootTitle: '根' });
    assert.equal(readProjectMemory(ws, 't-pmb'), null, '无文件 → null');
    assert.equal(renderProjectMemoryBlock(ws, 't-pmb'), '', '无记忆 → 空串');
    assert.ok(!renderTreeStatusText(store, ws, 't-pmb', {}).includes('项目记忆'), '无记忆 → tree-state 零回归');
    const p = writeProjectMemory(ws, 't-pmb', '## 探索主线\n用户在探索树。');
    assert.equal(path.basename(p), PROJECT_MEMORY_FILE);
    assert.equal(p, projectMemoryPath(ws, 't-pmb'));
    const m = readProjectMemory(ws, 't-pmb');
    assert.ok(m && m.text.includes('用户在探索树。') && Number.isFinite(m.updatedAt));
    const blk = renderProjectMemoryBlock(ws, 't-pmb');
    assert.ok(blk.includes('## 项目记忆（自动注入）'), '块标题');
    assert.ok(blk.includes('<project_memory>') && blk.includes('</project_memory>'), '块包裹');
    assert.ok(blk.includes('用户在探索树。'), '整篇注入');
    assert.ok(blk.includes('已吸收截至'), 'coveredUntil=mtime');
    assert.ok(!blk.includes('tree_lookup_history'), '项目记忆块不带会话记忆提示行');
    const state = renderTreeStatusText(store, ws, 't-pmb', {});
    assert.ok(state.includes('## 项目记忆（自动注入）'), 'tree-state 带项目记忆段');
    assert.ok(state.includes('当前树状态'), '树状态主体不受影响');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
test('v2 指针档：tool 白名单指针+附件指针+cap+user prompt 指针行+prompt 适配行', async () => {
  const fs2 = await import('node:fs');
  const os2 = await import('node:os');
  const path2 = await import('node:path');
  const store2 = await import('../lib/store.js');
  const ws = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'tree-ptr-'));
  try {
    store2.initTree(ws, 't-ptr', { rootTitle: '根' });
    const tree0 = store2.loadTree(ws, 't-ptr');
    store2.setNodeSession(ws, 't-ptr', tree0.root, 's-ptr');
    const ev = (type, time, data) => ({ type, time, data });
    const t0 = Date.now();
    const events = [
      ev('user/message', t0, { content: [{ type: 'text', text: '读这份文档' }, { type: 'image', attachment: { name: 'img.png', bytes: 123 } }] }),
      ev('tool/call', t0 + 1, { name: 'read', arguments: JSON.stringify({ file_path: 'D:/x/y.md' }) }),
      ev('tool/call', t0 + 2, { name: 'tree_read', arguments: JSON.stringify({ nodeId: 'ab12cd34', what: 'node' }) }),
      ev('tool/call', t0 + 3, { name: 'grep', arguments: JSON.stringify({ pattern: 'x' }) }), // 白名单外
      ev('assistant/message', t0 + 4, { message: { content: [{ type: 'text', text: '读完了' }] } }),
    ];
    const { turns } = collectTreeTurns(ws, 't-ptr', { readEvents: () => events });
    assert.equal(turns.length, 1);
    assert.deepEqual(turns[0].pointers, ['attachment image img.png (123 bytes)', 'read D:/x/y.md', 'tree_read node ab12cd34']);
    const user = buildProjectMemoryUser({ turns });
    assert.ok(user.includes('材料指针') && user.includes('read D:/x/y.md') && user.includes('tree_read node ab12cd34'), '指针行进 user prompt');
    assert.ok(!user.includes('grep'), '白名单外工具不成指针');
    // cap
    const many = [ev('user/message', t0, { content: [{ type: 'text', text: 'q' }] })];
    for (let i = 0; i < 10; i++) many.push(ev('tool/call', t0 + i + 1, { name: 'read', arguments: JSON.stringify({ file_path: `f${i}.md` }) }));
    many.push(ev('assistant/message', t0 + 99, { message: { content: [{ type: 'text', text: 'a' }] } }));
    const r2 = collectTreeTurns(ws, 't-ptr', { readEvents: () => many });
    assert.equal(r2.turns[0].pointers.length, 8, 'POINTER_CAP=8');
    assert.equal(r2.turns[0].pointersOmitted, 2);
    // prompt 适配行
    const sys = buildProjectMemorySystem();
    assert.ok(sys.includes('DSH 适配（指针档') && sys.includes('指针形态'), 'prompt 适配行');
  } finally { fs2.rmSync(ws, { recursive: true, force: true }); }
});

test('增量游标：成功才推进 covered；LLM 失败不改旧记忆/旧游标；旧 memory 无 meta 不重喂历史', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-cur', { rootTitle: '根' });
    const tree0 = store.loadTree(ws, 't-cur');
    store.setNodeSession(ws, 't-cur', tree0.root, 's-cur');
    const T0 = Date.now();
    const eventsMap = {
      's-cur': [ev('user/message', '第一问', T0 - 5000), ev('assistant/message', '第一答', T0 - 4900)],
    };
    const readEvents = (sid) => eventsMap[sid] ?? null;
    const llm = (text, cap) => ({
      stream: (options) => {
        if (cap) cap.user = options.messages?.[0]?.content?.[0]?.text ?? '';
        return (async function* () { yield { type: 'text-delta', text }; yield { type: 'finish', reason: { kind: 'stop' } }; })();
      },
    });
    const r1 = await updateProjectMemory({ llm: llm('## 探索主线\nv1'), config: CONFIG, workspace: ws, treeId: 't-cur', readEvents });
    assert.equal(r1.ok, true);
    assert.equal(r1.turns, 1);
    const meta1 = readProjectMemoryMeta(ws, 't-cur');
    assert.equal(meta1.covered[tree0.root], 1, '游标覆盖到 turn1');
    assert.ok(fs.existsSync(projectMemoryMetaPath(ws, 't-cur')));
    // 无新增 → skip，不调 LLM
    const r2 = await updateProjectMemory({ llm: llm('不该调用'), config: CONFIG, workspace: ws, treeId: 't-cur', readEvents });
    assert.equal(r2.skipped, 'no-increments');
    // 新增 turn2，但本次 LLM 失败 → 记忆与游标都保留 v1/1
    eventsMap['s-cur'].push(ev('user/message', '第二问', T0 - 1000), ev('assistant/message', '第二答', T0 - 900));
    await assert.rejects(() => updateProjectMemory({ llm: { stream: () => (async function* () { throw new Error('boom'); })() }, config: CONFIG, workspace: ws, treeId: 't-cur', readEvents }), /boom/);
    assert.ok(readProjectMemory(ws, 't-cur').text.includes('v1'), '旧记忆保留');
    assert.equal(readProjectMemoryMeta(ws, 't-cur').covered[tree0.root], 1, '游标未推进');
    // 重试成功 → 只喂第二问，游标到 2
    const cap = {};
    const r3 = await updateProjectMemory({ llm: llm('## 探索主线\nv2', cap), config: CONFIG, workspace: ws, treeId: 't-cur', readEvents });
    assert.equal(r3.ok, true);
    assert.equal(r3.turns, 1);
    assert.ok(cap.user.includes('第二问') && !cap.user.includes('第一问'), '只喂未吸收增量');
    assert.equal(readProjectMemoryMeta(ws, 't-cur').covered[tree0.root], 2);
    // 旧版 memory.md 无 meta → 迁移为“已吸收到当前”，不重喂历史
    fs.rmSync(projectMemoryMetaPath(ws, 't-cur'), { force: true });
    const r4 = await updateProjectMemory({ llm: llm('不该调用'), config: CONFIG, workspace: ws, treeId: 't-cur', readEvents });
    assert.equal(r4.skipped, 'no-increments');
    assert.equal(r4.migrated, true);
    assert.equal(readProjectMemoryMeta(ws, 't-cur').covered[tree0.root], 2);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('游标：fresh>TURN_CAP 只覆盖实际喂入回合；omittedOlder 丢掉的回合下轮补喂（永久漏记修复）', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-cur65', { rootTitle: '根' });
    const tree0 = store.loadTree(ws, 't-cur65');
    const R = tree0.root;
    store.setNodeSession(ws, 't-cur65', R, 's-cur65');
    const T0 = Date.now();
    const events = [];
    for (let i = 0; i < 65; i++) {
      events.push(ev('user/message', `问题 ${String(i + 1).padStart(3, '0')}`, T0 - 65000 + i * 100));
      events.push(ev('assistant/message', `回答 ${String(i + 1).padStart(3, '0')}`, T0 - 64950 + i * 100));
    }
    const readEvents = (sid) => (sid === 's-cur65' ? events : null);
    const llm = (text, cap) => ({
      stream: (options) => {
        if (cap) cap.user = options.messages?.[0]?.content?.[0]?.text ?? '';
        return (async function* () { yield { type: 'text-delta', text }; yield { type: 'finish', reason: { kind: 'stop' } }; })();
      },
    });
    // 第一轮：65 fresh > TURN_CAP=60 → 只喂最新 60 轮（问题 006..065），问题 001..005 被丢
    const cap1 = {};
    const r1 = await updateProjectMemory({ llm: llm('v1', cap1), config: CONFIG, workspace: ws, treeId: 't-cur65', readEvents });
    assert.equal(r1.ok, true);
    assert.equal(r1.turns, 60, '第一轮喂 60 轮');
    assert.equal(r1.omittedOlder, 5, '丢掉 5 轮');
    assert.ok(!cap1.user.includes('问题 001'), '第一轮未喂问题 001');
    assert.ok(cap1.user.includes('问题 006') && cap1.user.includes('问题 065'), '第一轮喂 006..065');
    // 游标：coveredTurns 精确集合=6..65（001..005 不在内）；watermark=65（实际喂入最大）
    const meta1 = readProjectMemoryMeta(ws, 't-cur65');
    assert.equal(meta1.covered[R], 65);
    assert.ok(meta1.coveredTurns && Array.isArray(meta1.coveredTurns[R]), 'coveredTurns 精确集合已写');
    assert.equal(meta1.coveredTurns[R].length, 60);
    assert.ok(!meta1.coveredTurns[R].includes(1) && !meta1.coveredTurns[R].includes(5), '被丢回合不在已覆盖集');
    assert.ok(meta1.coveredTurns[R].includes(6) && meta1.coveredTurns[R].includes(65));
    // 第二轮：001..005 补喂（watermark=65 会判其已吸收 → 永久漏记）。
    const cap2 = {};
    const r2 = await updateProjectMemory({ llm: llm('v2', cap2), config: CONFIG, workspace: ws, treeId: 't-cur65', readEvents });
    assert.equal(r2.ok, true);
    assert.equal(r2.turns, 5, '第二轮补喂被丢的 5 轮');
    assert.equal(r2.omittedOlder, 0);
    assert.ok(cap2.user.includes('问题 001') && cap2.user.includes('问题 005'), '第二轮喂 001..005');
    assert.ok(!cap2.user.includes('问题 006'), '第二轮不重复喂已吸收回合');
    const meta2 = readProjectMemoryMeta(ws, 't-cur65');
    assert.equal(meta2.coveredTurns[R].length, 65, '第二轮后已覆盖集完整（1..65）');
    // 第三轮：无增量 → skip
    const r3 = await updateProjectMemory({ llm: llm('不该调用', {}), config: CONFIG, workspace: ws, treeId: 't-cur65', readEvents });
    assert.equal(r3.skipped, 'no-increments');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// ---- ：per-treeKey 互斥锁内聚 ----

test('updateProjectMemory per-tree 互斥：并发×2（不经队列）串行执行、两批增量都进最终记忆与 coveredTurns', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-pmlock', { rootTitle: '根' });
    const tree0 = store.loadTree(ws, 't-pmlock');
    const R = tree0.root;
    store.setNodeSession(ws, 't-pmlock', R, 's-lock');
    const T0 = Date.now();
    const mkEvents = (n) => {
      const a = [];
      for (let i = 1; i <= n; i++) {
        a.push(ev('user/message', `T${i}问题`, T0 - (10 - i) * 1000));
        a.push(ev('assistant/message', `T${i}回答`, T0 - (10 - i) * 1000 + 100));
      }
      return a;
    };
    // call1 只见回合 1-3；call2 见回合 1-6（模拟 call1 LLM 窗口期内发生新回合）。
    const events1 = mkEvents(3);
    const events2 = mkEvents(6);
    const runLog = [];
    const delay = (ms) => new Promise((r) => setTimeout(r, ms));
    // 假 llm：延迟 30ms + 把输入中出现的回合号回写进产出——当前记忆块的 MEM:T 与
    // 新对话块的 [#n] 都收（模拟「当前+新回合合并整篇」纪律：上一批增量必须进新版）。
    const mkDelayedLlm = (tag) => ({
      stream: (options) => {
        const user = options.messages?.[0]?.content?.[0]?.text ?? '';
        runLog.push({ tag, phase: 'start' });
        return (async function* () {
          await delay(30);
          // 回合号回写：当前记忆块（MEM:T1,T2,T3 形态）与新对话块（T4问题/T5回答）都收
          const marks = new Set();
          for (const m of user.matchAll(/T(\d+)/g)) marks.add(Number(m[1]));
          runLog.push({ tag, phase: 'end' });
          const sorted = [...marks].sort((a, b) => a - b);
          yield { type: 'text-delta', text: `## 探索主线\nMEM:${sorted.map((m) => 'T' + m).join(',')}` };
          yield { type: 'finish', reason: { kind: 'stop' } };
        })();
      },
    });
    const p1 = updateProjectMemory({ llm: mkDelayedLlm('A'), config: CONFIG, workspace: ws, treeId: 't-pmlock', readEvents: () => events1 });
    const p2 = updateProjectMemory({ llm: mkDelayedLlm('B'), config: CONFIG, workspace: ws, treeId: 't-pmlock', readEvents: () => events2 });
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    // 串行断言：A 的 LLM start→end 之后 B 才 start（无锁时两路并发在途 → aEnd<bStart 失败）。
    const aStart = runLog.findIndex((e) => e.tag === 'A' && e.phase === 'start');
    const aEnd = runLog.findIndex((e) => e.tag === 'A' && e.phase === 'end');
    const bStart = runLog.findIndex((e) => e.tag === 'B' && e.phase === 'start');
    assert.ok(aStart >= 0 && aEnd >= 0 && bStart >= 0, '两路 LLM 都被调用');
    assert.ok(aEnd < bStart, `串行执行（A 结束早于 B 开始）：${JSON.stringify(runLog)}`);
    // 增量不丢：两批回合都进最终记忆（call1 产出 T1-T3；call2 合并当前+新 → T1..T6）
    const finalText = fs.readFileSync(projectMemoryPath(ws, 't-pmlock'), 'utf8');
    for (let i = 1; i <= 6; i++) assert.ok(finalText.includes(`T${i}`), `最终记忆含回合 ${i}`);
    // 游标：coveredTurns 含全部 6 回合（call1 覆盖 1-3；call2 合并 included 4-6）
    const meta = readProjectMemoryMeta(ws, 't-pmlock');
    const set = (meta.coveredTurns && meta.coveredTurns[R]) || [];
    for (let i = 1; i <= 6; i++) assert.ok(set.includes(i), `coveredTurns 含回合 ${i}`);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
