// dsh-tree-session · 树会话记忆

// 树会话记忆设计：
//   - 形态=整篇重写：一份持续维护的树会话记忆文档，每次蒸馏把新条目
//     合并进去、推翻过时内容，输出完整新版（不是增量、不是周期分档）。
//   - 存储=<workspace>/.dsh-trees/<treeId>/session-memory.md（树目录内，per-tree）。
//   - 增量口径=与 digest 同源（collectDigestItemsFor：节点 updatedAt 增量 +
//     _global 提炼；since=收集时刻 sidecar collectedAt（无 sidecar 回退本记忆
//     文件 mtime），无记忆→全量+【更早的历史总结】=最新 digest 背景）。
//     pendingCorrections 近似同 digest 口径（DSH 无消息编辑事件）。
//     如实注：collectDigestItemsFor 已排除 digest 族条目
//     （DIGEST_ENTRY_NAME_RE，digest=输出非输入）；_global 唯一写方=digest.js
//     writeDigest（写 digest-<period>-<日期> 族）→「_global 提炼」侧结构性无新条目，
//     仅历史遗留 summary-* 条目可能流入。system prompt「卡片内容更新与全局提炼」
//     子句现处惰性状态（_global 无新条目）。
//   - 触发=随 蒸馏按钮（api run-digest 编排；手动，无 schedule——纪律）。
//   - 注入=digest.js renderSessionMemoryBlock 升级：树记忆存在→<session_memory>
//     块整篇注入（coveredUntil=文件 mtime；host 模式加 tree_lookup_history 提示
//     行——j 块语义，工具名映射）；无记忆→回落最新 digest 摘要段（既有行为）。
//   - 决定基线：digest 三档独立模型不变；Q 记忆是 digest 之外的第二产物，
//     两者共用增量收集路径（「别做两套」纪律）。

// 措辞适配（树会话语境）：探索面用「想法树探索」表述；「消息」→「条目」
// （输入面是树活动条目而非原始消息流——树卡片会话无「消息离开直接视野」语义，
// 适配为「新近活动即将被吸收」）。其余（3000 字上限/六小节/整篇重写纪律/
// 收尾行）功能指令不变。

// 循环依赖纪律：digest.js 静态 import 本模块（renderSessionMemoryBlock 读树记忆），
// 本模块对 digest.js 的依赖（增量收集器）一律函数内动态 import（runDigest 的
// analyst 模块动态 import 同款范式）。

import fs from 'node:fs';
import path from 'node:path';
import * as store from './store.js';

export const TREE_MEMORY_FILE = 'session-memory.md';
// 收集时刻 sidecar——增量游标从「输出文件 mtime」
// 改「收集时刻」。旧洞：since=旧文件 mtime（LLM 前取）→ LLM 窗口期内的树活动
// （updatedAt < 写入时刻）被下轮 since=新 mtime 过滤——永久跳过。sidecar 记本次收集时刻，
// 写成功后更新；无 sidecar（旧数据）→ 旧 mtime 行为兜底（向后兼容）。
export const TREE_MEMORY_META_FILE = 'tree-memory-meta.json';

// ---- 存储（树目录内单文件；coveredUntil=文件 mtime（展示用）；增量游标=sidecar collectedAt）----

export function treeMemoryPath(workspace, treeId) {
  return path.join(store.treeDir(workspace, treeId), TREE_MEMORY_FILE);
}

// 读树会话记忆。无文件/读取失败 → null。有文件 → {text, updatedAt(ms), updatedAtIso}。
export function readTreeMemory(workspace, treeId) {
  try {
    const p = treeMemoryPath(workspace, treeId);
    if (!fs.existsSync(p)) return null;
    const text = fs.readFileSync(p, 'utf8');
    const mtimeMs = fs.statSync(p).mtimeMs;
    return { text, updatedAt: mtimeMs, updatedAtIso: new Date(mtimeMs).toISOString() };
  } catch {
    return null;
  }
}

// 写树会话记忆（整篇覆盖）。返回路径。
export function writeTreeMemory(workspace, treeId, text) {
  const p = treeMemoryPath(workspace, treeId);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, String(text ?? ''), 'utf8');
  return p;
}

// ---- 收集时刻 sidecar（tree-memory-meta.json {collectedAt}）----

export function treeMemoryMetaPath(workspace, treeId) {
  return path.join(store.treeDir(workspace, treeId), TREE_MEMORY_META_FILE);
}

export function readTreeMemoryMeta(workspace, treeId) {
  try {
    const p = treeMemoryMetaPath(workspace, treeId);
    if (!fs.existsSync(p)) return null;
    const o = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!o || typeof o !== 'object') return null;
    return typeof o.collectedAt === 'string' && o.collectedAt ? { collectedAt: o.collectedAt } : null;
  } catch { return null; }
}

