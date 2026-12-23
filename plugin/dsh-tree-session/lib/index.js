// dsh-tree-session · host 插件入口

// 职责：注册树状会话专属工具（tree_read / tree_consult / tree_lookup_history / tree_digest；
// 写面工具未提供——树生长全归用户 UI）。
// 工具经 ctx.tools.register 注册；树数据落在工作区
// .dsh-trees/<treeId>/（treeId = 会话 id），全局提炼落在 .dsh-trees/_global/。

// 树模式（preset id="tree"）由 cordis.patch.yml 声明：一套受限工具栈 + 树状工作循环
// persona。本插件只负责工具与存储；模式与提示词在 patch 里。

// 树工具可见性由 scoping 预设栈限定（仅树会话）；无独立能力守卫/deny 名单。

// analyst：tree_consult 经 llm.stream() 发起独立推演（lib/analyst.js）；llm/systemPrompt
// 走可选解析（resolveService/ctx.get），不硬 inject。

import * as store from './store.js';
import { registerSessionIntegration } from './session.js';
import { registerTreeCommand, registerTreeExportCommand } from './commands.js';
import { pruneStale, cleanupOrphans, sweepBlankSideOrphans } from './prune.js';
import { createCascadeSweep } from './cascade.js';
import { resolveWorkspaces } from './api.js';
import { diagLog } from './diag.js';
import { registerTreeApi } from './api.js';
import { probeTermPatch, isTermPatchActive } from './term-patch.js';
import { createTreeConfigManager } from './tree-config.js';
import { registerSettingsSave } from './settings-save.js';
import { resolveService } from './svc-resolve.js';
import { buildConfigSchema } from './config-schema.js';
import { registerAutoContext } from './auto-context.js';
import { createTreeJobQueue } from './tree-jobs.js';
// dispose 时清挂起的会话改名重试链（模块级 retryChains 不随插件卸载清）。
import { clearRetryChains } from './session-title-sync.js';

// 设置区写入链路：dsh-settings write() 校验插件导出的 Config schema + volatile 标记
// （schema 本体在 lib/config-schema.js；root 入口与 tools 子路径入口各自导出）。
export const Config = buildConfigSchema();

export const name = 'dsh-tree-session';
// 只硬 inject tools；llm/systemPrompt 走可选解析（resolveService），避免树预设作用域
// 解析失败导致整个插件起不来、tree 预设 broken、模式下拉过滤掉树模式。
// inject 需补 agents/agentPresets——cordis 属性代理对未 inject 服务直接抛
// "cannot get property X without inject"（否则卡片会话 preset select 静默跳过 → 栈未切 tree →
// prompt 提 tree 工具但工具列表没有；diag 双 NULL）。
// 契约 optional 面=ctx.get/inject 双路；inject 声明后属性路启用且等待服务就绪。
export const inject = ['tools', 'agents', 'agentPresets'];

// 可选服务解析共享 lib/svc-resolve.js（root 入口与 tools 子路径入口共用）。

