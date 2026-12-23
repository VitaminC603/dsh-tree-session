// dsh-tree-session · tree_lookup_history 的 meow-memory 查询解析器

// 定位：为树会话提供只读的历史记忆查询（检索本工作区长期记忆条目）。
// DSH 适配：独立注册 tree_lookup_history 工具 + 只读查询参数。

// 解析链（语义=meow-memory memory_search 包装，树作用域过滤可选）：
//   1) ctx.tools.execute('memory_search')——当前作用域可见时；/tree-export 同款判定（get 不到=不可用）。
//   2) SQLite 只读回退——<workspace>/.dsh-meow/memory.db（node:sqlite DatabaseSync，
//      七层表 content LIKE 检索；DB 缺失/node:sqlite 不可用 → 明确不可用消息）。
// 只读纪律：只 SELECT，不写记忆（写面 memory_remember 等由树会话内自行开放）。

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const MEM_DB_REL = path.join('.dsh-meow', 'memory.db');
const TABLES = ['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules'];

// SQLite 只读回退查询。返回 {source:'sqlite', hits:[{level,id,content,project,updatedAt}]}
// 或 {source:'unavailable', reason}。永不抛。
export function lookupSqlite(workspace, { query, k = 5, project, days } = {}, dbPath) {
  const p = dbPath || (workspace ? path.join(workspace, MEM_DB_REL) : null);
  if (!p) return { source: 'unavailable', reason: '无 workspace，无法定位 meow-memory 库' };
  let DatabaseSync = null;
  try {
    // node:sqlite（Node ≥22.5 实验、≥23 稳定）；旧运行时不可用 → 降级消息。
    const mod = require('node:sqlite');
    DatabaseSync = mod && mod.DatabaseSync ? mod.DatabaseSync : null;
  } catch { /* ignore */ }
  if (!DatabaseSync) return { source: 'unavailable', reason: 'node:sqlite 不可用且 memory_search 不可用——在 memory 工具可用的会话使用' };
  try {
    let db;
    try { db = new DatabaseSync(p, { readOnly: true }); } catch { db = new DatabaseSync(p); } // 只读打开失败 → 普通打开（仅 SELECT）
    const limit = Math.min(Math.max(Number.isFinite(k) ? Number(k) : 5, 1), 50);
    const like = `%${String(query).trim()}%`;
    const hits = [];
    for (const table of TABLES) {
      try {
        const rows = db.prepare(`SELECT id, content, project, updated_at FROM ${table} WHERE status = 'active' AND content LIKE ? ORDER BY updated_at DESC LIMIT ?`).all(like, limit);
        for (const r of rows || []) {
          if (project && String(r.project ?? '') !== String(project)) continue;
          if (Number.isFinite(days) && days > 0 && String(r.updated_at ?? '') < new Date(Date.now() - days * 24 * 3600 * 1000).toISOString()) continue;
          hits.push({ level: table, id: String(r.id ?? ''), content: String(r.content ?? '').slice(0, 300), project: r.project ?? null, updatedAt: r.updated_at ?? null });
        }
      } catch { /* 表不存在/列缺失 → 跳过该层 */ }
    }
    try { db.close(); } catch { /* ignore */ }
    hits.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
    return { source: 'sqlite', hits: hits.slice(0, limit) };
  } catch (e) {
    return { source: 'unavailable', reason: `meow-memory 库读取失败：${(e && e.message) || e}` };
  }
}

// 构造 memory_search 解析器（buildTools deps.memorySearch）。
// 返回 async ({query,k,project,days,workspace}) → {source, text?, hits?, reason?}。永不抛。
export function makeMemorySearchResolver(ctx) {
  return async ({ query, k, project, days, workspace } = {}) => {
    // 1) tools.execute 路径（当前作用域 memory_search 可见时）。
    try {
      const tools = ctx && typeof ctx.tools === 'object' ? ctx.tools : null;
      if (tools && typeof tools.get === 'function' && typeof tools.execute === 'function' && tools.get('memory_search')) {
        const args = { query, k: Number.isFinite(k) ? k : 5 };
        if (project) args.project = project;
        if (Number.isFinite(days) && days > 0) args.days = days;
        const res = await tools.execute({
          calls: [{ type: 'tool-call', id: `tree-lookup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name: 'memory_search', arguments: JSON.stringify(args) }],
        });
        const r = res && Array.isArray(res.results) ? res.results[0] : null;
        if (r && !r.isError) {
          const text = Array.isArray(r.content)
            ? r.content.filter((c) => c && c.type === 'text').map((c) => c.text).join('\n')
            : '';
          return { source: 'memory_search', text };
        }
      }
    } catch { /* 落 SQLite 回退 */ }
    // 2) SQLite 只读回退。
    return lookupSqlite(workspace, { query, k, project, days });
  };
}
