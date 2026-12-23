// dsh-tree-session · 会话集成

// 经 systemPrompt.section 服务向树会话注入树上下文同构块（解读规则 guide + 会话记忆 +
// 项目记忆 + 总结范围 + 主题标签，构造面=context-blocks.js；旧「当前树状态/卡片上下文/
// 卡片地图大纲」自造注入已移除——见 renderInjectedContext 注），并懒确保根节点存在 +
// 自动命名（从首条用户消息派生名）。非树会话的 text 函数返回空串撤除该节。
// 契约来源（cordis_inspect 实测）：
//   ctx.systemPrompt.section(PromptSection) → dispose；PromptSection={name,order,text:string|((ctx)=>string),...}
//   AssembleContext={session?: Session}；Session.header={id,cwd?,agentPreset?,origin?}；Session.deriveMessages()
//   注意：system-prompt/assemble 事件监听器不能增删节（官方描述明言），注入 prompt 必须用 section 服务。
// 纯函数（extractFirstUserText/deriveRootTitle/ensureRootNamed/renderTreeStatusText）可单测；
// registerSessionIntegration 依赖 ctx.systemPrompt，做防御（不可用时跳过、不抛）。

import { resolveTreeContext } from './sessions.js';
import { readSessionRawEvents } from './message-io.js';
import { resolveMode, renderModePersona } from './modes.js';
import { renderSessionMemoryBlock } from './digest.js';
import { renderProjectMemoryBlock } from './project-memory.js';
import { mergeCognitiveSource } from './settings-section.js';
import { renderContextGuide, renderContextBlocks } from './context-blocks.js';
import { extractFirstRealUserText } from './turn-model.js';

const TREE_PRESET_ID = 'tree';
const DEFAULT_ROOT_TITLE = '根节点';
const DEFAULT_TREE_TITLE = '未命名树';
const ROOT_TITLE_MAX = 40;
const NL = String.fromCharCode(10);
// 长期记忆注入块标记（meow-memory 首轮注入会拼在首条用户消息前）。
// 根节点自动命名必须跳过注入块，否则根节点被命名成记忆文本。
const MEMORY_HEAD_MARK = '===== 长期记忆';
const MEMORY_TAIL_MARK = '用户本轮的消息在下方';

// 提取首条用户消息文本（供根节点自动命名）。压缩 whitespace，无则返回空串。
// 注入的记忆块不作为命名来源：取尾部标记之后的真实用户文本；纯注入块的消息跳过。
export function extractFirstUserText(session) {
  try {
    const msgs = typeof session?.deriveMessages === 'function' ? session.deriveMessages() : [];
    // 统一真实用户判据（turn-model.extractFirstRealUserText）：有 source.kind
    // 只认 'user'；其它插件通知/提醒/审批变更/长期记忆块全部 skip（旧版只跳 user-approval+记忆块，
    // 仍会被 plugin:meow-memory 建库通知等占据命名源）。
    return extractFirstRealUserText(msgs);
  } catch { /* ignore */ }
  return '';
}

// 由首条用户消息文本派生根节点标题（截断 ROOT_TITLE_MAX 字 + 省略号）；无文本返回 null。
export function deriveRootTitle(firstUserText) {
  const t = String(firstUserText ?? '').trim();
  if (!t) return null;
  return t.length > ROOT_TITLE_MAX ? t.slice(0, ROOT_TITLE_MAX) + '…' : t;
}

// 确保树与根节点存在，并懒自动命名（用首条用户消息派生名）。永不抛。
export function ensureRootNamed(store, workspace, sessionId, firstUserText) {
  try {
    if (!workspace || !sessionId) return null;
    const derived = deriveRootTitle(firstUserText);
    if (!store.treeExists(workspace, sessionId)) {
      return store.initTree(workspace, sessionId, {
        sessionId,
        title: derived ?? DEFAULT_TREE_TITLE,
        rootTitle: derived ?? DEFAULT_ROOT_TITLE,
      });
    }
    const tree = store.loadTree(workspace, sessionId);
    if (!tree) return null;
    const root = tree.nodes && tree.nodes[tree.root];
    if (root && root.title === DEFAULT_ROOT_TITLE && derived && derived !== DEFAULT_ROOT_TITLE) {
      store.renameNode(workspace, sessionId, tree.root, derived);
      root.title = derived;
      if (tree.title === DEFAULT_TREE_TITLE) {
        store.setTreeTitle(workspace, sessionId, derived);
        tree.title = derived;
      }
    }
    return tree;
  } catch {
    return null;
  }
}

