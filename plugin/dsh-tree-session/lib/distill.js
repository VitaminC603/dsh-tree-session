// dsh-tree-session · 蒸馏编排（共享：run-digest 端点 + tree_digest 工具）

// 三产物：周期 digest（结构化总结，_global digest-<period>-<date>）
// + 树会话记忆（整篇重写，per-tree session-memory.md）+ 项目记忆（整篇重写，
// per-tree project-memory.md）。
// 触发面：
//   - 面板手动蒸馏按钮与周期下拉**已移除**；周期 schedule 任务不做（「有点麻烦」）。
//   - 触发面 = agent 工具 tree_digest（lib/tools.js）+ 用户自排的自动化任务。
// ① 三产物各自 try/catch 互不阻塞——digest 解析失败
//   不拖垮两个记忆产物；② signal 透传 runAnalyst
//   （作业队列取消语义）。
// 双入口现实：root 入口的 run-digest 端点经
// runDistillationQueued 走 root 入口队列（与 auto-context 串行）；tree_digest 工具
// 内联执行（tools-plugin.js 不建队列——双入口拓扑无法跨入口共享队列实例）。
// 同树串行化由锁内聚承担：updateProjectMemory/updateTreeMemory 各自带 per-treeKey
// 进程内互斥链（project-memory.js/tree-memory.js）——正确性不依赖调用方排队。
// 语义：treeId 可选（缺省=仅 digest）。

import { runDigest, resolveDigestPeriod } from './digest.js';
import { updateTreeMemory } from './tree-memory.js';
import { updateProjectMemory } from './project-memory.js';

export async function runDistillation({ llm, config = {}, workspace, treeId = null, signal = null } = {}) {
  if (!workspace) throw new Error('runDistillation: workspace 必填');
  const period = resolveDigestPeriod(config);
  const cfg = Object.assign({}, config, { digestPeriod: period });
  const out = {};
  // digest 失败不阻塞两个记忆产物（各自 try/catch）。
  try {
    const digest = await runDigest({ llm, config: cfg, workspace, signal });
    Object.assign(out, digest); // 成功：digest 字段平铺（旧响应形状兼容）
  } catch (e) {
    out.digest = { ok: false, error: String((e && e.message) || e) };
  }
  if (treeId) {
    try { out.treeMemory = await updateTreeMemory({ llm, config: cfg, workspace, treeId, signal }); }
    catch (e) { out.treeMemory = { ok: false, error: String((e && e.message) || e) }; }
    try { out.projectMemory = await updateProjectMemory({ llm, config: cfg, workspace, treeId, signal }); }
    catch (e) { out.projectMemory = { ok: false, error: String((e && e.message) || e) }; }
  }
  return out;
}

// 经树级作业队列执行蒸馏（per-tree 串行 + 全局并发上限 + signal 取消）。
// jobs 缺省（无队列）→ 内联 runDistillation（旧行为）。treeKey 同 auto-context 口径
// （`${workspace}|${treeId}`；无 treeId 时 workspace 级键）。
export async function runDistillationQueued({ jobs, llm, config = {}, workspace, treeId = null } = {}) {
  if (!workspace) throw new Error('runDistillationQueued: workspace 必填');
  if (!jobs || typeof jobs.enqueue !== 'function') {
    return runDistillation({ llm, config, workspace, treeId });
  }
  const treeKey = treeId ? `${workspace}|${treeId}` : workspace;
  return jobs.enqueue(treeKey, (signal) => runDistillation({ llm, config, workspace, treeId, signal }));
}
