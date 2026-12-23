// dsh-tree-session · 认知画像设置区

// 不再只靠手编 cordis.patch.yml，改走 DSH 原生设置服务（设置对话框左侧条目，同「喵记忆」形态）：
//   host:  settings 服务（可选解析）→ installSection(ownerCtx, ns, schema, base, hooks)
//          （回退 register(ns, schema, {base, validate}) → scope.get/watch，同 meow-memory
//          installSettingsSectionCompat 兼容路）；hooks.setSource 拿 live getter，
//          renderCognitiveBlock 每次会话组装读最新值（改完即生效，无需重启）。
//   client: slots.inject/register 'settings.section' 自定义组件（ConfigForm getSnapshot/set/unset）。

// 状态迁出——本模块回归**纯函数/无状态 helper**。
// live 读状态（liveSvc/liveCache/settingsSourceGetter）与 registeredOnce 移入插件实例
// 生命周期（lib/tree-config.js createTreeConfigManager：dispose 复位，重载后设置区可再
// 注册；模块级单例则重载后 registeredOnce 永真 → 设置区不再注册）。
// 统一配置读面 = manager.getConfig()（volatile 视图优先 + live 源补缺 + 认知源合并）。

// schema 用 @deepseek-ai/schemastery（peerDependency，静态 import 经 cordis loader 解析——
// 动态 import 走原生 Node 解析从插件目录找不到包， 实证）。
import z from '@deepseek-ai/schemastery';
import fs from 'node:fs';
import path from 'node:path';
// profiles 路径收敛到 dshHome()（DSH_HOME 优先、回退 ~/.dsh）。
import { dshHome } from './session-log-store.js';
// 顶层 schema 从宽（z.dict(z.any())）：档位白名单在 renderCognitiveBlock 校验（非法档位跳过）。

// 设置区命名空间（settings 服务键）= 配置所在行的 entry id。host write() 按
// configEditor.entries() 的 **entry id** 匹配（row.options.id === ns，dsh-settings
// src/index.ts write()）；entries() = loader.entries() 按 parent fiber='include' 过滤
// + id 去重（dsh-config-editor src/index.ts entries()）——**只有顶层组合行可寻址**。
// ns='tree-session'（root 级组合行，可寻址）——预设栈嵌套行非组合项，
// entries() 扫描永不命中（保存被拒「loader/entries 扫描未命中」与快照读空的共同根因）。
export const SETTINGS_NS = 'tree-session';

// ===== volatile 引用解包 =====
// 字段级 volatile schema（lib/config-schema.js）下，validate 输出里 volatile 字段=
// cosmokit 引用（{get,[write]} 协议；Symbol.for('cosmokit.volatile.write') 跨 ESM/CJS
// 副本识别——dsh-client-modules 同结构判定，不依赖 cosmokit 包）。保存后 loader
// _commitVolatile→updateVolatile 原地提交新值进**同一引用对象**，引用 .get() 恒读最新。
// makePlainConfigView 把 apply config 包成 getter 裸值视图：消费方 config.field 直读
// 拿裸值且恒新鲜（无 apply 期快照陈旧问题），spread 求值=当刻快照。
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write');
export function isVolatileRef(value) {
  return value !== null && typeof value === 'object' && typeof value.get === 'function' && VOLATILE_WRITE in value;
}
export function makePlainConfigView(config) {
  if (!config || typeof config !== 'object') return {};
  const out = {};
  for (const [key, value] of Object.entries(config)) {
    if (isVolatileRef(value)) {
      Object.defineProperty(out, key, { enumerable: true, configurable: true, get: () => value.get() });
    } else {
      out[key] = value;
    }
  }
  return out;
}

// parseLevelsText/levelsToText 零生产调用方——节点档位走对象直传。