// 渲染当前树状态紧凑人读摘要（由 renderTreeState 改名，名实一致——
// 旧名易被误读为「模型上下文构造器」。模型上下文唯一构造面是 renderInjectedContext；
// 本函数只服务 /tree 命令的人读输出（commands.js），不进模型上下文）。失败返回空串。
// config（可选）：digestPeriod 等——会话记忆段（【上一次X】接续）随输出带上。
export function renderTreeStatusText(store, workspace, sessionId, config = {}) {
  try {
    if (!workspace || !sessionId) return '';
    const structure = store.treeStructure(workspace, sessionId);
    if (!structure) return '';
    const nodes = Array.isArray(structure.nodes) ? structure.nodes : [];
    const active = nodes.find((n) => n && n.id === structure.activeNodeId);
    const root = nodes.find((n) => n && n.id === structure.root);
    // 最近节点按 updatedAt 降序。
    const recent = nodes.slice()
      .sort((a, b) => String((b && b.updatedAt) ?? '').localeCompare(String((a && a.updatedAt) ?? '')))
      .slice(0, 3)
      .map((n) => n && n.title)
      .filter(Boolean);
    let globalCount = 0;
    try { globalCount = (store.listGlobal(workspace) ?? []).length; } catch { /* ignore */ }
    const titleOf = (id) => { const n = nodes.find((x) => x && x.id === id); return n ? n.title : String(id); };
    const lines = [
      '## 当前树状态（自动注入）',
      `- 树标题：${structure.title ?? DEFAULT_TREE_TITLE} · 节点数：${nodes.length} · 活跃节点：${active ? `${active.title}（${active.id}）` : '无'}`,
      `- 根节点：${root ? root.title : '无'}`,
    ];
    // 手动 links 行（树级视角，"linked by the user"）——对称 map 按 id 字典序去重成对列出。
    const links = structure.links && typeof structure.links === 'object' ? structure.links : {};
    const pairs = [];
    for (const [id, targets] of Object.entries(links)) {
      for (const t of Array.isArray(targets) ? targets : []) {
        if (typeof t === 'string' && t && id < t) pairs.push(`${titleOf(id)}↔${titleOf(t)}`);
      }
    }
    if (pairs.length) lines.push(`- linked by the user: ${pairs.join('、')}`);
    if (recent.length) lines.push(`- 最近节点（≤3）：${recent.join('、')}`);
    lines.push(`- 全局提炼：${globalCount} 条（.dsh-trees/_global）`);
    lines.push('提示：完整树用 tree_read(what=structure) 查看。建卡/分叉/发散这类树生长动作由用户驱动——你没有建卡或写树的工具；蒸馏（tree_digest）在用户要求时执行；你判断探索告一段落、记忆值得沉淀时，也可以主动调用。');
    // 会话记忆段——Q 树会话记忆优先（整篇）/最新 digest 摘要段回落
    // （digest.js 共用路径，「别做两套」纪律）。无记忆/读取失败 → 空串不注入。
    try {
      const memoryBlock = renderSessionMemoryBlock(workspace, sessionId, config);
      if (memoryBlock) lines.push(memoryBlock);
    } catch { /* ignore */ }
    // 项目记忆段（project-memory.md 整篇，<project_memory> 块；根+卡片会话都
    // 注入——项目对话请求附记忆，根卡也是卡）。无记忆 → 空串不注入。
    try {
      const projBlock = renderProjectMemoryBlock(workspace, sessionId);
      if (projBlock) lines.push(projBlock);
    } catch { /* ignore */ }
    return lines.join(NL);
  } catch {
    return '';
  }
}

// 活预设解析：DSH 模式切换写 agent-preset/selected 投影事件，
// header.agentPreset 保持创建时定格值（官方语义：dsh-agent-preset-registry/session.ts
// 投影 init=header、事件更新后续；dsh-api-session-controller 的 presetForSession 读投影）。
// 只读 header 会漏「新建会话→切树状思考」的会话（诞生/注入全跳过——CUA 轮实证：
// header=standard 而 live=tree）。优先 agentPresets 服务投影，缺失回退 header。
function livePreset(ctx, session) {
  try {
    const svc = ctx && typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined;
    const p = svc && typeof svc.presetForSession === 'function' ? svc.presetForSession(session) : undefined;
    if (typeof p === 'string' && p) return p;
  } catch { /* 服务缺失 → header 回退 */ }
  return (session && session.header && session.header.agentPreset) || null;
}