export function writeTreeMemoryMeta(workspace, treeId, meta) {
  const p = treeMemoryMetaPath(workspace, treeId);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ collectedAt: meta.collectedAt, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
  fs.renameSync(tmp, p);
  return p;
}

// ---- prompt ----

export function buildTreeMemorySystem() {
  return [
    '你的任务是替 AI 担任用户想法树探索的「记忆管家」，维护一份持续更新的「会话记忆」。树状探索就像一条无限延伸的对话线：用户从根会话开启一棵树，在卡片里可以深入、向外发散、换个方向分支，也可以收拢做小结；AI 每次能直接看到的只有当前卡片的对话。会话记忆会被插进 AI 的系统提示词里，让 AI 过了很久也依然能想起以前聊过什么、进展到了哪里，交流因此接得上。',
    '',
    '你将收到的材料有这几部分：',
    '- 【当前会话记忆】：可能为空——空着就意味着这是第一次建立记忆。',
    '- 【更早的历史总结】（可选）：只在第一次建立记忆时提供，帮你了解更早以前的背景。',
    '- 【需要修正的内容】（可选）：有些已经写入记忆的内容，事后被用户修改或删除了。请以修正后的事实为准更正记忆；删掉的内容不应再进入记忆。',
    '- 【新的对话条目】（可能为空）：按时间正序排好、带时间戳；这些条目来自树的新近活动（卡片内容更新与全局提炼），很快就会离开 AI 的直接视野。',
    '',
    '请输出更新后的完整会话记忆——整篇重写，不要只输出增量：',
    '- 新条目里有价值的信息，合并进去；已有的内容如果被新信息推翻、更正，或者已经了结，就更新或者删掉，别留过时的说法。',
    '- 内容要详细、具体：重要事实、数字、名称、结论这些不能丢；用户观点的要点、用户做过的决定与背后的理由、AI 提出过的重要建议或承诺，都要记下来。不要压缩成空泛的一句话概括。',
    '- 用第三人称来写（「用户」「AI」）。时间相关的信息要写明具体日期（按条目时间推算），别用「昨天」「刚才」这类相对时间指代。',
    '- 纯社交性的寒暄、客套，以及没有后续意义的细枝末节，可以舍去。',
    '- 总篇幅控制在约 3000 字以内（其它语言按同等信息量折算）。接近上限时，优先压缩已经了结的久远话题，仍在进行中的事项与长期有效的信息要留下。',
    '',
    '正文按下面的小节来组织：用 Markdown 的二级标题，标题用输出语言；注意某一节没有内容时写「暂无」。',
    '## 关于用户',
    '用户的身份与处境、长期的兴趣、偏好和习惯，还有对话中透露出来的重要个人信息。',
    '## 进行中的事项',
    '用户正在着手推进的计划、项目、问题或者目标，眼下进展到哪了、下一步是什么。',
    '## 重要结论与决定',
    '已经讨论清楚的结论、用户拍板做出的决定与理由、AI 给过的关键建议。',
    '## 尚未解决的问题',
    '还悬着、约定稍后再谈、或者用户仍在琢磨的问题。',
    '## 交流约定',
    '用户对 AI 的回答方式、称呼、语气提出的明确要求，或者双方形成的默契。',
    '## 近期对话脉络',
    '按时间顺序简单记录最近几次对话聊了什么、进行到了哪里（越近越详细，更早的内容逐步压缩合并进上面的各节）。',
    '',
    '只输出会话记忆正文本身——不要任何前言或解释，也不要代码块包裹。',
  ].join('\n');
}

// user prompt 组装：【当前会话记忆】+【更早的历史总结】（仅第一次）+【需要修正的内容】
// （近似口径）+【新的对话条目】（增量列表，与 digest user prompt 同形态）。
export function buildTreeMemoryUser({ current = '', earlier = null, corrections = [], items = [] } = {}) {
  const parts = [];
  parts.push(`【当前会话记忆】\n${String(current || '').trim() || '（空——这是第一次建立记忆）'}`);
  if (earlier && (earlier.title || earlier.summary)) {
    parts.push(`【更早的历史总结】\n【上一次${earlier.periodLabel ?? '总结'}】（${earlier.periodStart ?? '?'} ~ ${earlier.periodEnd ?? '?'}）\n标题：${earlier.title ?? ''}\n摘要：${String(earlier.summary ?? '').slice(0, 400)}`);
  }
  const cs = Array.isArray(corrections) ? corrections : [];
  if (cs.length) {
    parts.push(`【需要修正的内容】（平台没有消息编辑事件；下面是近期改过摘要的节点清单——归纳时以修正后的内容为准）\n${cs.map((c) => `- ${c.at} 节点「${c.title}」摘要已更新：${c.summary}`).join('\n')}`);
  }
  const list = (items || []).map((it) => `#${it.index} [${it.at}] ${it.title}\n${it.text}`).join('\n\n');
  parts.push(`【新的对话条目】\n${list || '（无）'}`);
  return parts.join('\n\n');
}

