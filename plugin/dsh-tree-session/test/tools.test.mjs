// tree 工具描述引用提法同步单测（prompt 文案层，不动 execute/schema 数据面）
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTools } from '../lib/tools.js';
import { useTempDshHome } from './_tmp-home.mjs';
// diag 隔离——DSH_HOME → tmp 目录，测试 diag 行不写生产 ~/.dsh/tree-diag.log（原理见 helper 头注）
useTempDshHome();

test('tree_read 描述：引用语法（[<nodeId>]/#<n>）', () => {
  const tools = buildTools({});
  assert.equal(tools.length, 4, '四工具（写工具栈删除：tree_read/tree_consult/tree_lookup_history/tree_digest）');
  const read = tools.find((t) => t.name === 'tree_read');
  assert.ok(read, 'tree_read 存在');
  // description 引用提法与注入面（context-blocks）引用行同一语法
  assert.ok(read.description.includes('引用语法：'), '描述含引用语法标注');
  assert.ok(read.description.includes('[<nodeId>]'), '描述含卡片引用语法');
  assert.ok(read.description.includes('#<n>'), '描述含回合引用语法');
  assert.ok(read.description.includes('卡内真实回合序'), 'n 定义=卡内真实回合序（真实回合模型）');
  // nodeId 参数描述指向引用 id（解析路径：引用 [<nodeId>] → tree_read(what=node, nodeId=…)）
  const nodeIdDesc = read.parameters.properties.nodeId.description;
  assert.ok(nodeIdDesc.includes('[<nodeId>]'), 'nodeId 参数描述指向引用 id');
});

test('buildTools 数据面零回归：schema/execute 结构不受文案改动影响', () => {
  const tools = buildTools({});
  for (const t of tools) {
    assert.equal(typeof t.execute, 'function', `${t.name} execute`);
    assert.ok(t.output?.schema?.type === 'object', `${t.name} output schema`);
  }
  const read = tools.find((t) => t.name === 'tree_read');
  // transcript/outline/search 入 enum（what 参数）。
  assert.deepEqual(read.parameters.properties.what.enum, ['structure', 'node', 'artifacts', 'transcript', 'outline', 'search'], 'what enum 含 transcript/outline/search');
  assert.deepEqual(read.parameters.required ?? [], [], 'tree_read 无必填');
});

// ---- tree_lookup_history（meow-memory 历史查询，lookup_history 语义适配）----

test('tree_lookup_history schema：query 必填 + 只读参数（无写面参数）', () => {
  const tools = buildTools({});
  const lookup = tools.find((t) => t.name === 'tree_lookup_history');
  assert.ok(lookup, 'tree_lookup_history 已注册');
  assert.deepEqual(lookup.parameters.required, ['query'], 'query 必填');
  const props = lookup.parameters.properties;
  assert.ok(props.k && props.project && props.days, 'k/project/days 可选参数');
  // 只读纪律：无 content/level/importance 等写面参数（memory_remember 形态）
  for (const w of ['content', 'level', 'importance', 'keywords', 'status']) {
    assert.equal(props[w], undefined, `写面参数 ${w} 不得出现`);
  }
  assert.ok(lookup.description.includes('只读'), '描述声明只读');
});

