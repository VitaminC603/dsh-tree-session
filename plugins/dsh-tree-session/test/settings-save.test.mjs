// 保存路单测：root 级入口持有 tree-settings-save 端点。
// 官方契约（dsh-doc references/configuration.md + dsh-config-editor src）：
//   entry 请求时实时解析 configEditor.entries()（parent=include 顶层行 + id 去重）；
//   editor.edit(entry, change) 收行完整 config 返新完整 config；拒绝如实上报。
// entry=预设栈嵌套行 tree-tools 时——entries() 永不命中（保存被拒
// 「loader/entries 扫描未命中」）；apply 期捕获 fiber.entry 又 stale（重建后失效）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerSettingsSave, SETTINGS_ENTRY_ID } from '../lib/settings-save.js';

function makeCtx({ entries, editImpl, withEditor = true, withConn = true } = {}) {
  const specs = [];
  const infos = [];
  const conn = withConn ? { fetch: { register: (spec) => { specs.push(spec); return () => {}; } } } : undefined;
  const editor = withEditor ? {
    entries: () => (typeof entries === 'function' ? entries() : (entries ?? [])),
    edit: editImpl ?? (async () => {}),
  } : undefined;
  const ctx = {
    get: (name) => (name === 'connection' ? conn : name === 'configEditor' ? editor : undefined),
    logger: { info: (m) => infos.push(m), warn: () => {} },
    effect: (fn) => { fn(); return () => {}; },
  };
  return { ctx, specs, infos };
}

function envelope(values, method = 'tree-session/tree-settings-save') {
  return { type: 'client-request', rpcId: 'r1', method, payload: { values } };
}

async function call(spec, env) {
  const res = await spec.fetch({ json: async () => env });
  const body = await res.json();
  return { status: res.status, body };
}

