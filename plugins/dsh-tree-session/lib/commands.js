// dsh-tree-session · /tree 命令（客户端面板的 Host 半边）

// 「一个操作，两个调用方」（dsh-doc user-actions.md）：操作在此实现一次为 Host 入口，
// client 按钮经 ctx.remote.commands.execute('/tree') 调用，agent 侧有同语义的 tree_read 工具。
// handler 复用 session.js 的 renderTreeStatusText 渲染树状态人读摘要（改名，名实一致）。
// 永不抛（返回 CommandResult error）。
// commands 服务可选解析（ctx.commands 或 ctx.get('commands')），缺失时跳过、不崩插件。

import { renderTreeStatusText } from './session.js';
import { exportGlobalToMemory } from './memory-export.js';

function resolveCommands(ctx) {
  if (!ctx) return null;
  try { if (ctx.commands && typeof ctx.commands.register === 'function') return ctx.commands; } catch { /* not injected */ }
  if (typeof ctx.get === 'function') {
    try {
      const c = ctx.get('commands');
      if (c && typeof c.register === 'function') return c;
    } catch { /* ignore */ }
  }
  return null;
}

export function registerTreeCommand(ctx, { store, logger } = {}) {
  const commands = resolveCommands(ctx);
  if (!commands) {
    if (logger && typeof logger.warn === 'function') logger.warn('[dsh-tree-session] commands 服务不可用，跳过 /tree 命令注册');
    return () => {};
  }
  try {
    const dispose = commands.register({
      name: 'tree',
      description: '显示当前会话想法树状态（节点数、活跃节点、根节点、最近节点、全局提炼数）',
      handler: async (invocation) => {
        try {
          const agent = invocation && invocation.agent;
          const header = (agent && agent.session && agent.session.header) || {};
          const workspace = typeof header.cwd === 'string' && header.cwd.length > 0 ? header.cwd : null;
          const sessionId = typeof header.id === 'string' && header.id.length > 0 ? header.id : (agent && typeof agent.id === 'string' ? agent.id : null);
          if (!workspace || !sessionId) return { kind: 'error', text: 'tree: 无法确定工作区或会话 id（需在带工作区的树会话内使用）' };
          // 卡片会话（treeId≠sessionId）→ index 反查父树
          // （与 tools.js ctxOf 同语义）。header.id 直当 treeId 会令卡片会话 treeExists=false
          // → 误导「还没有想法树」（树明明在父会话名下）。
          let treeId = sessionId;
          let viaCard = false;
          try {
            const idx = store.resolveTreeForSession(workspace, sessionId);
            if (idx && idx !== sessionId && store.treeExists(workspace, idx)) { treeId = idx; viaCard = true; }
          } catch { /* 反查失败 → 保留 sessionId（根会话自有树口径） */ }
          if (!store.treeExists(workspace, treeId)) {
            return { kind: 'success', text: '当前会话还没有想法树——树状思考会话在首轮对话时会自动建树；树建起来之后，可以用 tree_consult 咨询 analyst。' };
          }
          const summary = renderTreeStatusText(store, workspace, treeId);
          const note = viaCard ? '（卡片会话，显示父树状态）\n' : '';
          return { kind: 'success', text: (summary ? note + summary : summary) || '（树状态为空）' };
        } catch (e) {
          return { kind: 'error', text: `tree 命令失败：${(e && e.message) || e}` };
        }
      },
    });
    if (logger && typeof logger.info === 'function') logger.info('[dsh-tree-session] /tree 命令已注册');
    return typeof dispose === 'function' ? dispose : () => {};
  } catch (e) {
    if (logger && typeof logger.warn === 'function') logger.warn(`[dsh-tree-session] /tree 命令注册失败（已忽略）：${(e && e.message) || e}`);
    return () => {};
  }
}

// /tree-export：把 .dsh-trees/_global 全局提炼灌入 meow-memory。
// memory_remember 经 ctx.tools 解析；树会话内被守卫遮蔽时给出清晰开口指引（不崩）。
export function registerTreeExportCommand(ctx, { store, logger } = {}) {
  const commands = resolveCommands(ctx);
  if (!commands) {
    if (logger && typeof logger.warn === 'function') logger.warn('[dsh-tree-session] commands 服务不可用，跳过 /tree-export 命令注册');
    return () => {};
  }
  try {
    const dispose = commands.register({
      name: 'tree-export',
      description: '把当前工作区 .dsh-trees/_global 的全局提炼灌入 meow-memory（需 memory 工具在当前会话可用）',
      handler: async (invocation) => {
        try {
          const agent = invocation && invocation.agent;
          const header = (agent && agent.session && agent.session.header) || {};
          const workspace = typeof header.cwd === 'string' && header.cwd.length > 0 ? header.cwd : null;
          if (!workspace) return { kind: 'error', text: 'tree-export: 无法确定工作区（需在带工作区的会话内使用）' };
          const tools = ctx.tools && typeof ctx.tools.execute === 'function' ? ctx.tools : null;
          if (!tools) return { kind: 'error', text: 'tree-export: tools 服务不可用' };
          if (typeof ctx.tools.get === 'function' && !ctx.tools.get('memory_remember')) {
            return { kind: 'error', text: 'tree-export: memory_remember 在当前会话不可用——在 memory 工具可用的会话运行 /tree-export。' };
          }
          const remember = async (item) => {
            const res = await tools.execute({
              calls: [{ type: 'tool-call', id: `tree-export-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name: 'memory_remember', arguments: JSON.stringify({ content: item.content, project: item.project, level: item.level, importance: item.importance, keywords: item.keywords }) }],
              signal: typeof AbortController === 'function' ? new AbortController().signal : undefined,
            });
            const r = res && Array.isArray(res.results) ? res.results[0] : null;
            if (r && r.isError) throw new Error((r.content && r.content[0] && r.content[0].text) || 'memory_remember 失败');
          };
          const result = await exportGlobalToMemory({ store, workspace, remember, logger });
          if (result.reason && result.ok === 0) return { kind: 'success', text: `tree-export: ${result.reason}` };
          return { kind: 'success', text: `tree-export 完成：${result.ok}/${result.total} 条全局提炼已灌入 meow-memory${result.skip ? `（${result.skip} 条失败，见日志）` : ''}` };
        } catch (e) {
          return { kind: 'error', text: `tree-export 失败：${(e && e.message) || e}` };
        }
      },
    });
    if (logger && typeof logger.info === 'function') logger.info('[dsh-tree-session] /tree-export 命令已注册');
    return typeof dispose === 'function' ? dispose : () => {};
  } catch (e) {
    if (logger && typeof logger.warn === 'function') logger.warn(`[dsh-tree-session] /tree-export 命令注册失败（已忽略）：${(e && e.message) || e}`);
    return () => {};
  }
}