test('tree_lookup_history execute：注入解析器三源（memory_search/sqlite/不可用）', async () => {
  const fs2 = await import('node:fs');
  const os2 = await import('node:os');
  const path2 = await import('node:path');
  const store2 = await import('../lib/store.js');
  const ws = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'tree-tools-r13-'));
  try {
    store2.initTree(ws, 'tools-r13', { rootTitle: '根' });
    const exec = { agent: { session: { header: { cwd: ws, id: 'tools-r13' } } } };
    // 注入 mock 解析器（tools 路径形态）
    const lookupA = buildTools({ memorySearch: async (a) => { lookupA.lastArgs = a; return { source: 'memory_search', text: '记忆命中：用户偏好' }; } }).find((t) => t.name === 'tree_lookup_history');
    const outA = await lookupA.execute({ query: '偏好', k: 3 }, exec);
    assert.equal(outA.ok, true);
    assert.equal(outA.source, 'memory_search');
    assert.ok(outA.text.includes('用户偏好'));
    assert.equal(lookupA.lastArgs.k, 3, 'k 透传');
    assert.equal(lookupA.lastArgs.workspace, ws, 'workspace 透传（sqlite 回退要用）');
    // sqlite 路径形态
    const lookupB = buildTools({ memorySearch: async () => ({ source: 'sqlite', hits: [{ level: 'fact', id: 'abc123', content: '事实甲', project: 'dsh', updatedAt: '2026-09-18' }] }) }).find((t) => t.name === 'tree_lookup_history');
    const outB = await lookupB.execute({ query: '事实' }, exec);
    assert.equal(outB.source, 'sqlite');
    assert.equal(outB.hits.length, 1);
    assert.ok(lookupB.output.render({}, outB)[0].text.includes('事实甲'), 'render 列命中');
    // 不可用形态（解析器返回 unavailable / 解析器缺失）
    const lookupC = buildTools({ memorySearch: async () => ({ source: 'unavailable', reason: '被遮蔽且无库' }) }).find((t) => t.name === 'tree_lookup_history');
    const outC = await lookupC.execute({ query: 'x' }, exec);
    assert.equal(outC.ok, false);
    assert.ok(outC.reason.includes('被遮蔽'));
    const lookupD = buildTools({}).find((t) => t.name === 'tree_lookup_history');
    const outD = await lookupD.execute({ query: 'x' }, exec);
    assert.equal(outD.ok, false, '解析器缺失 → 明确不可用不崩');
    // query 缺失 → 抛错
    await assert.rejects(() => lookupA.execute({}, exec), /query 必填/);
  } finally { fs2.rmSync(ws, { recursive: true, force: true }); }
});

// ---- analyst 路由优先级----

test('analyst 路由：当前模型选择优先；选择不可用退显式 config；两者皆无走发现', async () => {
  const fs2 = await import('node:fs');
  const os2 = await import('node:os');
  const path2 = await import('node:path');
  const store2 = await import('../lib/store.js');
  const ws = fs2.mkdtempSync(path2.join(os2.tmpdir(), 'tree-tools-analyst-'));
  try {
    store2.initTree(ws, 'tools-analyst', { rootTitle: '根' });
    const exec = { agent: { session: { header: { cwd: ws, id: 'tools-analyst' } } } };
    const chunks = [{ type: 'text-delta', text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }];
    const mkLlm = () => ({ lastOptions: null, stream(o) { this.lastOptions = o; return (async function* () { for (const c of chunks) yield c; })(); } });
    const consultOf = (tools) => tools.find((t) => t.name === 'tree_consult');

    // ① 当前模型选择优先（question 通道 + understanding 通道同路由）
    const llm1 = mkLlm();
    const t1 = consultOf(buildTools({ llm: llm1, config: { consultProvider: 'cfg-p', consultModel: 'cfg-m' }, resolveCurrentModel: () => ({ provider: 'sel-p', model: 'sel-m' }) }));
    let out = await t1.execute({ question: 'Q' }, exec);
    assert.equal(out.status, 'ok');
    assert.equal(llm1.lastOptions.provider, 'sel-p', '选择 provider 优先于显式 config');
    assert.equal(llm1.lastOptions.model, 'sel-m', '选择 model 优先于显式 config');
    out = await t1.execute({ understanding: '用户自述理解' }, exec);
    assert.equal(out.status, 'ok');
    assert.equal(llm1.lastOptions.provider, 'sel-p', '理解检验通道同路由');
    // ② resolver 返回 null → 显式 config 兜底
    const llm2 = mkLlm();
    const t2 = consultOf(buildTools({ llm: llm2, config: { consultProvider: 'cfg-p', consultModel: 'cfg-m' }, resolveCurrentModel: () => null }));
    await t2.execute({ question: 'Q' }, exec);
    assert.equal(llm2.lastOptions.provider, 'cfg-p');
    assert.equal(llm2.lastOptions.model, 'cfg-m');
    // resolver 抛错 → 同样退显式 config（不崩）
    const llm3 = mkLlm();
    const t3 = consultOf(buildTools({ llm: llm3, config: { consultProvider: 'cfg-p', consultModel: 'cfg-m' }, resolveCurrentModel: () => { throw new Error('svc down'); } }));
    const out3 = await t3.execute({ question: 'Q' }, exec);
    assert.equal(out3.status, 'ok');
    assert.equal(llm3.lastOptions.provider, 'cfg-p');
    // 选择有 provider 无 model → 不采用，退 config
    const llm4 = mkLlm();
    const t4 = consultOf(buildTools({ llm: llm4, config: { consultProvider: 'cfg-p', consultModel: 'cfg-m' }, resolveCurrentModel: () => ({ provider: 'sel-p' }) }));
    await t4.execute({ question: 'Q' }, exec);
    assert.equal(llm4.lastOptions.provider, 'cfg-p');
    // ③ 两者皆无 → 自动发现（末路）
    const llm5 = { lastOptions: null, listProviders: async () => [{ id: 'p-disc' }], listModels: async () => [{ id: 'm-disc' }], stream(o) { this.lastOptions = o; return (async function* () { for (const c of chunks) yield c; })(); } };
    const t5 = consultOf(buildTools({ llm: llm5, resolveCurrentModel: () => null }));
    const out5 = await t5.execute({ question: 'Q' }, exec);
    assert.equal(out5.status, 'ok');
    assert.equal(llm5.lastOptions.provider, 'p-disc', '发现末路 provider');
    assert.equal(llm5.lastOptions.model, 'm-disc', '发现末路 model');
    // 无 resolver（旧接线回归）→ 显式 config 照旧
    const llm6 = mkLlm();
    const t6 = consultOf(buildTools({ llm: llm6, config: { consultProvider: 'cfg-p', consultModel: 'cfg-m' } }));
    await t6.execute({ question: 'Q' }, exec);
    assert.equal(llm6.lastOptions.provider, 'cfg-p');
  } finally { fs2.rmSync(ws, { recursive: true, force: true }); }
});