// 拆分：root 级入口不再注册工具/守卫（移 lib/tools-plugin.js 子路径入口，
// 预设栈挂载=预设作用域可见）；本入口职责=client 面板 + 数据 API + 注入节 + 命令 + 治理
// （client 半边随 boot 组合图进 webview realm——预设栈挂载会使插件惰性化、client 不加载）。
export function apply(ctx, config) {
  // 配置单源管理器——实例生命周期（dispose 复位；重载后
  // 设置区可再注册）。volatile 视图优先 + live 源（describe/文件）补缺；消费方
  //（session/auto-context/api）一律经 manager.getConfig()，不再直读 config 快照或 YAML。
  // cfg（plainView）保留给治理面（workspaceRoots 等代码级旋钮）与回退参数兼容。
  const configManager = createTreeConfigManager({ ctx, config, logger: ctx.logger });
  configManager.bindLive(ctx);
  const cfg = configManager.plainView;
  const disposers = [];
  disposers.push(() => configManager.dispose());

  // 树级作业队列——auto-context 回合流水线与 run-digest 蒸馏
  // 共享（per-tree 串行 + 全局并发上限 2 + AbortSignal）；插件 dispose 时 abort 在途作业。
  const jobQueue = createTreeJobQueue({ logger: ctx.logger });
  disposers.push(() => jobQueue.dispose());
  // dispose 清挂起的会话改名重试链。
  disposers.push(() => clearRetryChains());

  // 会话集成——经 systemPrompt.section 注入树状态 + 根节点自动命名（详见 lib/session.js）。
  // configManager 注入——tree-mode 节经统一 getConfig() 读配置。
  //  双模批：
  // dsh-term-patch @@ 补丁探针一次 per 进程（asar 手术要求 app 退出，运行期状态不变；插件重载
  // 重跑 apply 即重探）——patched → tree-mode 节教 @@ 智能标记；unpatched/unknown →
  // 撤指令（旁问走划选右键，persona 前导已含指引）。探测结果落 diag 供 agent 自验
  // （grep tree-diag.log 'term-patch'）。详见 lib/term-patch.js。
  const termProbe = probeTermPatch();
  diagLog('term-patch', `state=${termProbe.state} reason=${termProbe.reason}`);
  const termPatch = isTermPatchActive(termProbe);
  const disposeSession = registerSessionIntegration(ctx, { store, config: cfg, logger: ctx.logger, configManager, termPatch });
  if (typeof disposeSession === 'function') disposers.push(disposeSession);

  // 真实回合完成 → 回合标题 + 卡片自动标题 + 项目记忆增量更新（与 meow-memory 独立）。
  try {
    // configManager 注入——currentConfig 经统一 getConfig() 读配置（保存后恒新鲜）。
    const disposeAuto = registerAutoContext(ctx, { store, config: cfg, logger: ctx.logger, jobQueue, configManager });
    if (typeof disposeAuto === 'function') disposers.push(disposeAuto);
  } catch (e) { ctx.logger?.warn?.(`[dsh-tree-session] 自动上下文注册异常（已忽略）：${(e && e.message) || e}`); }

  // /tree 命令（agent 侧 slash 命令）：树状态摘要经 renderTreeStatusText
  //（人读输出，不进模型上下文）。
  // commands 可选解析（ctx.get），服务缺失不崩插件。详见 lib/commands.js。
  const disposeCommand = registerTreeCommand(ctx, { store, logger: ctx.logger });
  if (typeof disposeCommand === 'function') disposers.push(disposeCommand);

  // /tree-export 命令——.dsh-trees/_global 全局提炼灌入 meow-memory。
  // memory_* 不可用时给出指引，不崩。详见 lib/memory-export.js + lib/commands.js。
  const disposeExport = registerTreeExportCommand(ctx, { store, logger: ctx.logger });
  if (typeof disposeExport === 'function') disposers.push(disposeExport);

  // 设置保存端点（官方 configEditor.edit 路）归本 root 级入口持有——entry 请求时
  // 实时解析（configEditor.entries() 扫 id=tree-session）。详见 lib/settings-save.js 头注。
  // 保存成功 → onSaved 主动失效 live 缓存（下一次配置读即新值，不等 TTL）。
  const disposeSave = registerSettingsSave(ctx, { logger: ctx.logger, onSaved: () => configManager.invalidateLive() });
  if (typeof disposeSave === 'function') disposers.push(disposeSave);

  // 侧栏面板数据面（/api/tree-session/* 精确路由：list-trees/get-tree/create-node/open-node/…）。
  // connection 缺失时 api.js 内部走 inject 兜底补注册。详见 lib/api.js。
  // jobQueue 注入——run-digest 端点经树级作业队列执行（与 auto-context 串行化）。
  // configManager 注入——run-digest/gen-card-title/open-node/sideask 经统一 getConfig()。
  const disposeApi = registerTreeApi(ctx, { store, config: cfg, logger: ctx.logger, jobs: jobQueue, configManager });
  if (typeof disposeApi === 'function') disposers.push(disposeApi);

  // 设置区（DSH 设置对话框原生入口）：异步注册，失败只 warn 不影响插件其余功能。
  // 注册态归 manager 实例（registeredOnce dispose 复位 → 重载后设置区可再注册）。
  void configManager.registerSettingsSection(ctx, { config: cfg, logger: ctx.logger })
    .then((dispose) => { if (typeof dispose === 'function') disposers.push(dispose); })
    .catch((e) => ctx.logger?.warn?.(`[dsh-tree-session] 设置区注册异常（已忽略）：${(e && e.message) || e}`));

  // 存量子卡清扫：select 仅创建时挂进物化；历史版本已物化的子卡跑默认栈（无 tree 工具）。
  // apply 时对活 agent 里树谱系者一次性补选 tree preset。判据读**活组成** composedPreset
  //（live Agent 实际 composed 的 preset，log 可能未记录）——读记录值会漏掉创建期 select
  // 静默失败的卡（症状：prompt 提 tree 工具但工具列表没有）；≠tree 一律补选（select 幂等
  // 语义见契约），落盘诊断留痕。
  // 补选成功后清节点 stackNeedsHeal 标记（sessionId 反查节点）。
  // 标记由 materializeNodeSession 在 selectPreset 失败时打；boot 扫/heal 任务补选 tree 栈成功即清。
  const clearHealMarkForSession = (workspace, sessionId) => {
    try {
      const treeId = store.resolveTreeForSession(workspace, sessionId);
      if (!treeId || !store.treeExists(workspace, treeId)) return;
      const tree = store.loadTree(workspace, treeId);
      if (!tree || !tree.nodes) return;
      const node = Object.values(tree.nodes).find((n) => n && n.sessionId === sessionId);
      if (node && node.stackNeedsHeal) store.updateNode(workspace, treeId, node.id, { stackNeedsHeal: false });
    } catch { /* ignore */ }
  };
  void (async () => {
    try {
      const prop = (c, key) => { try { return c ? c[key] : undefined; } catch { return undefined; } };
      const presets = prop(ctx, 'agentPresets') || resolveService(ctx, 'agentPresets');
      const agents = prop(ctx, 'agents') || resolveService(ctx, 'agents');
      if (!presets || typeof presets.select !== 'function' || !agents || typeof agents.list !== 'function') {
        diagLog('sweep', `skip: presets=${presets && typeof presets.select === 'function' ? 'ok' : 'NULL'} agents=${agents && typeof agents.list === 'function' ? 'ok' : 'NULL'}`);
        return;
      }
      for (const agent of agents.list() || []) {
        const sess = agent && (agent.session ?? agent);
        const sid = sess && (sess.id ?? agent.id);
        if (typeof sid !== 'string') continue;
        const ws = sess && typeof sess.cwd === 'string' ? sess.cwd : null;
        if (!ws) continue;
        const isTree = store.treeExists(ws, sid) || !!store.resolveTreeForSession(ws, sid);
        if (!isTree) continue;
        let cur = null;
        try {
          cur = typeof presets.composedPreset === 'function'
            ? presets.composedPreset(agent.ctx ?? agent)
            : (typeof presets.presetForSession === 'function' ? presets.presetForSession(sess) : null);
        } catch { cur = null; }
        if (cur === 'tree') { clearHealMarkForSession(ws, sid); continue; } // 本就 tree → 清标记
        try {
          const composed = await presets.select(agent, 'tree');
          diagLog('sweep', `reselect ${String(sid).slice(8, 16)}: composed was=${cur ?? 'null'} → ${composed}`);
          clearHealMarkForSession(ws, sid); // 补选成功 → 清标记
        } catch (e) {
          diagLog('sweep', `reselect ERR ${String(sid).slice(8, 16)} (was=${cur ?? 'null'}): ${String((e && e.message) || e)}`);
        }
      }
    } catch (e) { diagLog('sweep', `ERR: ${String((e && e.message) || e)}`); }
  })();

  // boot 显式治愈持久化——loadTree 读纯化不再写回脏树，治愈持久化
  // 走 repairTree（boot 每树一次；此后脏树读时内存治愈、随写路径落盘）。best-effort：
  // 单树失败不阻断扫描；工作区解析失败静默。
  void (async () => {
    try {
      const resolved = resolveWorkspaces(ctx, cfg);
      for (const w of resolved.workspaces) {
        store.eachTree(w.workspace, (treeId) => {
          try { if (store.repairTree(w.workspace, treeId)) diagLog('repair', `boot 治愈持久化：${treeId}`); } catch { /* 单树失败不阻断 */ }
        });
      }
    } catch { /* 工作区解析失败静默 */ }
  })();

  // 级联扫：apply 周期 + 30s 定时器（根 session 删除=树删除；
  // DSH 无删除事件钩子 → 被动扫；lib/cascade.js）。
  // 有状态级联扫——连续 ≥2 tick 确认根文件缺失 + 树目录 mtime 宽限
  // 才移入 .dsh-trees-trash（单次缺失即 rmSync 整目录会误删新树/DSH_HOME 非默认）。
  const cascadeSweep = createCascadeSweep({ store, ctx, logger: ctx.logger });
  const runCascade = () => {
    try {
      const resolved = resolveWorkspaces(ctx, cfg);
      void cascadeSweep.sweep({ workspaces: resolved.workspaces })
        .catch(() => { /* 扫失败静默，下轮重试 */ });
    } catch { /* ignore */ }
  };
  runCascade();
  const cascadeTimer = setInterval(runCascade, 30000);
  if (typeof cascadeTimer.unref === 'function') cascadeTimer.unref();
  disposers.push(() => clearInterval(cascadeTimer));

  // 注册通常随插件 effect scope 自动释放；这里做兜底清理（ctx.effect 不可用时跳过）。
  try {
    ctx.effect?.(() => () => {
      for (const d of disposers) {
        try { d?.(); } catch { /* ignore */ }
      }
    });
  } catch { /* ignore */ }
  // 工作区治理：apply 周期跑一次——① 陈旧登记注销（detach 防 blank-reuse ENOENT）
  // ② 树侧/登记侧孤儿治理（scope=tree：陈旧索引/空壳树目录/不可达树报告，毫秒级不读会话文件）
  // ③ 孤儿 side 会话清扫：登记∧未绑定∧origin=side∧blank →
  // 注销。成本护栏=只读未绑定登记会话且 ≤2MB 的文件头（side/卡片会话都是小文件）。
  // 文件级全量扫描（side 孤儿内容决定）代价高（解压所有会话文件，秒级）→ 手动 'orphans'/'cleanup-orphans' 端点。
  // 手动触发：api 'prune-stale' / 'orphans' / 'cleanup-orphans' 端点。
  void (async () => {
    try {
      const pr = await pruneStale(ctx, ctx.logger);
      const co = await cleanupOrphans(ctx, ctx.logger, { config: cfg, scope: 'tree' });
      const os_ = await sweepBlankSideOrphans(ctx, ctx.logger, { store, config: cfg });
      if (!pr.stale && !co.cleaned.blankStrays.length && !co.cleaned.indexEntries
        && !co.cleaned.emptyTreeDirs && !co.skipped.contentStrays.length
        && !co.skipped.unreachableTrees.length && !co.skipped.partialTreeDirs.length
        && !os_.detached.length) return;
      ctx.logger?.info?.(`[dsh-tree-session] 治理完成：注销 ${pr.detached.length}+${pr.fallbackArchived.length}/${pr.stale}，`
        + `清理 空白孤儿 ${co.cleaned.blankStrays.length}/索引 ${co.cleaned.indexEntries}/空壳目录 ${co.cleaned.emptyTreeDirs}，`
        + `孤儿side注销 ${os_.detached.length}，`
        + `待人工处理 有内容孤儿 ${co.skipped.contentStrays.length}/不可达树 ${co.skipped.unreachableTrees.length}`);
    } catch (e) {
      ctx.logger?.warn?.(`[dsh-tree-session] 工作区治理失败：${e?.message ?? e}`);
    }
  })();

  ctx.logger?.info?.('[dsh-tree-session] root 级入口就绪：client 面板 + 数据 API + 注入节 + 命令 + 治理；树工具见 tools 子路径入口（预设栈）');
}
