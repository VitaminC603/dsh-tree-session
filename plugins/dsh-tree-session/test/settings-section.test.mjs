// 设置区单测：文本解析/合并/无服务降级/认知块合并源渲染。
// live 读状态（liveSvc/liveCache/settingsSourceGetter/
// registeredOnce）移入 tree-config.js 插件实例——原 getLiveTreeConfig/bindLiveSettings/
// getSettingsSource/setSettingsSourceGetter/registerTreeSettingsSection 模块级测试迁至
// test/tree-config.test.mjs（manager 实例 API）。本文件只留无状态纯函数 + 文件解析。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeCognitiveSource, parseProfileTreeTools, makePlainConfigView, isVolatileRef, SETTINGS_NS } from '../lib/settings-section.js';
import { renderCognitiveBlock } from '../lib/modes.js';

test('SETTINGS_NS=root 级 tree-session（根因修正：嵌套行 tree-tools 不可寻址）', () => {
  assert.equal(SETTINGS_NS, 'tree-session');
});

test('makePlainConfigView：volatile 引用解包为 getter 裸值视图（读时求值=恒新鲜）', () => {
  // cosmokit volatile 引用协议：{get,[write]}，Symbol.for('cosmokit.volatile.write') 识别。
  const writeSym = Symbol.for('cosmokit.volatile.write');
  let current = 'host';
  const ref = Object.freeze({ get: () => current, [writeSym]: (v) => { current = v; } });
  const plain = 42;
  const view = makePlainConfigView({ treeAgentMode: ref, cardTitleAuto: plain, userBackground: 'x' });
  assert.equal(view.treeAgentMode, 'host');
  assert.equal(view.cardTitleAuto, 42);
  assert.equal(view.userBackground, 'x');
  // loader 原地提交（保存后）：同一引用写新值 → 视图读恒新鲜（无 apply 期快照陈旧）
  current = 'analyst';
  assert.equal(view.treeAgentMode, 'analyst', '引用原地更新后视图读到新值');
  // spread 求值=当刻快照（普通对象形态）
  const snap = { ...view };
  assert.deepEqual(Object.keys(snap).sort(), ['cardTitleAuto', 'treeAgentMode', 'userBackground']);
  assert.equal(isVolatileRef(ref), true);
  assert.equal(isVolatileRef('str'), false);
  assert.equal(isVolatileRef({ get: 1 }), false);
  assert.deepEqual(makePlainConfigView(null), {});
  assert.deepEqual(makePlainConfigView(undefined), {});
});

// parseLevelsText/levelsToText 死导出已删（旧 textarea
// 设置面不存在，现 slider 直用对象）——为其续命的两个用例同步删除。

test('mergeCognitiveSource：档位按领域合并（设置页覆盖同领域、yml 基线保留），背景串 source 优先', () => {
  const m1 = mergeCognitiveSource({ cognitiveLevels: { A: '入门' }, userBackground: 'bg-patch' }, { cognitiveLevels: { B: '专业' }, userBackground: 'bg-settings' });
  assert.deepEqual(m1.cognitiveLevels, { A: '入门', B: '专业' });
  assert.equal(m1.userBackground, 'bg-settings');
  const m1b = mergeCognitiveSource({ cognitiveLevels: { A: '入门' }, userBackground: 'bg-patch' }, { cognitiveLevels: { A: '专业' } });
  assert.deepEqual(m1b.cognitiveLevels, { A: '专业' }, '同领域 source 覆盖');
  const m2 = mergeCognitiveSource({ cognitiveLevels: { A: '入门' }, userBackground: 'bg-patch' }, null);
  assert.deepEqual(m2.cognitiveLevels, { A: '入门' });
  assert.equal(m2.userBackground, 'bg-patch');
  const m3 = mergeCognitiveSource({}, { userBackground: '  ' });
  assert.equal(m3.userBackground, '');
  assert.equal(mergeCognitiveSource(null, null).userBackground, '');
});

test('renderCognitiveBlock 吃合并源：设置页值进注入块', () => {
  const merged = mergeCognitiveSource({}, { cognitiveLevels: { 神经科学: '入门' }, userBackground: '后端工程师' });
  const block = renderCognitiveBlock(merged);
  assert.ok(block.includes('<cognitive_levels>'));
  assert.ok(block.includes('- 神经科学：入门'));
  assert.ok(block.includes('后端工程师'));
  // 非法档位仍被白名单跳过（设置页写入的坏值不污染注入）
  const bad = renderCognitiveBlock({ cognitiveLevels: { X: '专家' } });
  assert.equal(bad, '');
});

