// 配置单源管理器单测：
// ① getConfig 统一读面——volatile 视图优先、live 源（sourceGetter→describe→文件）补缺、
//    认知源按领域合并；② 保存后下一次读取到新值（volatile 原地提交 + invalidateLive）；
// ③ 重载后设置区可再注册（registeredOnce 实例化，dispose 复位）；④ dispose 复位实例状态；
// ⑤ getLiveSnapshot TTL 缓存/失效（自 settings-section.test 迁移——旧模块级
//    getLiveTreeConfig/bindLiveSettings/getSettingsSource 已移除）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTreeConfigManager, CONFIG_KEYS } from '../lib/tree-config.js';

const WRITE_SYM = Symbol.for('cosmokit.volatile.write');
function volatileRef(get, write) {
  return Object.freeze({ get, [WRITE_SYM]: (v) => { if (write) write(v); } });
}

test('CONFIG_KEYS = schema 9 键（唯一权威 = buildConfigSchema；digestPeriod 死键不在表）', () => {
  assert.equal(CONFIG_KEYS.length, 9);
  assert.deepEqual([...CONFIG_KEYS].sort(), [
    'autoProjectMemory', 'cardTitleAuto', 'cognitiveLevels', 'consultModel',
    'consultProvider', 'sideAskEffort', 'treeAgentMode', 'turnTitleAuto', 'userBackground',
  ]);
});

test('getConfig volatile 视图优先——live 源只补缺失键', () => {
  // apply config：treeAgentMode=host（普通值）；describe 有 treeAgentMode=analyst + sideAskEffort=high
  const ctx = { settings: { describe: () => [{ ns: 'tree-session', value: { treeAgentMode: 'analyst', sideAskEffort: 'high' } }] } };
  const m = createTreeConfigManager({ ctx, config: { treeAgentMode: 'host' } });
  m.bindLive(ctx);
  const cfg = m.getConfig();
  assert.equal(cfg.treeAgentMode, 'host', 'volatile/apply 视图优先（保存后 loader 原地提交恒新鲜）');
  assert.equal(cfg.sideAskEffort, 'high', '缺失键由 live 源补缺');
  m.dispose();
});

test('保存后下一次读取到新值：volatile 原地提交 + invalidateLive（settings-save onSaved）', () => {
  let treeAgentMode = 'host';
  let cardTitleAuto = false;
  const config = {
    treeAgentMode: volatileRef(() => treeAgentMode),
    cardTitleAuto: volatileRef(() => cardTitleAuto),
  };
  let describeValue = { cardTitleAuto: false };
  const ctx = { settings: { describe: () => [{ ns: 'tree-session', value: describeValue }] } };
  const m = createTreeConfigManager({ ctx, config });
  m.bindLive(ctx);
  // 保存前：volatile 视图读 apply 值
  assert.equal(m.getConfig().cardTitleAuto, false);
  assert.equal(m.getConfig().treeAgentMode, 'host');
  // 模拟设置页保存：loader _commitVolatile 原地提交同一引用 + describe 内存态更新 + invalidateLive
  cardTitleAuto = true;
  describeValue = { cardTitleAuto: true };
  m.invalidateLive();
  assert.equal(m.getConfig().cardTitleAuto, true, '保存后下一次读取到新值');
  // volatile 引用原地提交本身即恒新鲜（invalidateLive 是 belt-and-suspenders）
  cardTitleAuto = false;
  assert.equal(m.getConfig().cardTitleAuto, false, 'volatile 原地提交 → 读恒新鲜');
  treeAgentMode = 'concise';
  assert.equal(m.getConfig().treeAgentMode, 'concise', 'volatile 字段保存后即时生效（热应用）');
  m.dispose();
});

test('getConfig 认知源按领域合并：live 档位覆盖同领域、apply 基线保留；userBackground live 优先', () => {
  const ctx = { settings: { describe: () => [{ ns: 'tree-session', value: { cognitiveLevels: { math: '进阶' }, userBackground: '物理系博士生' } }] } };
  const m = createTreeConfigManager({ ctx, config: { cognitiveLevels: { math: '入门', econ: '基础' }, userBackground: '后端工程师' } });
  m.bindLive(ctx);
  const cfg = m.getConfig();
  assert.deepEqual(cfg.cognitiveLevels, { math: '进阶', econ: '基础' }, '同领域覆盖 + 基线领域保留');
  assert.equal(cfg.userBackground, '物理系博士生', 'userBackground live 非空优先');
  m.dispose();
});

