// dsh-tree-session · 配置单源管理器

// 背景：配置读源三套并存——makePlainConfigView（volatile 引用 live 视图）、
// getLiveTreeConfig（settings.describe + 手写 YAML 正则回退，只覆盖 5 键）、模块直读
// apply config 快照（auto-context/api/sideask）。同一个键可能三处不同值（设置保存后：
// volatile 引用原地提交 vs describe 内存态 vs patch 文件落盘）；且 liveSvc/liveCache/
// registeredOnce 是模块级单例——插件重载不复位（registeredOnce 永真 → 设置区不再注册、
// 旧缓存跨实例泄漏）。

// 修正：唯一读面 getConfig()——
//   ① volatile 视图优先（apply config 经 makePlainConfigView 包 getter 裸值视图，恒新鲜；
//      保存后 loader _commitVolatile 原地提交进同一引用）；
//   ② live 源补缺（settingsSourceGetter → settings describe() → profile patch 文件解析；
//      TTL 缓存；tools 入口 config 为空 → 全键走此路）；
//   ③ 认知源按领域合并（mergeCognitiveSource 语义：live 档位覆盖同领域、apply 基线保留）。
// 实例生命周期：manager 由入口（root index.js / tools tools-plugin.js）apply 时创建；
// dispose 复位全部实例状态（registeredOnce/liveSvc/liveCache/settingsSourceGetter）→
// 重载后设置区可再注册。settings-save 成功 → invalidateLive() 主动失效 live 缓存。
import {
  makePlainConfigView, mergeCognitiveSource, parseProfileTreeTools,
  registerSettingsSectionWith, SETTINGS_NS,
} from './settings-section.js';

// 配置键表 = lib/config-schema.js buildConfigSchema（schema 为唯一权威；9 个 volatile 字段。
// 注：第三轮任务书写「10 键」但实列 9 个——digestPeriod 死键已随 移除，不在表内）。
export const CONFIG_KEYS = [
  'cognitiveLevels', 'userBackground', 'sideAskEffort', 'treeAgentMode',
  'consultProvider', 'consultModel', 'cardTitleAuto', 'autoProjectMemory', 'turnTitleAuto',
];

export function createTreeConfigManager({ ctx = null, config = {}, logger = null } = {}) {
  // 实例状态（：随插件实例生命周期；dispose 复位）
  const state = {
    settingsSourceGetter: null, // 设置区注册面 hooks.setSource 接线（未来 build 提供注册面时）
    liveSvc: null,              // settings 服务（bindLive 绑定；describe 主源）
    liveDisabled: false,        // 单测隔离开关（机器环境隔离；测试控制，不随 dispose 复位）
    liveCache: { at: 0, value: null },
    registeredOnce: false,      // 实例化——dispose 复位，重载后设置区可再注册
    disposed: false,
  };
  const plainView = makePlainConfigView(config); // volatile 视图优先源（getter 恒新鲜）

  function setLiveDisabled(v) { state.liveDisabled = !!v; }
  function bindLive(c) {
    try {
      state.liveSvc = c && c.settings ? c.settings : (c && typeof c.get === 'function' ? c.get('settings') : null);
    } catch { state.liveSvc = null; }
  }
  function getSettingsSource() {
    try { return state.settingsSourceGetter ? state.settingsSourceGetter() : null; } catch { return null; }
  }
  function setSettingsSourceGetter(fn) { state.settingsSourceGetter = typeof fn === 'function' ? fn : null; }
  // settings-save 成功后主动失效 live 缓存——下一次读即新值（不等 TTL）。
  function invalidateLive() { state.liveCache = { at: 0, value: null }; }

  // live 快照（TTL 缓存，缺省 2s）：① settingsSourceGetter（注册面接线时）② settings
  // describe()（ns=tree-session 行）③ profile patch 文件解析兜底（9 键全量；局限见
  // settings-section.js parseProfileTreeTools 注）。disabled/disposed → null。
  function getLiveSnapshot(ttlMs = 2000) {
    if (state.disposed || state.liveDisabled) return null;
    const now = Date.now();
    if (state.liveCache.value !== null && now - state.liveCache.at < ttlMs) return state.liveCache.value;
    let value = null;
    const src = getSettingsSource();
    if (src && typeof src === 'object') value = src;
    if (!value && state.liveSvc && typeof state.liveSvc.describe === 'function') {
      try {
        const desc = state.liveSvc.describe();
        if (Array.isArray(desc)) {
          const row = desc.find((d) => d && d.ns === SETTINGS_NS);
          if (row && row.value && typeof row.value === 'object') value = row.value;
        }
      } catch { value = null; }
    }
    if (!value) {
      const file = parseProfileTreeTools();
      if (file && CONFIG_KEYS.some((k) => file[k] !== undefined && file[k] !== null)) value = file;
    }
    if (value !== null) state.liveCache = { at: now, value };
    return value;
  }

  // 统一配置读（唯一读面）。返回=apply config 全键快照（volatile getter 当刻求值；
  // cardAgentPreset/workspaceRoots 等代码级旋钮透传）+ 9 schema 键 live 补缺 + 认知源合并。
  // 消费方（session tree-mode/auto-context currentConfig/api/sideask/tools consultConfig）
  // 一律经本函数；调用时读取=保存后恒新鲜。
  function getConfig(ttlMs = 2000) {
    const out = {};
    for (const k of Object.keys(plainView)) out[k] = plainView[k]; // getter 求值=当刻快照
    if (state.disposed || state.liveDisabled) return out;
    const live = getLiveSnapshot(ttlMs);
    if (!live) return out;
    for (const k of CONFIG_KEYS) {
      if (out[k] === undefined && live[k] !== undefined) out[k] = live[k];
    }
    // 认知源按领域合并（mergeCognitiveSource 语义：live 档位覆盖同领域、apply 基线保留；
    // userBackground live 非空优先）——认知块消费面（session tree-mode）。
    const merged = mergeCognitiveSource(
      { cognitiveLevels: plainView.cognitiveLevels, userBackground: plainView.userBackground },
      live,
    );
    out.cognitiveLevels = merged.cognitiveLevels;
    out.userBackground = merged.userBackground;
    return out;
  }

  // 设置区注册（委托 settings-section.js 状态参数化实现；registeredOnce 实例化）。
  function registerSettingsSection(sectionCtx, opts = {}) {
    return registerSettingsSectionWith(sectionCtx, state, opts);
  }

  // dispose：复位全部实例状态（：重载后设置区可再注册；旧状态不跨实例泄漏）。
  // liveDisabled 不复位（单测隔离开关属测试控制，非插件生命周期）。
  function dispose() {
    state.disposed = true;
    state.settingsSourceGetter = null;
    state.liveSvc = null;
    state.liveCache = { at: 0, value: null };
    state.registeredOnce = false;
  }

  return {
    getConfig, getLiveSnapshot, invalidateLive, bindLive, setLiveDisabled,
    getSettingsSource, setSettingsSourceGetter, registerSettingsSection, dispose,
    state, plainView,
  };
}