test('parseProfileTreeTools：profile patch 块行解析（cognitiveLevels/userBackground/块边界）', async () => {
  const fsMod = await import('node:fs');
  const osMod = await import('node:os');
  const pathMod = await import('node:path');
  const dir = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'tree-prof-'));
  try {
    fsMod.mkdirSync(pathMod.join(dir, 'desktop'), { recursive: true });
    fsMod.writeFileSync(pathMod.join(dir, 'desktop', 'cordis.patch.yml'), [
      '# comment',
      '- id: other',
      '  config:',
      '    x: 1',
      '- id: tree-session',
      '  name: dsh-tree-session',
      '  config:',
      '    userBackground: 后端工程师',
      '    cognitiveLevels:',
      '      math: 进阶',
      '      economics: 基础',
      '- id: next',
      '  config:',
      '    y: 2',
    ].join('\n'), 'utf8');
    const r = parseProfileTreeTools(dir);
    assert.deepEqual(r.cognitiveLevels, { math: '进阶', economics: '基础' });
    assert.equal(r.userBackground, '后端工程师');
    // 其余 schema 键缺省 undefined（不污染合并）
    for (const k of ['sideAskEffort', 'treeAgentMode', 'consultProvider', 'consultModel', 'cardTitleAuto', 'autoProjectMemory', 'turnTitleAuto']) {
      assert.equal(r[k], undefined, `${k} 缺省 undefined`);
    }
    // 空目录/缺块 → null
    const dir2 = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'tree-prof2-'));
    try {
      const r2 = parseProfileTreeTools(dir2);
      assert.equal(r2.cognitiveLevels, null);
      assert.equal(r2.userBackground, null);
    } finally { fsMod.rmSync(dir2, { recursive: true, force: true }); }
  } finally { fsMod.rmSync(dir, { recursive: true, force: true }); }
});

test('parseProfileTreeTools：全 9 键——简单标量（带尾注释）+ 布尔键 + 块边界', async () => {
  const fsMod = await import('node:fs');
  const osMod = await import('node:os');
  const pathMod = await import('node:path');
  const dir = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'tree-prof3-'));
  try {
    fsMod.mkdirSync(pathMod.join(dir, 'desktop'), { recursive: true });
    fsMod.writeFileSync(pathMod.join(dir, 'desktop', 'cordis.patch.yml'), [
      '- id: tree-session',
      '  name: dsh-tree-session',
      '  config:',
      '    cardTitleAuto: true',
      '    autoProjectMemory: false # 关闭自动项目记忆',
      '    turnTitleAuto: true',
      '    sideAskEffort: high',
      '    treeAgentMode: concise',
      '    consultProvider: mock-provider # analyst 路由',
      '    consultModel: mock-model-35b',
      '    userBackground: 后端工程师',
    ].join('\n'), 'utf8');
    const r = parseProfileTreeTools(dir);
    assert.equal(r.cardTitleAuto, true);
    assert.equal(r.autoProjectMemory, false, '布尔 false 是有效解析值（!== undefined）');
    assert.equal(r.turnTitleAuto, true);
    assert.equal(r.sideAskEffort, 'high');
    assert.equal(r.treeAgentMode, 'concise');
    assert.equal(r.consultProvider, 'mock-provider', '尾注释剥离');
    assert.equal(r.consultModel, 'mock-model-35b');
    assert.equal(r.userBackground, '后端工程师');
    assert.equal(r.digestPeriod, undefined, 'digestPeriod 死键不解析');
    // 缺键 → undefined（不污染合并）：空 profiles 目录
    const dir2 = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'tree-prof4-'));
    try {
      const r2 = parseProfileTreeTools(dir2);
      assert.equal(r2.cardTitleAuto, undefined);
      assert.equal(r2.treeAgentMode, undefined);
    } finally { fsMod.rmSync(dir2, { recursive: true, force: true }); }
    // 块边界：tree-session 块后的其他 id 块不串染
    const dir4 = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'tree-prof6-'));
    try {
      fsMod.mkdirSync(pathMod.join(dir4, 'p'), { recursive: true });
      fsMod.writeFileSync(pathMod.join(dir4, 'p', 'cordis.patch.yml'), [
        '- id: tree-session',
        '  config:',
        '    treeAgentMode: host',
        '- id: other-plugin',
        '  config:',
        '    treeAgentMode: analyst-should-not-leak',
      ].join('\n'), 'utf8');
      const r3 = parseProfileTreeTools(dir4);
      assert.equal(r3.treeAgentMode, 'host', '块边界后其他块不串染');
    } finally { fsMod.rmSync(dir4, { recursive: true, force: true }); }
  } finally { fsMod.rmSync(dir, { recursive: true, force: true }); }
});

test('mergeCognitiveSource 吃 live 源：eff 合并后设置页值进注入块', () => {
  const live = { cognitiveLevels: { math: '进阶' }, userBackground: '' };
  const merged = mergeCognitiveSource({ cognitiveLevels: null }, live);
  assert.deepEqual(merged.cognitiveLevels, { math: '进阶' });
});