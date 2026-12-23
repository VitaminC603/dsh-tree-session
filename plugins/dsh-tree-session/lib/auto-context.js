// dsh-tree-session · 真实回合完成后的自动上下文维护

// 投递 A（systemPrompt.section 按回合冻结）+ 项目记忆增量自动更新 +
// 回合标题（turn-titles.js sidecar 补齐，DSH 无 turnTitle 实体）+ 与 meow-memory 完全独立。

// 触发：`session/event` 的 `turn/end`（post-commit durable）→ 防抖合批（每树 1.2s）→
// 树级作业队列（lib/tree-jobs.js）：per-tree 串行 + 全局并发上限 2 + AbortSignal：
//   ① 回合同步：为该会话刚完成的真实回合生成 <turn-titles.json> 条目
//   ② 卡片标题：仍是默认标题且 cardTitleAuto=true → generateCardTitle（标题素材=回合标题）
//   ③ 项目记忆：updateProjectMemory 增量（游标 project-memory-meta.json；LLM 失败/产出空
//      不推进游标、旧记忆原样保留，下个 turn 或下次启动补做）
// 跳过：全合成轮（meow-memory reflect/dream 等 0 条 source.kind==='user'）、非树会话、
// 非树成员子代理。
// 独立性：只写 .dsh-trees/<treeId>/{turn-titles.json, project-memory.md, project-memory-meta.json}；
// 不读/不写 meow-memory 的 db，也不依赖其任何接口（读 DSH session log 时用 turn-model 的
// source.kind==='user' 判据把它的注入消息全部过滤）。

// 修正：
//   - catch 里未定义变量 item → nodeId（否则任何标题异常变 ReferenceError 掩盖真错）；
//     日志带 nodeId/sessionId/错误信息全上下文。
//   - ctx.on 返回的 disposer 保存并在 dispose 调用（丢弃 → 监听器常驻）。
//   - onTurnStopping 的延迟回调开头判 disposed；所有 timer 入集合统一清。
//   - runTree 单节点失败有限次退避重试（否则失败只等下个 turn）。
//   - chains 私有 Map → 共享树级作业队列（与 distill.runDistillation 串行化项目记忆
//     双写者）；signal 透传 generateTurnTitle/generateCardTitle/updateProjectMemory → runAnalyst；
//     插件 dispose abort 在途作业。

import * as store from './store.js';
import { collectRealTurns } from './turn-model.js';
import { generateTurnTitle, readTurnTitles } from './turn-titles.js';
import { updateProjectMemory } from './project-memory.js';
import { generateCardTitle, shouldAutoTitle } from './card-title.js';
import { syncSessionTitle } from './session-title-sync.js';
import { diagLog } from './diag.js';
import { createTreeJobQueue } from './tree-jobs.js';

const DEBOUNCE_MS = 1200;
const NODE_RETRY_MAX = 2;        // 单节点失败有限次重试
const NODE_RETRY_BASE_MS = 3000; // 退避基数（attempt × base）

function safeService(ctx, key) {
  try {
    const s = ctx && typeof ctx.get === 'function' ? ctx.get(key) : undefined;
    if (s) return s;
  } catch { /* ignore */ }
  try { return ctx ? ctx[key] : undefined; } catch { return undefined; }
}

function resolveLlm(ctx) { return safeService(ctx, 'llm'); }

function currentConfig(ctx, base) {
  const cfg = { ...(base || {}) };
  try {
    const dm = safeService(ctx, 'agentDefaultModel');
    const sel = dm && typeof dm.currentSelection === 'function' ? dm.currentSelection() : null;
    if (sel && sel.provider && sel.model) { cfg.consultProvider = sel.provider; cfg.consultModel = sel.model; }
  } catch { /* 选择不可用 → 用 config 路由 */ }
  return cfg;
}

// 解析 session 所属树：根会话（自有树）或卡片会话（index 反查）。非树返回 null。
function resolveTreeOfSession(workspace, sessionId) {
  try {
    if (store.treeExists(workspace, sessionId)) return sessionId;
    const idx = store.resolveTreeForSession(workspace, sessionId);
    if (idx && store.treeExists(workspace, idx)) return idx;
  } catch { /* ignore */ }
  return null;
}