// ---- tree_read kind 显示按关系字段派生（参照 kind 派生对齐）----

test('deriveKind：summary>branching>parallel>child>root（关系字段派生，不读 kind 字段）', async () => {
  const store = await import('../lib/store.js');
  assert.equal(store.deriveKind(null), 'root');
  assert.equal(store.deriveKind({}), 'root');
  assert.equal(store.deriveKind({ summarySourceId: 's', branchingSourceId: 'b', parallelSourceId: 'p', parentId: 'c' }), 'summary', 'summary 最高优先');
  assert.equal(store.deriveKind({ branchingSourceId: 'b', parallelSourceId: 'p', parentId: 'c' }), 'branching');
  assert.equal(store.deriveKind({ parallelSourceId: 'p', parentId: 'c' }), 'parallel');
  assert.equal(store.deriveKind({ parentId: 'c' }), 'child');
});

test('tree_read：结构渲染 [kind] 按关系字段派生；存储 kind 字段不动；what=node 带 displayKind', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const store = await import('../lib/store.js');
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-tools-kind-'));
  try {
    store.initTree(ws, 'tools-kind', { rootTitle: '根' });
    const root = store.loadTree(ws, 'tools-kind').root;
    store.addNode(ws, 'tools-kind', { parentId: root, title: '子卡' });
    const par = store.addNode(ws, 'tools-kind', { parentId: null, depth: 0, parallelSourceId: root, title: '发散卡' });
    store.addNode(ws, 'tools-kind', { parentId: null, depth: 0, branchingSourceId: root, title: '分支卡' });
    store.addNode(ws, 'tools-kind', { parentId: null, depth: 0, summarySourceId: root, title: '总结卡' });
    const exec = { agent: { session: { header: { cwd: ws, id: 'tools-kind' } } } };
    const read = buildTools({}).find((t) => t.name === 'tree_read');
    const out = await read.execute({ what: 'structure' }, exec);
    const text = read.output.render({}, out)[0].text;
    assert.ok(text.includes('[root]'), 'root');
    assert.ok(text.includes('[child]'), 'child 按 parentId 派生');
    assert.ok(text.includes('[parallel]'), '发散按 parallelSourceId 派生');
    assert.ok(text.includes('[branching]'), '分支按 branchingSourceId 派生');
    assert.ok(text.includes('[summary]'), '总结按 summarySourceId 派生');
    // 存储层 kind 字段不动（只修显示层）：关系节点创建时仍标 'branch'
    assert.equal(store.getNode(ws, 'tools-kind', par.id).kind, 'branch', '存储 kind 不动');
    // treeStructure 值带 displayKind
    assert.equal(out.nodes.find((n) => n.id === par.id).displayKind, 'parallel');
    // what=node 返回带 displayKind
    const outNode = await read.execute({ what: 'node', nodeId: par.id }, exec);
    assert.equal(outNode.ok, true);
    assert.equal(outNode.nodeId, par.id);
    assert.equal(outNode.node.displayKind, 'parallel');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

// ---- tree_digest（蒸馏 agent 接口：三产物编排 + 根/卡片会话树解析正确形态）----

const mkDigestLlm = (text = '### 主题\n摘要内容。') => ({
  listProviders: async () => [{ id: 'p1' }],
  listModels: async () => [{ id: 'm1' }],
  stream: () => (async function* () {
    yield { type: 'text-delta', text };
    yield { type: 'finish', reason: { kind: 'stop' } };
  })(),
});
const DIGEST_CONFIG = { consultProvider: 'p1', consultModel: 'm1' };

test('tree_digest schema：无必填 + period 可选 + 描述含三产物与自动化触发面', () => {
  const tools = buildTools({});
  const d = tools.find((t) => t.name === 'tree_digest');
  assert.ok(d, 'tree_digest 已注册（第 8 个工具）');
  assert.deepEqual(d.parameters.required ?? [], [], '无必填参数');
  assert.ok(d.parameters.properties.period, 'period 可选');
  assert.ok(d.description.includes('树会话记忆') && d.description.includes('项目记忆'), '描述含三产物');
  assert.ok(d.description.includes('自动化任务'), '描述提及自动化任务触发面');
});

test('tree_digest execute：根会话三产物 + 卡片会话 index 反查 + 非树会话拒绝 + 无 llm 拒绝', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const store = await import('../lib/store.js');
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-tools-digest-'));
  try {
    store.initTree(ws, 'tools-digest', { rootTitle: '根' });
    const root = store.loadTree(ws, 'tools-digest').root;
    store.addNode(ws, 'tools-digest', { parentId: root, title: '子卡', summary: '结论甲' });
    const cardNode = store.addNode(ws, 'tools-digest', { parentId: root, title: '卡片' });
    store.setNodeSession(ws, 'tools-digest', cardNode.id, 'card-session-x'); // index：card-session-x → tools-digest
    const tool = buildTools({ llm: mkDigestLlm(), config: DIGEST_CONFIG }).find((t) => t.name === 'tree_digest');
    // 根会话（treeId=sessionId 自有树）
    const execRoot = { agent: { session: { header: { cwd: ws, id: 'tools-digest' } } } };
    const out = await tool.execute({}, execRoot);
    assert.equal(out.ok, true);
    assert.equal(out.treeId, 'tools-digest');
    assert.ok(out.digest.name && out.digest.name.startsWith('digest-week-'), 'digest 产物');
    assert.equal(out.treeMemory.ok, true);
    assert.equal(out.treeMemory.first, true, '树会话记忆首次');
    assert.equal(out.projectMemory.skipped, 'nothing-to-remember', '会话文件不存在 → 无 turn');
    const text = tool.output.render({}, out)[0].text;
    assert.ok(text.includes('周期 digest') && text.includes('树会话记忆') && text.includes('项目记忆'), 'render 三产物行');
    // 卡片会话：treeId≠sessionId → index 反查父树（tree_digest 的正确解析形态）
    const execCard = { agent: { session: { header: { cwd: ws, id: 'card-session-x' } } } };
    const outCard = await tool.execute({}, execCard);
    assert.equal(outCard.ok, true);
    assert.equal(outCard.treeId, 'tools-digest', '卡片会话反查父树');
    // 非树会话 → 拒绝（不自动建树——禁新建树决定）
    const execNone = { agent: { session: { header: { cwd: ws, id: 'session-stranger' } } } };
    await assert.rejects(() => tool.execute({}, execNone), /不属于任何树/);
    // 无 llm → 拒绝（解析前置检查）
    const noLlm = buildTools({}).find((t) => t.name === 'tree_digest');
    await assert.rejects(() => noLlm.execute({}, execRoot), /llm 服务不可用/);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('ctxOf：卡片会话 tree_read 落父树不建垃圾树；根会话如常；工具面不建树（建树归注入面）', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const store = await import('../lib/store.js');
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-tools-ctxof-'));
  try {
    store.initTree(ws, 'tools-ctxof', { rootTitle: '根' });
    const root = store.loadTree(ws, 'tools-ctxof').root;
    const card = store.addNode(ws, 'tools-ctxof', { parentId: root, title: '卡片' });
    store.setNodeSession(ws, 'tools-ctxof', card.id, 'session-card-x'); // index：session-card-x → tools-ctxof
    const read = buildTools({}).find((t) => t.name === 'tree_read');
    // 卡片会话上下文（header.id=卡会话 id ≠ treeId）→ index 反查父树
    const execCard = { agent: { session: { header: { cwd: ws, id: 'session-card-x' } } } };
    const out = await read.execute({ what: 'structure' }, execCard);
    assert.equal(out.treeId, 'tools-ctxof', '卡片会话落父树');
    assert.equal(store.treeExists(ws, 'session-card-x'), false, '不在卡会话 id 下建垃圾树');
    // 根会话上下文（treeId=sessionId）如常
    const execRoot = { agent: { session: { header: { cwd: ws, id: 'tools-ctxof' } } } };
    const out2 = await read.execute({ what: 'structure' }, execRoot);
    assert.equal(out2.treeId, 'tools-ctxof', '根会话如常');
    // 工具面不建树：无树会话 tree_read → 树尚未初始化；建树归注入面 ensureRootNamed
    const execNew = { agent: { session: { header: { cwd: ws, id: 'session-brand-new' } } } };
    await assert.rejects(() => read.execute({ what: 'structure' }, execNew), /树尚未初始化/);
    assert.equal(store.treeExists(ws, 'session-brand-new'), false, '工具面不建树');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('tree_digest：timeoutMs=300000（对齐 tree_consult）+ exec.signal 透传 llm.stream', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const store = await import('../lib/store.js');
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-tools-digest-sig-'));
  try {
    store.initTree(ws, 'tools-digest-sig', { rootTitle: '根' });
    const root = store.loadTree(ws, 'tools-digest-sig').root;
    store.addNode(ws, 'tools-digest-sig', { parentId: root, title: '子卡', summary: '结论甲' });
    // signal 捕获：每次 llm.stream 的 options.signal === exec.signal（runAnalyst 归一 null→undefined，真 signal 透传）
    const captured = [];
    const llm = {
      listProviders: async () => [{ id: 'p1' }],
      listModels: async () => [{ id: 'm1' }],
      stream: (options) => {
        captured.push(options.signal);
        return (async function* () {
          yield { type: 'text-delta', text: '### 主题\n摘要内容。' };
          yield { type: 'finish', reason: { kind: 'stop' } };
        })();
      },
    };
    const tools = buildTools({ llm, config: DIGEST_CONFIG });
    const d = tools.find((t) => t.name === 'tree_digest');
    const consult = tools.find((t) => t.name === 'tree_consult');
    assert.equal(d.timeoutMs, 300000, 'tree_digest timeoutMs 在位');
    assert.equal(consult.timeoutMs, 300000, '对齐基准：tree_consult 300s');
    const ac = new AbortController();
    const exec = { agent: { session: { header: { cwd: ws, id: 'tools-digest-sig' } } }, signal: ac.signal };
    const out = await d.execute({}, exec);
    assert.equal(out.ok, true);
    assert.ok(captured.length >= 1, 'LLM 被调用（digest/treeMemory 产物）');
    for (const s of captured) assert.equal(s, ac.signal, 'exec.signal 透传到每次 llm.stream（蒸馏链取消语义）');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