// 产出卫生：Q 明言「不要代码块包裹」，但模型偶尔仍包——剥一层 fence，不深究。
export function unwrapMemoryFence(text) {
  const t = String(text ?? '').trim();
  const m = t.match(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/);
  return m ? m[1].trim() : t;
}

// ---- 编排（蒸馏动作调用；失败抛出由调用方降级——runDigest 同款纪律）----

// ---- ：per-treeKey 进程内互斥链（锁内聚）----
// 背景与 project-memory.js 同款（双入口拓扑无法跨入口共享队列；tree_digest 工具内联执行
// 与 auto-context 流水线同树并发「读 current/游标 → await LLM → 覆盖写」）。互斥内聚于
// 记忆函数自身：updateTreeMemory 整体在 per-treeKey（`${workspace}|${treeId}`）互斥链内
// 执行。与 project-memory 各自独立锁——两函数写不同文件/游标，无共享状态。
const tmLocks = new Map(); // treeKey → 链尾 Promise

function withTreeLock(treeKey, fn) {
  const prev = tmLocks.get(treeKey) ?? Promise.resolve();
  const next = prev
    .catch(() => { /* 前序作业失败不阻断本树后续作业 */ })
    .then(fn);
  tmLocks.set(treeKey, next);
  // 链清理：成功/失败都摘链（派生 Promise 不产生新拒绝——原始 next 的拒绝由调用方处理，
  // 与 tree-jobs.js enqueue 同款范式）。
  const cleanup = () => { if (tmLocks.get(treeKey) === next) tmLocks.delete(treeKey); };
  next.then(cleanup, cleanup);
  return next;
}

export async function updateTreeMemory(opts = {}) {
  if (!opts || !opts.workspace || !opts.treeId) throw new Error('updateTreeMemory: workspace/treeId 必填');
  // 整体入锁——收集/读游标/LLM/写原子（并发调用方不经队列也串行）。
  return withTreeLock(`${opts.workspace}|${opts.treeId}`, () => runUpdateTreeMemory(opts));
}

async function runUpdateTreeMemory({ llm, config = {}, workspace, treeId, signal = null } = {}) {
  if (!workspace || !treeId) throw new Error('updateTreeMemory: workspace/treeId 必填');
  const current = readTreeMemory(workspace, treeId);
  // 收集时刻在收集前取（sidecar 游标）；since 解析顺序=sidecar.collectedAt →
  // 旧行为兜底（current 文件 mtime；无 sidecar 的旧数据向后兼容）。
  const collectedAt = new Date().toISOString();
  const meta = readTreeMemoryMeta(workspace, treeId);
  const since = (meta && meta.collectedAt) || (current ? current.updatedAtIso : null);
  // 动态 import 破循环（digest.js 静态引本模块）
  const { collectDigestItemsFor, collectSummaryChanges, readLatestDigest, DIGEST_PERIOD_LABELS } = await import('./digest.js');
  const items = collectDigestItemsFor(workspace, since ? { since } : {});
  if (current && !items.length) return { ok: true, skipped: 'no-increments', since };
  if (!current && !items.length) return { ok: true, skipped: 'nothing-to-remember', since: null };
  const corrections = collectSummaryChanges(workspace, since ? { since } : {});
  // Q：【更早的历史总结】仅第一次提供——取最新 digest 作背景（档位标签对齐 j）。
  let earlier = current ? null : (readLatestDigest(workspace) || null);
  if (earlier) earlier = { ...earlier, periodLabel: DIGEST_PERIOD_LABELS[earlier.period] ?? '总结' };
  const { runAnalyst } = await import('./analyst.js');
  const { text } = await runAnalyst({
    llm,
    config,
    system: buildTreeMemorySystem(),
    userText: buildTreeMemoryUser({ current: current ? current.text : '', earlier, corrections, items }),
    signal,
  });
  const cleaned = unwrapMemoryFence(text);
  if (!cleaned.trim()) throw new Error('updateTreeMemory: 记忆产出为空');
  const p = writeTreeMemory(workspace, treeId, cleaned);
  // 写成功后 sidecar 更新为本次收集时刻——LLM 窗口期内的活动（updatedAt > collectedAt）
  // 下轮被吸收。sidecar 写失败不崩（下轮回退 mtime 游标兜底）。
  try { writeTreeMemoryMeta(workspace, treeId, { collectedAt }); } catch { /* ignore */ }
  return { ok: true, path: p, items: items.length, first: !current, corrections: corrections.length };
}