test('保存路：tree-session entry 命中 → editor.edit 收行完整 config 返新完整 config', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-save-'));
  process.env.TREE_DIAG_FILE = path.join(tmp, 'diag.log');
  try {
    const entry = { options: { id: 'tree-session', name: 'dsh-tree-session', config: { treeAgentMode: 'host', cardTitleAuto: true } } };
    let editArgs = null;
    const { ctx, specs } = makeCtx({ entries: [entry], editImpl: async (e, change) => { editArgs = { e, next: change({ treeAgentMode: 'host', cardTitleAuto: true }, {}) }; } });
    const dispose = registerSettingsSave(ctx, { logger: ctx.logger });
    assert.equal(specs.length, 1, '端点已注册');
    assert.equal(specs[0].path, '/api/tree-session/tree-settings-save');
    const { status, body } = await call(specs[0], envelope({ sideAskEffort: 'high', userBackground: '后端工程师' }));
    assert.equal(status, 200);
    assert.equal(body.result.value.ok, true, '保存成功');
    assert.equal(editArgs.e, entry, 'edit 收到 entries() 命中的 entry');
    assert.deepEqual(editArgs.next, { treeAgentMode: 'host', cardTitleAuto: true, sideAskEffort: 'high', userBackground: '后端工程师' }, 'change=current+values 全量');
    dispose();
  } finally {
    delete process.env.TREE_DIAG_FILE;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('保存路：entry 请求时实时解析（两次请求各自取当刻 entries，无 apply 期 stale 捕获）', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-save2-'));
  process.env.TREE_DIAG_FILE = path.join(tmp, 'diag.log');
  try {
    const entryA = { options: { id: 'tree-session', config: {} } };
    const entryB = { options: { id: 'tree-session', config: {} } };
    let phase = 0;
    const seen = [];
    const { ctx, specs } = makeCtx({
      entries: () => [phase === 0 ? entryA : entryB],
      editImpl: async (e) => { seen.push(e); },
    });
    registerSettingsSave(ctx, {});
    await call(specs[0], envelope({ treeAgentMode: 'analyst' }));
    phase = 1; // loader 调和重建后 entries 返回新对象
    await call(specs[0], envelope({ treeAgentMode: 'concise' }));
    assert.equal(seen.length, 2);
    assert.equal(seen[0], entryA, '第一次请求用当刻 entry');
    assert.equal(seen[1], entryB, '第二次请求用重建后 entry（非 stale 捕获）');
  } finally {
    delete process.env.TREE_DIAG_FILE;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('保存路：entry 未命中 → 如实拒因 + diag 落候选 id（ESM 静态 import，无 require 吞异常）', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-save3-'));
  const diagFile = path.join(tmp, 'diag.log');
  process.env.TREE_DIAG_FILE = diagFile;
  try {
    const { ctx, specs } = makeCtx({ entries: [{ options: { id: 'other-row' } }] });
    registerSettingsSave(ctx, {});
    const { body } = await call(specs[0], envelope({ treeAgentMode: 'analyst' }));
    assert.equal(body.result.value.ok, false);
    assert.equal(body.result.value.code, 'entry_gone');
    assert.ok(body.result.value.error.includes(SETTINGS_ENTRY_ID));
    const diagText = fs.readFileSync(diagFile, 'utf8');
    assert.ok(diagText.includes('save miss'), 'diag 落盘 miss 行');
    assert.ok(diagText.includes('other-row'), 'diag 落盘候选 id（require 吞异常回归守卫）');
  } finally {
    delete process.env.TREE_DIAG_FILE;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('保存路：editor 拒绝（校验/上层覆写）→ 拒因如实上报不谎称已保存', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-save4-'));
  process.env.TREE_DIAG_FILE = path.join(tmp, 'diag.log');
  try {
    const entry = { options: { id: 'tree-session', config: {} } };
    const { ctx, specs } = makeCtx({ entries: [entry], editImpl: async () => { throw new Error('Configuration for "tree-session" is overridden by a home patch or command-line overlay'); } });
    registerSettingsSave(ctx, {});
    const { body } = await call(specs[0], envelope({ treeAgentMode: 'analyst' }));
    assert.equal(body.result.value.ok, false);
    assert.equal(body.result.value.code, 'settings_save_rejected');
    assert.ok(body.result.value.error.includes('overridden'), 'editor 拒因点名透传');
  } finally {
    delete process.env.TREE_DIAG_FILE;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('保存路：RPC envelope 校验（错误 method → 400）', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-save5-'));
  process.env.TREE_DIAG_FILE = path.join(tmp, 'diag.log');
  try {
    const entry = { options: { id: 'tree-session', config: {} } };
    const { ctx, specs } = makeCtx({ entries: [entry] });
    registerSettingsSave(ctx, {});
    const res = await specs[0].fetch({ json: async () => envelope({}, 'tree-session/other-method') });
    assert.equal(res.status, 400);
  } finally {
    delete process.env.TREE_DIAG_FILE;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('保存路：configEditor/connection 缺失 → 不注册只记日志（其余功能不受影响）', () => {
  const a = makeCtx({ withEditor: false });
  registerSettingsSave(a.ctx, { logger: a.ctx.logger });
  assert.equal(a.specs.length, 0);
  assert.ok(a.infos.some((m) => /tree-settings-save 未注册/.test(m)));
  const b = makeCtx({ withConn: false });
  registerSettingsSave(b.ctx, {});
  assert.equal(b.specs.length, 0);
});
// onSaved 回调——editor.edit 成功后主动失效 live 缓存
//（index.js 注入 configManager.invalidateLive：下一次配置读即新值，不等 TTL）。
test('onSaved：保存成功调用；entry 未命中/拒绝不调用；回调抛错不阻塞回执', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-save-onsaved-'));
  process.env.TREE_DIAG_FILE = path.join(tmp, 'diag.log');
  try {
    const entry = { options: { id: 'tree-session', name: 'dsh-tree-session', config: {} } };
    // 成功路径：onSaved 调用一次
    let savedCalls = 0;
    const ok = makeCtx({ entries: [entry], editImpl: async () => {} });
    const disposeOk = registerSettingsSave(ok.ctx, { logger: ok.ctx.logger, onSaved: () => { savedCalls += 1; } });
    const r1 = await call(ok.specs[0], envelope({ cardTitleAuto: true }));
    assert.equal(r1.body.result.value.ok, true, '保存成功');
    assert.equal(savedCalls, 1, '成功后 onSaved 调用一次');
    disposeOk();
    // onSaved 抛错不阻塞回执（失效失败只影响下次读取新鲜度）
    const boom = makeCtx({ entries: [entry], editImpl: async () => {} });
    const disposeBoom = registerSettingsSave(boom.ctx, { logger: boom.ctx.logger, onSaved: () => { throw new Error('invalidate boom'); } });
    const r2 = await call(boom.specs[0], envelope({ cardTitleAuto: true }));
    assert.equal(r2.body.result.value.ok, true, 'onSaved 抛错不阻塞保存回执');
    disposeBoom();
    // entry 未命中 → 不调用 onSaved（无保存事实）
    let missedCalls = 0;
    const miss = makeCtx({ entries: [] });
    const disposeMiss = registerSettingsSave(miss.ctx, { logger: miss.ctx.logger, onSaved: () => { missedCalls += 1; } });
    const r3 = await call(miss.specs[0], envelope({}));
    assert.equal(r3.body.result.value.ok, false, 'entry 未命中拒因');
    assert.equal(missedCalls, 0, '未保存不调用 onSaved');
    disposeMiss();
    // editor 拒绝 → 不调用 onSaved
    let rejectedCalls = 0;
    const rej = makeCtx({ entries: [entry], editImpl: async () => { throw new Error('overridden'); } });
    const disposeRej = registerSettingsSave(rej.ctx, { logger: rej.ctx.logger, onSaved: () => { rejectedCalls += 1; } });
    const r4 = await call(rej.specs[0], envelope({}));
    assert.equal(r4.body.result.value.ok, false, 'editor 拒绝如实上报');
    assert.equal(rejectedCalls, 0, '拒绝不调用 onSaved');
    disposeRej();
  } finally {
    delete process.env.TREE_DIAG_FILE;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