export function registerAutoContext(ctx, { store: storeMod = store, config = {}, logger, jobQueue = null, configManager = null } = {}) {
  // 作业队列——注入（root/tools 入口共享）或缺省自建（单测）。
  const queue = jobQueue || createTreeJobQueue({ logger });
  const ownsQueue = !jobQueue;
  const pending = new Map(); // treeKey -> { workspace, treeId, dirty:Set<nodeId>, timer }
  const timers = new Set();  // 所有 timer 入集合，dispose 统一清
  const disposers = [];      // ctx.on 返回的 disposer
  let disposed = false;
  // 配置单源——configManager.getConfig()（volatile 视图优先 + live 源
  // 补缺；调用时读取=保存后恒新鲜）；回退路径（单测直传 config）：apply config 快照。
  const readConfigBase = () => {
    if (configManager && typeof configManager.getConfig === 'function') {
      try { return configManager.getConfig(); } catch { /* 回落 apply config */ }
    }
    return config;
  };

  const log = (kind, msg) => {
    diagLog(kind, msg);
    try { logger?.info?.(`[dsh-tree-session] ${kind}: ${msg}`); } catch { /* ignore */ }
  };

  const delay = (ms) => new Promise((resolve) => {
    const t = setTimeout(() => { timers.delete(t); resolve(); }, ms);
    timers.add(t);
    if (typeof t.unref === 'function') t.unref();
  });

  // 单节点处理（回合标题 + 卡片标题）。错误日志带 nodeId/sessionId 全上下文。
  const processNode = async (entry, nodeId, cfg, llm, signal) => {
    const { workspace, treeId } = entry;
    const tree = storeMod.loadTree(workspace, treeId);
    const node = tree && tree.nodes && tree.nodes[nodeId];
    if (!node || !node.sessionId) return;
    const turns = collectRealTurns(node.sessionId, { inheritSeed: !!node.inheritSeed, createdAt: node.createdAt });
    const completed = turns.filter((t) => t.completed);
    if (!completed.length) return;
    // 回合同步：检查最近 ≤3 个完成回合——缺标题或内容 hash 变化才生成（sidecar 里同 hash 跳过）。
    if (cfg.turnTitleAuto !== false) {
      const data = readTurnTitles(workspace, treeId);
      const nodeTitles = (data.nodes && data.nodes[nodeId]) || {};
      for (const turn of completed.slice(-3).reverse()) {
        const existing = nodeTitles[String(turn.n)];
        if (existing && existing.hash === turn.hash && existing.title) continue;
        const r = await generateTurnTitle({ llm, config: cfg, workspace, treeId, nodeId, turn, signal });
        if (r && r.ok) log('turn-title', `${nodeId}#${turn.n}${r.skipped ? ' (cached)' : ''} → ${r.title}`);
        else log('turn-title', `skip ${nodeId}#${turn.n}: ${(r && r.reason) || 'unknown'}`);
      }
    }
    if (cfg.cardTitleAuto === true && shouldAutoTitle(node)) {
      const r = await generateCardTitle({ store: storeMod, llm, config: cfg, workspace, treeId, nodeId, force: false, signal });
      if (r && r.ok) {
        log('auto-title', `${nodeId} → ${r.title} (via=${r.via})`);
        void syncSessionTitle(ctx, node.sessionId, r.title);
      } else {
        log('auto-title', `skip ${nodeId}: ${(r && r.reason) || 'unknown'}`);
      }
    }
  };

  const runTree = async (entry, signal) => {
    const { workspace, treeId } = entry;
    // currentConfig 基座经统一 getConfig()（保存后恒新鲜）；当前模型选择覆盖不变。
    const cfg = currentConfig(ctx, readConfigBase());
    const llm = resolveLlm(ctx);
    if (!llm) { log('auto', `skip ${treeId.slice(8, 16)}: llm 不可用`); return; }
    for (const nodeId of entry.dirty) {
      // 单节点失败有限次退避重试（disposed/aborted 即止）。
      let attempt = 0;
      for (;;) {
        if (disposed || (signal && signal.aborted)) break;
        try {
          await processNode(entry, nodeId, cfg, llm, signal);
          break; // 成功 → 下一节点
        } catch (e) {
          // 此处引用未定义 item 会 ReferenceError 掩盖真实错误；带全上下文。
          log('auto', `node ERR ${nodeId} tree=${treeId.slice(8, 16)} attempt=${attempt + 1}: ${String((e && e.message) || e)}`);
          attempt += 1;
          if (attempt > NODE_RETRY_MAX) break;
          await delay(NODE_RETRY_BASE_MS * attempt);
        }
      }
    }
    if (cfg.autoProjectMemory !== false) {
      try {
        const r = await updateProjectMemory({ llm, config: cfg, workspace, treeId, signal });
        log('project-memory', r && r.skipped ? `skip ${r.skipped}${r.migrated ? ' (migrated)' : ''}` : `ok turns=${r.turns} total=${r.total} first=${!!r.first}`);
      } catch (e) {
        log('project-memory', `ERR ${String((e && e.message) || e)}（旧记忆/游标保留，下轮重试）`);
      }
    }
  };

  const schedule = (workspace, treeId, nodeId) => {
    const key = `${workspace}|${treeId}`;
    let entry = pending.get(key);
    if (!entry) entry = { workspace, treeId, dirty: new Set(), timer: null };
    entry.dirty.add(nodeId);
    if (entry.timer) { clearTimeout(entry.timer); timers.delete(entry.timer); }
    const timer = setTimeout(() => {
      timers.delete(timer);
      pending.delete(key);
      if (disposed) return;
      // 入树级作业队列（per-tree 串行 + 全局并发上限 + signal）。
      const job = queue.enqueue(key, (signal) => runTree(entry, signal));
      job.catch((e) => log('auto', `ERR ${String((e && e.message) || e)}`));
    }, DEBOUNCE_MS);
    timers.add(timer);
    if (typeof timer.unref === 'function') timer.unref();
    entry.timer = timer;
    pending.set(key, entry);
  };

  const scheduleForSession = (session, source) => {
    const header = (session && session.header) || {};
    const workspace = typeof header.cwd === 'string' && header.cwd ? header.cwd : '';
    const sessionId = header.id || (session && session.id);
    if (!workspace || !sessionId) { diagLog('auto', `trigger ${source}: no workspace/sid`); return; }
    if (header.origin === 'subagent') return;
    const treeId = resolveTreeOfSession(workspace, sessionId);
    if (!treeId) { diagLog('auto', `trigger ${source}: not in tree sid=${String(sessionId).slice(8, 16)}`); return; }
    const tree = storeMod.loadTree(workspace, treeId);
    if (!tree || !tree.nodes) return;
    const node = Object.values(tree.nodes).find((n) => n && n.sessionId === sessionId);
    if (!node) { diagLog('auto', `trigger ${source}: no node for sid=${String(sessionId).slice(8, 16)}`); return; }
    const turns = collectRealTurns(sessionId, { inheritSeed: !!node.inheritSeed, createdAt: node.createdAt });
    const last = turns.length ? turns[turns.length - 1] : null;
    if (!last || !last.userText) { diagLog('auto', `trigger ${source}: no real turn sid=${String(sessionId).slice(8, 16)}`); return; }
    diagLog('auto', `trigger ${source}: node=${node.id} turns=${turns.length} lastCompleted=${!!last.completed}`);
    schedule(workspace, treeId, node.id);
  };

  const onEvent = (session, event) => {
    try {
      if (disposed || !event || event.type !== 'turn/end') return;
      scheduleForSession(session, 'turn/end');
    } catch (e) { log('auto', `event ERR ${String((e && e.message) || e)}`); }
  };

  // 双保险：agent/turn-stopping（serial，meow-memory 同款实证可用；payload 单对象）
  // 在 turn 即将收尾时触发；延迟 500ms 让 turn/end 落盘后按真实回合模型读取。
  // 延迟回调开头判 disposed（否则 dispose 后仍 schedule → 发起 LLM 调用）。
  const onTurnStopping = (payload) => {
    try {
      if (disposed) return;
      const agent = payload && payload.agent;
      const session = agent && agent.session;
      if (!session) return;
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (disposed) return;
        try { scheduleForSession(session, 'turn-stopping'); } catch { /* ignore */ }
      }, 500);
      timers.add(timer);
      if (typeof timer.unref === 'function') timer.unref();
    } catch (e) { log('auto', `turn-stopping ERR ${String((e && e.message) || e)}`); }
  };

  try {
    if (ctx && typeof ctx.on === 'function') {
      // 保存 ctx.on 返回的 disposer，dispose 时调用（丢弃 → 监听器常驻）。
      const d1 = ctx.on('session/event', onEvent);
      if (typeof d1 === 'function') disposers.push(d1);
      const d2 = ctx.on('agent/turn-stopping', onTurnStopping);
      if (typeof d2 === 'function') disposers.push(d2);
    } else log('auto', 'skip: ctx.on 不可用');
  } catch (e) { log('auto', `register ERR ${String((e && e.message) || e)}`); }

  return () => {
    disposed = true;
    for (const t of timers) { try { clearTimeout(t); } catch { /* ignore */ } }
    timers.clear();
    pending.clear();
    for (const d of disposers) { try { d(); } catch { /* ignore */ } }
    disposers.length = 0;
    // 自建队列时 dispose（abort 在途作业）；注入队列归入口持有（index.js disposer 统一 abort）。
    if (ownsQueue) queue.dispose();
  };
}