// 模型可见的树上下文（自动附加块形态，投递 A=systemPrompt.section）。
// 顺序：解读规则 guide → <session_memory>（DSH 自有层，保留）→ <project_memory> →
// <summary_scope>（仅总结卡）→ 主题标签。旧的「当前树状态/卡片上下文/卡片地图大纲」不再进入模型上下文。
export function renderInjectedContext({ store, workspace, treeId, sessionId, config = {}, readEvents } = {}) {
  try {
    const tree = store.loadTree(workspace, treeId);
    if (!tree || !tree.nodes) return '';
    const nodes = tree.nodes;
    const node = Object.values(nodes).find((n) => n && n.sessionId === sessionId);
    if (!node) return '';
    const parts = [renderContextGuide()];
    try {
      const mem = renderSessionMemoryBlock(workspace, treeId, config);
      if (mem) parts.push(mem);
    } catch { /* 会话记忆失败不影响其余块 */ }
    const blocks = renderContextBlocks({ store, workspace, treeId, nodeId: node.id, readEvents });
    if (blocks) parts.push(blocks);
    return parts.filter(Boolean).join('\n\n');
  } catch { return ''; }
}

// 按回合冻结的 key：该会话最新 turn/start 的 data.turn（无 turn 事件时 '0'）。
// 同一回合的后续 step（工具往返）复用首次算出的注入文本，避免 DSH 因 section 文本变化
// 在回合中途补 "The following replaces the earlier instructions from tree-state."（实证翻车点）。
function currentTurnKey(sessionId) {
  try {
    const events = readSessionRawEvents(sessionId) || [];
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const e = events[i];
      if (e && e.type === 'turn/start') return `turn:${e.data && e.data.turn != null ? e.data.turn : '?'}`;
      if (e && e.type === 'turn/end') { /* 下一 turn 尚未开始：沿用当前 key 以保持末回合文本稳定 */ }
    }
    return 'turn:0';
  } catch { return 'turn:0'; }
}

// turnFreezeCache 移入 registerSessionIntegration 实例作用域
//（模块级永久保留会在插件重载/配置变更后不失效）。dispose 时清空。

