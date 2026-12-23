// analyst 单测（mock llm 服务，纯逻辑，无需 DSH 运行时）
import test from 'node:test';
import assert from 'node:assert/strict';
import { ANALYST_SYSTEM_PROMPT, buildAnalystUserText, resolveAnalystRoute, collectStreamText, runAnalyst } from '../lib/analyst.js';

function makeMockLlm({ providers = [], models = {}, chunks = [] } = {}) {
  const llm = {
    lastOptions: null,
    listProviders: async () => providers,
    listModels: async (p) => models[p] ?? [],
    stream(options) {
      llm.lastOptions = options;
      return (async function* () { for (const c of chunks) yield c; })();
    },
  };
  return llm;
}

test('ANALYST_SYSTEM_PROMPT 非空且含 analyst persona 关键词', () => {
  assert.ok(ANALYST_SYSTEM_PROMPT.length > 50);
  assert.match(ANALYST_SYSTEM_PROMPT, /analyst/);
});

test('buildAnalystUserText: 有/无补充材料', () => {
  const bare = buildAnalystUserText({ question: 'Q1' });
  assert.equal(bare, '## 问题\nQ1');
  const withCtx = buildAnalystUserText({ question: 'Q1', context: '  C1  ' });
  assert.equal(withCtx, '## 问题\nQ1\n\n## 补充材料\nC1');
  assert.equal(buildAnalystUserText({ question: 'Q1', context: '   ' }), bare);
});

test('resolveAnalystRoute: 全显式配置优先，不做发现', () => {
  const llm = makeMockLlm();
  llm.listProviders = async () => { throw new Error('不应被调用'); };
  return resolveAnalystRoute(llm, { consultProvider: 'p1', consultModel: 'm1' })
    .then((r) => assert.deepEqual(r, { provider: 'p1', model: 'm1' }));
});

test('resolveAnalystRoute: 自动发现优先 deepseek-official，否则第一个路由', async () => {
  const llm = makeMockLlm({
    providers: [{ id: 'mock-provider', name: 'B' }, { id: 'deepseek-official', name: 'D' }],
    models: { 'deepseek-official': [{ id: 'deepseek-flash', name: 'F' }, { id: 'other', name: 'O' }] },
  });
  assert.deepEqual(await resolveAnalystRoute(llm, {}), { provider: 'deepseek-official', model: 'deepseek-flash' });
  const llm2 = makeMockLlm({
    providers: [{ id: 'only-one', name: 'X' }],
    models: { 'only-one': [{ id: 'm-x', name: 'MX' }] },
  });
  assert.deepEqual(await resolveAnalystRoute(llm2, {}), { provider: 'only-one', model: 'm-x' });
});

test('resolveAnalystRoute: 无路由/发现异常 → null（不抛）', async () => {
  assert.equal(await resolveAnalystRoute(makeMockLlm(), {}), null);
  const broken = {
    listProviders: async () => { throw new Error('boom'); },
    listModels: async () => [],
  };
  assert.equal(await resolveAnalystRoute(broken, {}), null);
});

test('resolveAnalystRoute: 部分显式（只给 model）配合发现', async () => {
  const llm = makeMockLlm({
    providers: [{ id: 'p9', name: 'P' }],
    models: { p9: [{ id: 'auto', name: 'A' }, { id: 'explicit', name: 'E' }] },
  });
  assert.deepEqual(await resolveAnalystRoute(llm, { consultModel: 'explicit' }), { provider: 'p9', model: 'explicit' });
});

test('collectStreamText: 只拼 text-delta，忽略 reasoning-delta，记录 finish', async () => {
  const stream = (async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'reasoning-delta', index: 0, text: '内心戏' };
    yield { type: 'text-delta', index: 0, text: '你好' };
    yield { type: 'text-delta', index: 0, text: '，世界' };
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 2 } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  })();
  const { text, finish } = await collectStreamText(stream);
  assert.equal(text, '你好，世界');
  assert.deepEqual(finish, { kind: 'stop' });
});