// ---- profile patch 文件直读（live 兜底源；扩展全键）----
// 解析覆盖 lib/config-schema.js buildConfigSchema 全部 9 个配置键
//（cognitiveLevels/userBackground/sideAskEffort/treeAgentMode/consultProvider/consultModel/
// cardTitleAuto/autoProjectMemory/turnTitleAuto——schema 为键表唯一权威）。
// **局限（YAML 正则解析；红线不加运行时依赖，不去正则化）**：
//   - 只认 tree-session 块内的**简单标量**：无引号或全引号单行值（引号只剥首尾——
//     内嵌引号/转义序列不解析）；布尔键只认 true/false 字面量；
//   - cognitiveLevels 只认二级缩进 map（领域: 档位）；
//   - 不认多行字符串/块标量（| >）/锚点/多文档/流式（{}[]）/嵌套结构；
//   - 块边界 = 下一个 `- id: ` 行；超局限形态解析静默漏项——live 主源是 settings
//     describe()（内存态精确），文件解析仅在 describe 不可达/无行时兜底。
const PROFILE_SCALAR_RES = [
  ['sideAskEffort', /^\s*sideAskEffort:\s*([^\s#]+)\s*(?:#.*)?$/, false],
  ['treeAgentMode', /^\s*treeAgentMode:\s*([^\s#]+)\s*(?:#.*)?$/, false],
  ['consultProvider', /^\s*consultProvider:\s*([^\s#]+)\s*(?:#.*)?$/, false],
  ['consultModel', /^\s*consultModel:\s*([^\s#]+)\s*(?:#.*)?$/, false],
  ['cardTitleAuto', /^\s*cardTitleAuto:\s*(true|false)\s*(?:#.*)?$/, true],
  ['autoProjectMemory', /^\s*autoProjectMemory:\s*(true|false)\s*(?:#.*)?$/, true],
  ['turnTitleAuto', /^\s*turnTitleAuto:\s*(true|false)\s*(?:#.*)?$/, true],
];

export function parseProfileTreeTools(base = path.join(dshHome(), 'profiles')) {
  const out = {
    cognitiveLevels: null,
    userBackground: null,
    sideAskEffort: undefined,
    treeAgentMode: undefined,
    consultProvider: undefined,
    consultModel: undefined,
    cardTitleAuto: undefined,
    autoProjectMemory: undefined,
    turnTitleAuto: undefined,
  };
  try {
    for (const prof of fs.readdirSync(base)) {
      const f = path.join(base, prof, 'cordis.patch.yml');
      if (!fs.existsSync(f)) continue;
      const lines = fs.readFileSync(f, 'utf8').split('\n');
      let inBlock = false;
      let inLevels = false;
      const levels = {};
      for (const line of lines) {
        if (/^- id: /.test(line)) { inBlock = /- id: tree-session\b/.test(line); inLevels = false; continue; }
        if (!inBlock) continue;
        if (/^\s*cognitiveLevels:\s*$/.test(line)) { inLevels = true; continue; }
        if (inLevels) {
          const m = line.match(/^\s{4,}([^:#][^:]*):\s*(.+?)\s*$/);
          if (m) levels[m[1].trim()] = m[2].trim().replace(/^["']|["']$/g, '');
          else if (line.trim() && !/^\s*$/.test(line)) inLevels = false;
          continue;
        }
        const bg = line.match(/^\s*userBackground:\s*(.*)$/);
        if (bg && bg[1] && out.userBackground === null) out.userBackground = bg[1].trim().replace(/^["']|["']$/g, '');
        // 简单标量键（全键）：只取首见（文件多现=loader 取后者，正则保守取首见）
        for (const [key, re, isBool] of PROFILE_SCALAR_RES) {
          if (out[key] !== undefined) continue;
          const m = line.match(re);
          if (m) out[key] = isBool ? m[1] === 'true' : m[1].trim().replace(/^["']|["']$/g, '');
        }
      }
      if (Object.keys(levels).length) out.cognitiveLevels = levels;
      // 块产出任一值即停（多 profile 时首个有 tree-session 配置块的 profile 生效）
      const found = Object.keys(levels).length > 0 || out.userBackground !== null
        || PROFILE_SCALAR_RES.some(([key]) => out[key] !== undefined);
      if (found) break;
    }
  } catch { /* 解析失败静默 */ }
  return out;
}

// 合并设置源与 patch config：设置源优先，缺省回落 config。
export function mergeCognitiveSource(config = {}, source = null) {
  const cfg = (config && typeof config === 'object') ? config : {};
  const s = (source && typeof source === 'object') ? source : {};
  // 档位按领域合并（设置页/user 层覆盖同领域，yml 基线领域保留）；背景串 source 优先。
  const cfgLevels = (cfg.cognitiveLevels && typeof cfg.cognitiveLevels === 'object') ? cfg.cognitiveLevels : null;
  const srcLevels = (s.cognitiveLevels && typeof s.cognitiveLevels === 'object') ? s.cognitiveLevels : null;
  const levels = (cfgLevels && srcLevels) ? { ...cfgLevels, ...srcLevels } : (srcLevels || cfgLevels);
  const bg = typeof s.userBackground === 'string' && s.userBackground.trim() ? s.userBackground
    : (typeof cfg.userBackground === 'string' ? cfg.userBackground : '');
  return { cognitiveLevels: levels, userBackground: bg };
}

// ---- 设置区注册（：状态参数化）----
// registeredOnce/settingsSourceGetter 归**插件实例状态**（tree-config.js manager 持有：
// dispose 复位 → 重载后设置区可再注册（模块级单例会令 registeredOnce 重载后永真）。
// state 形态：{ registeredOnce: boolean, settingsSourceGetter: fn|null }。
async function tryRegister(settings, ctx, { config = {}, logger, state }) {
  if (!settings) return false;
  if (state.registeredOnce) return true;
  // 本 buildsettings 服务无 installSection/register：写入校验走插件导出的
  // Config schema（lib/index.js），生效路=profile patch 层+重载；此函数只在未来 build 提供
  // 注册面时挂 live getter，提前检查避免噪声 warn。
  const hasInstall = typeof settings.installSection === 'function';
  const hasRegister = typeof settings.register === 'function';
  if (!hasInstall && !hasRegister) {
    if (logger && typeof logger.info === 'function') logger.info(`[dsh-tree-session] settings 服务无 installSection/register（本 build 形态）——设置区值经 profile patch 层+重载生效`);
    return true;
  }
  const base = {
    cognitiveLevels: (config.cognitiveLevels && typeof config.cognitiveLevels === 'object') ? config.cognitiveLevels : {},
    userBackground: typeof config.userBackground === 'string' ? config.userBackground : '',
  };
  const hooks = {
    setSource: (get) => { state.settingsSourceGetter = typeof get === 'function' ? get : null; },
    onChange: () => { /* 注入面每次会话组装读 live 值，无需额外动作 */ },
  };
  try {
    let schema;
    try { schema = z.dict(z.any()); } catch { schema = null; }
    if (!schema) throw new Error('schema 构建失败');
    if (hasInstall) {
      settings.installSection(ctx, SETTINGS_NS, schema, base, hooks);
    } else {
      const scope = settings.register.call(settings, SETTINGS_NS, schema, { base });
      state.settingsSourceGetter = () => scope.get();
      if (typeof scope.watch === 'function') scope.watch(() => hooks.onChange());
    }
    state.registeredOnce = true;
    if (logger && typeof logger.info === 'function') logger.info(`[dsh-tree-session] 设置区已注册（${SETTINGS_NS}）——设置对话框「认知画像」条目`);
    return true;
  } catch (e) {
    if (logger && typeof logger.warn === 'function') logger.warn(`[dsh-tree-session] 设置区注册失败（已忽略）：${(e && e.message) || e}`);
    return false;
  }
}

// 注册设置区（manager.registerSettingsSection 委托本函数）。settings 服务缺失/
// schemastery 解析失败 → warn + 返回 noop（插件其余功能不受影响）。
// 时序修正：apply 时 settings 服务可能尚未挂载——meow-memory 同范式用
// ctx.inject(['settings']) 回调等就绪；立即尝试 + inject 回调双路，registeredOnce 防双注册。
export async function registerSettingsSectionWith(ctx, state, { config = {}, logger } = {}) {
  const st = (state && typeof state === 'object') ? state : { registeredOnce: false, settingsSourceGetter: null };
  let settings;
  try { settings = ctx && ctx.settings; } catch { settings = undefined; }
  if (!settings && ctx && typeof ctx.get === 'function') {
    try { settings = ctx.get('settings'); } catch { settings = undefined; }
  }
  const ok = await tryRegister(settings, ctx, { config, logger, state: st });
  if (!ok && settings) {
    // 已取到服务但注册失败（如 schemastery 暂不可解析）→ 不再重试
    if (logger && typeof logger.warn === 'function') logger.warn('[dsh-tree-session] 设置区注册未成功（不重试）');
  }
  if (!ok && ctx && typeof ctx.inject === 'function') {
    try {
      ctx.inject(['settings'], (sctx) => {
        let s = undefined;
        try { s = sctx.settings; } catch { s = undefined; }
        if (s) void tryRegister(s, ctx, { config, logger, state: st });
      });
    } catch { /* ignore */ }
  }
  return () => { st.settingsSourceGetter = null; };
}