// 注册树状态注入（systemPrompt.section）。返回 disposer；systemPrompt 不可用时跳过（不抛）。
// configManager 注入（root 入口）——tree-mode 节经统一 getConfig()
// 读配置（volatile 视图优先 + live 源补缺 + 认知源合并；组装时读取=保存后恒新鲜）。
// 回退路径（单测直传 config、无 manager）：config 直读，无 live 源。
//  双模批：termPatch（默认 true）= dsh-term-patch @@ 补丁在位判据（index.js 经
// lib/term-patch.js 探针传入）——false 时 tree-mode 节撤智能标记指令（旁问走划选右键）。
export function registerSessionIntegration(ctx, { store, config = {}, logger, configManager = null, termPatch = true } = {}) {
  let sp;
  try { sp = ctx && ctx.systemPrompt; } catch { sp = undefined; }
  if (!sp && ctx && typeof ctx.get === 'function') {
    try { sp = ctx.get('systemPrompt'); } catch { sp = undefined; }
  }
  if (!sp || typeof sp.section !== 'function') {
    if (logger && typeof logger.warn === 'function') logger.warn('[dsh-tree-session] systemPrompt 服务不可用，跳过树状态注入');
    return () => {};
  }
  if (config.sessionIntegration === false) {
    if (logger && typeof logger.info === 'function') logger.info('[dsh-tree-session] 树状态注入已由配置关闭');
    return () => {};
  }
  // 回合冻结缓存——实例作用域（随插件 dispose 清空；模块级则不失效）。
  const turnFreezeCache = new Map();
  // bindLiveSettings 调用移除——live 绑定归 configManager（index.js/tools-plugin.js
  // apply 时 bindLive）；本函数只经 configManager.getConfig() 读（回退路径无 manager → config 直读）。
  const hasConfigManager = !!(configManager && typeof configManager.getConfig === 'function');
    try {
      const dispose = sp.section({
      name: 'tree-state',
      order: 500,
      text: (context) => {
        try {
          const session = context && context.session;
          if (!session) return '';
          const header = session.header ?? {};
          // origin 守卫放宽：树节点子 session（origin=subagent）仍注入（session tab 是树入口）；
          // 非树成员的 subagent/side 在下方 rc 分支被排除。
          const sessionId = header.id ?? session.id;
          if (!sessionId) return '';
          const workspace = typeof header.cwd === 'string' && header.cwd.length > 0 ? header.cwd : '';
          if (!workspace) return '';
          const isTreePreset = livePreset(ctx, session) === TREE_PRESET_ID;
          // 树解析优先级：自有树（treeId=sessionId，根会话）→ index 反查父树（卡片会话）
          // → 仅 tree 预设的会话才允许新建自有树。卡片会话不得按 sessionId 建空树。
          let treeId = null;
          let isRoot = false;
          // 守卫：index 把该会话映射到别的树（卡片会话）时，反查优先于 sessionId 自有树
          // （自愈历史 bug 残留的按 sessionId 建的垃圾树）。
          const idxTreeId = store.resolveTreeForSession(workspace, sessionId);
          if (store.treeExists(workspace, sessionId) && idxTreeId && idxTreeId !== sessionId && store.treeExists(workspace, idxTreeId)) {
            treeId = idxTreeId;
            isRoot = false;
          } else if (store.treeExists(workspace, sessionId)) {
            treeId = sessionId;
            isRoot = true;
          } else {
            const rc = resolveTreeContext(store, workspace, sessionId);
            if (rc) {
              treeId = rc.treeId;
              isRoot = rc.isRoot;
            } else if (isTreePreset && header.origin !== 'subagent' && header.origin !== 'side') {
              treeId = sessionId;
              isRoot = true;
            } else {
              return '';
            }
          }
          if (isRoot) ensureRootNamed(store, workspace, treeId, extractFirstUserText(session));
          // 按回合冻结（投递 A）：缓存 key = 会话 + 最新 turn 号；缓存失效时重算。
          const key = `${workspace}|${treeId}|${sessionId}|${currentTurnKey(sessionId)}`;
          const hit = turnFreezeCache.get(sessionId);
          // ③：命中 delete+set 续期（真 LRU）——Map.set 已存在键不动
          // 插入序——「最多 64 条」驱逐会针对最早插入而非最久未用（热会话反而先被逐）。
          if (hit && hit.key === key) {
            turnFreezeCache.delete(sessionId);
            turnFreezeCache.set(sessionId, hit);
            return hit.text;
          }
          const text = renderInjectedContext({ store, workspace, treeId, sessionId, config });
          // 只缓存非空（新树首帧尚无内容时下个 step 可重试）；最多保留 64 个会话条目。
          if (text) {
            turnFreezeCache.delete(sessionId); // 重算也续期（同 ③）
            turnFreezeCache.set(sessionId, { key, text });
            if (turnFreezeCache.size > 64) {
              const firstKey = turnFreezeCache.keys().next().value;
              if (firstKey !== sessionId) turnFreezeCache.delete(firstKey);
            }
          }
          return text;
        } catch (e) {
          if (logger && typeof logger.warn === 'function') logger.warn(`[dsh-tree-session] 树状态注入失败（已忽略）：${(e && e.message) || e}`);
          return '';
        }
      },
    });
    if (logger && typeof logger.info === 'function') logger.info('[dsh-tree-session] 树状态注入已注册（systemPrompt 节 tree-state）');
    // mode 人设节——独立 section（name='tree-mode'，order 490 先于 tree-state），
    // 仅 tree 预设会话注入（卡片会话 agentPreset=tree 同样命中）。config.treeAgentMode
    // ∈ {host,analyst,concise,comprehensive}（默认 host）。免改预设、HMR 友好。
    let disposeMode = () => {};
    try {
      const dm = sp.section({
        name: 'tree-mode',
        order: 490,
        text: (context) => {
          try {
            const session = context && context.session;
            if (livePreset(ctx, session) !== TREE_PRESET_ID) return '';
            // 热应用：统一 getConfig()
            //（volatile 视图优先 + live 源补缺 + 认知源合并）——设置页改完下次会话组装
            // 即生效，无需重启。回退路径（单测直传 config、无 manager）：config 直读。
            const modeCfg = hasConfigManager ? configManager.getConfig() : config;
            const merged = hasConfigManager
              ? { cognitiveLevels: modeCfg.cognitiveLevels, userBackground: modeCfg.userBackground }
              : mergeCognitiveSource(config, null);
            //  双模批：termPatch 透传——补丁在位才教 @@ 智能标记（见 registerSessionIntegration 头注）。
            return renderModePersona(resolveMode(modeCfg), merged, { termPatch });
          } catch { return ''; }
        },
      });
      if (typeof dm === 'function') disposeMode = dm;
    } catch (e) {
      if (logger && typeof logger.warn === 'function') logger.warn(`[dsh-tree-session] tree-mode 人设节注册失败（已忽略）：${(e && e.message) || e}`);
    }
    return () => {
      try { if (typeof dispose === 'function') dispose(); } catch { /* ignore */ }
      try { disposeMode(); } catch { /* ignore */ }
      turnFreezeCache.clear(); // 实例作用域缓存随 dispose 清空
    };
  } catch (e) {
    if (logger && typeof logger.warn === 'function') logger.warn(`[dsh-tree-session] 树状态注入注册失败（已忽略）：${(e && e.message) || e}`);
    return () => {};
  }
}