test('runAnalyst: 正常路径——options 组装、signal 透传、effort/maxTokens 映射', async () => {
  const llm = makeMockLlm({
    providers: [{ id: 'p1', name: 'P' }],
    models: { p1: [{ id: 'm1', name: 'M' }] },
    chunks: [
      { type: 'text-delta', index: 0, text: '## 结论\n' },
      { type: 'text-delta', index: 0, text: '成立。' },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  });
  const ctrl = new AbortController();
  const out = await runAnalyst({ llm, config: { consultEffort: 'high', consultMaxTokens: 4096 }, question: 'Q?', context: 'ctx', signal: ctrl.signal });
  assert.equal(out.text, '## 结论\n成立。');
  assert.deepEqual(out.route, { provider: 'p1', model: 'm1' });
  const o = llm.lastOptions;
  assert.equal(o.provider, 'p1');
  assert.equal(o.model, 'm1');
  assert.equal(o.system, ANALYST_SYSTEM_PROMPT);
  assert.equal(o.messages[0].role, 'user');
  assert.match(o.messages[0].content[0].text, /## 问题\nQ\?\n\n## 补充材料\nctx/);
  assert.equal(o.reasoningEffort, 'high');
  assert.equal(o.maxTokens, 4096);
  assert.equal(o.signal, ctrl.signal);
});

test('runAnalyst: signal 归一——null/省略皆 undefined（dsh-llm AbortSignal.any 只 guard undefined，null 抛 plain TypeError）', async () => {
  const mk = () => makeMockLlm({
    providers: [{ id: 'p1', name: 'P' }],
    models: { p1: [{ id: 'm1', name: 'M' }] },
    chunks: [
      { type: 'text-delta', index: 0, text: 'ok' },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  });
  // signal=null（generateCardTitle 缺省形态：手动按钮/open-node 自动路）→ undefined
  let llm = mk();
  await runAnalyst({ llm, config: { consultProvider: 'p1', consultModel: 'm1' }, userText: 'u', signal: null });
  assert.equal(llm.lastOptions.signal, undefined, 'null 必须归一为 undefined');
  // signal 省略 → undefined
  llm = mk();
  await runAnalyst({ llm, config: { consultProvider: 'p1', consultModel: 'm1' }, userText: 'u' });
  assert.equal(llm.lastOptions.signal, undefined);
  // 真 signal 透传不变（tree-jobs abort 语义）
  const ctrl = new AbortController();
  llm = mk();
  await runAnalyst({ llm, config: { consultProvider: 'p1', consultModel: 'm1' }, userText: 'u', signal: ctrl.signal });
  assert.equal(llm.lastOptions.signal, ctrl.signal);
});

test('runAnalyst: 空产出 + finish error → 抛出带 kind/code', async () => {
  const llm = makeMockLlm({
    providers: [{ id: 'p1', name: 'P' }],
    models: { p1: [{ id: 'm1', name: 'M' }] },
    chunks: [{ type: 'finish', reason: { kind: 'error', failure: { code: 'NO_ADAPTER' } } }],
  });
  await assert.rejects(
    () => runAnalyst({ llm, question: 'Q?' }),
    (e) => /analyst 未产出文本/.test(e.message) && /finish=error/.test(e.message) && /NO_ADAPTER/.test(e.message),
  );
});

test('runAnalyst: llm 缺失/无 stream → 抛「llm 服务不可用」；无路由 → 抛路由错误', async () => {
  await assert.rejects(() => runAnalyst({ llm: null, question: 'Q' }), /llm 服务不可用/);
  await assert.rejects(() => runAnalyst({ llm: {}, question: 'Q' }), /llm 服务不可用/);
  await assert.rejects(() => runAnalyst({ llm: makeMockLlm(), question: 'Q' }), /无可用模型路由/);
});