test('重载后设置区可再注册：registeredOnce 实例化（dispose 复位）', async () => {
  let installCalls = 0;
  const settings = { installSection: () => { installCalls += 1; } };
  const ctx = { settings };
  const logger = { info: () => {}, warn: () => {} };
  // 第一实例注册
  const m1 = createTreeConfigManager({ ctx, config: {} });
  const d1 = await m1.registerSettingsSection(ctx, { config: {}, logger });
  assert.equal(typeof d1, 'function', '返回 disposer');
  assert.equal(installCalls, 1, '首次注册调用 installSection');
  // 同实例重复注册：registeredOnce 防双注册
  await m1.registerSettingsSection(ctx, { config: {}, logger });
  assert.equal(installCalls, 1, '同实例防双注册');
  d1();
  m1.dispose(); // dispose 复位 registeredOnce
  // 「重载」= 新 manager 实例（插件重载 = dispose + 新 apply；模块级 registeredOnce 会永真 → 设置区不再注册）
  const m2 = createTreeConfigManager({ ctx, config: {} });
  await m2.registerSettingsSection(ctx, { config: {}, logger });
  assert.equal(installCalls, 2, '重载后设置区能再注册');
  m2.dispose();
});

test('dispose 复位实例状态（liveSvc/liveCache/settingsSourceGetter/registeredOnce）', () => {
  const ctx = { settings: { describe: () => [{ ns: 'tree-session', value: { treeAgentMode: 'analyst' } }] } };
  const m = createTreeConfigManager({ ctx, config: {} });
  m.bindLive(ctx);
  assert.equal(m.getConfig().treeAgentMode, 'analyst', 'bindLive 后 describe 可读');
  m.setSettingsSourceGetter(() => ({ treeAgentMode: 'concise' }));
  assert.equal(m.getConfig(0).treeAgentMode, 'concise', 'sourceGetter 优先于 describe');
  m.dispose();
  assert.equal(m.state.registeredOnce, false, 'registeredOnce 复位');
  assert.equal(m.state.liveSvc, null, 'liveSvc 复位');
  assert.equal(m.getSettingsSource(), null, 'settingsSourceGetter 复位');
  assert.equal(m.getLiveSnapshot(), null, 'dispose 后 live 读 → null');
  const cfg = m.getConfig();
  assert.ok(cfg && typeof cfg === 'object', 'dispose 后 getConfig 不抛（空视图）');
});

test('getLiveSnapshot：describe live 读 + TTL 缓存 + invalidateLive（自旧 getLiveTreeConfig 迁移）', () => {
  let calls = 0;
  let value = { cognitiveLevels: { math: '进阶' }, userBackground: 'x' };
  const svc = { describe: () => { calls += 1; return [{ ns: 'tree-session', value }]; } };
  const m = createTreeConfigManager({ config: {} });
  m.bindLive({ settings: svc });
  assert.deepEqual(m.getLiveSnapshot().cognitiveLevels, { math: '进阶' });
  const afterFirst = calls;
  m.getLiveSnapshot(); // TTL 内不重读
  assert.equal(calls, afterFirst, 'TTL 缓存生效');
  value = { cognitiveLevels: {} };
  assert.deepEqual(m.getLiveSnapshot(0).cognitiveLevels, {}, 'TTL=0 强制重读');
  // invalidateLive → 即时重读（不等 TTL）
  value = { cognitiveLevels: { phy: '入门' } };
  m.invalidateLive();
  assert.deepEqual(m.getLiveSnapshot().cognitiveLevels, { phy: '入门' }, 'invalidateLive 后即时重读');
  m.dispose();
});

test('describe 抛错/无服务 → 文件回退不抛（回退值机器相关，只断言形态）', () => {
  const m = createTreeConfigManager({ config: {} });
  m.bindLive({ settings: { describe: () => { throw new Error('boom'); } } });
  const v = m.getLiveSnapshot(0);
  assert.ok(v === null || typeof v === 'object', 'describe 抛错回落不抛');
  m.bindLive({});
  const v2 = m.getLiveSnapshot(0);
  assert.ok(v2 === null || typeof v2 === 'object', '无服务回落不抛');
  m.dispose();
});

test('registerSettingsSection：settings 服务缺失 → noop disposer 不抛（自旧 registerTreeSettingsSection 迁移）', async () => {
  const m = createTreeConfigManager({ config: {} });
  const d1 = await m.registerSettingsSection({ logger: { warn: () => {} } }, { config: {} });
  assert.equal(typeof d1, 'function');
  d1();
  const d2 = await m.registerSettingsSection({ get: () => undefined, logger: { warn: () => {} } }, { config: {} });
  assert.equal(typeof d2, 'function');
  d2();
  m.dispose();
});

test('setLiveDisabled：禁用后 live 读恒 null（单测隔离机器环境；getConfig 只回 apply 视图）', () => {
  const ctx = { settings: { describe: () => [{ ns: 'tree-session', value: { treeAgentMode: 'analyst' } }] } };
  const m = createTreeConfigManager({ ctx, config: { treeAgentMode: 'host' } });
  m.bindLive(ctx);
  m.setLiveDisabled(true);
  assert.equal(m.getLiveSnapshot(), null, 'disabled → live 快照 null');
  assert.equal(m.getConfig().treeAgentMode, 'host', 'disabled → 只回 apply 视图');
  m.setLiveDisabled(false);
  assert.equal(m.getConfig().treeAgentMode, 'host', 'apply 视图优先不变');
  m.dispose();
});