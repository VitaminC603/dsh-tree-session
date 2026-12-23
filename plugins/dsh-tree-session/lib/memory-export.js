// dsh-tree-session · meow-memory 合流

// 树蒸馏/提炼产物落 .dsh-trees/_global/（markdown + index.json）——写面现为 tree_digest
// 。
// 本模块读取 _global 条目、格式化为 meow-memory 灌入载荷，经注入的 remember 函数批量灌入。
// 设计要点：灌入仅由 /tree-export 命令触发（commands.js 接线），树会话内无
// 自动触发面；/tree-export 运行于 memory 工具可用的上下文。
// （scoping 预设栈限可见性、写面开放——见 memory-lookup.js 头注。）
// remember 依赖注入（生产由 commands.js 经 ctx.tools 接线，单测用 mock），核心逻辑可测。

const EXPORT_PROJECT = 'dsh-tree-session';

// 读取 _global 条目 → meow-memory 灌入载荷数组。空内容条目跳过。永不抛。
export function buildGlobalExports(store, workspace) {
  if (!store || !workspace) return [];
  let entries = [];
  try { entries = store.listGlobal(workspace) ?? []; } catch { return []; }
  const out = [];
  for (const e of entries) {
    if (!e || !e.name) continue;
    let content = '';
    try { content = store.readGlobal(workspace, e.name) ?? ''; } catch { content = ''; }
    content = String(content).trim();
    if (!content) continue;
    out.push({
      name: e.name,
      content,
      project: EXPORT_PROJECT,
      level: 'topic',
      importance: 2,
      keywords: [],
      treeId: e.treeId ?? null,
      createdAt: e.createdAt ?? null,
    });
  }
  return out;
}

// 批量灌入：对每条载荷调 remember（注入函数）。remember 抛错 → 该条 skip + warn，不中断其余。
export async function exportGlobalToMemory({ store, workspace, remember, logger } = {}) {
  const items = buildGlobalExports(store, workspace);
  if (items.length === 0) return { total: 0, ok: 0, skip: 0, reason: '无全局提炼可导出（.dsh-trees/_global 为空）' };
  if (typeof remember !== 'function') return { total: items.length, ok: 0, skip: items.length, reason: 'remember 注入缺失' };
  let ok = 0;
  let skip = 0;
  for (const item of items) {
    try {
      await remember(item);
      ok += 1;
    } catch (e) {
      skip += 1;
      if (logger && typeof logger.warn === 'function') logger.warn(`[dsh-tree-session] 全局提炼「${item.name}」灌入失败：${(e && e.message) || e}`);
    }
  }
  return { total: items.length, ok, skip };
}
