// dsh-tree-session · 分支点/源回合消息删除重写（读时惰性重写）

// 重写规则（关系消息 id 已不在源会话 log 时）：
// parallelSourceMessageId 命中删除集 → 清空字段；
// branchingSourceMessageId 命中删除集 → 在源卡原始消息数组里从被删消息位置向前回溯，
// 取最近存活前驱 id；全无存活前驱 → "START"（哨兵=首条前分叉不继承）。
// sourceInfo.parentMessageId 命中删除集 → 整个 sourceInfo 删除（选区引用失效退化为无选区）。

// DSH 适配（读时惰性重写）：session log append-only，无「消息删除」事件——
// agent/inbox/spliced 只记 removedCount、不带被删消息 id/位置，删除触发源在 DSH 不存在。
// 消息 id 会脱离 log 的现实路径：跨机迁移残留（tree.json 带机器 A 的消息 id，机器 B 会话
// 重新导入后 id 不同）、源会话被删除重建、手工树。故在读取树数据时发现关系消息 id
// 已不在源会话 log 的消息 id 集，按同一规则重写（lazy repair）。

// 回溯锚点（DSH 特有取舍）：cut 消息位置不可恢复——消息 id 是 UUID 无顺序信息，log 里
// 也无删除位置记录，原始数组 findIndex 方案在 DSH 不可行。改用分支节点
// createdAt 作 cut 时间硬上界：cut 必先于分支创建选定（create-node 时传入），故 cut
// 时间 ≤ 节点 createdAt 恒成立。按 readSessionMessages 返回序（log 消息顺序，非树 order）
// 回溯，取最后一条 time ≤ createdAt 的消息；全无候选（含空 log / 全部晚于创建时间）→ "START"。
// createdAt 不可解析（NaN）→ 上界失效，退化为取 log 顺序最后一条；消息缺 time → 视同候选
// （无法证明其晚于 cut 点，宽进——宁可多含真前驱，不可漏掉）。

// 纪律：
// - 源卡未物化（无 sessionId）/ 无 log（readMsgs 返回 null 或抛错）→ 跳过不臆测。
// - "START" 哨兵永不重写；无 branchingSourceMessageId / 空串不动。
// - 写回走 store.updateNode（关系字段在 PATCHABLE_FIELDS，updatedAt/索引维护归 store）。
// - 幂等：重写后新值在 log id 集内（或 START 哨兵）→ 二次运行命中「cut 存活」分支，零变更零写盘。
// - 与 治愈的关系：store.loadTree 已先跑孤儿治愈+关系型迁移（治愈会清悬空关系字段），
//   本模块只见治愈后的树；治的是「源节点在、消息 id 亡」的另一维悬空，二者正交。
// - 调用点：api.js get-tree / tree-state 入口各跑一次（低频）；调用侧 try/catch，失败不阻塞数据面。

import { readSessionMessages } from './message-io.js';

const START = 'START';

function messageIds(log) {
  const ids = new Set();
  for (const m of log || []) {
    if (m && typeof m.id === 'string' && m.id) ids.add(m.id);
  }
  return ids;
}

// 回溯：log 返回序中最后一条满足 time ≤ cap 的消息 id。
// cap 非有限数（createdAt 不可解析）→ 无上界，取最后一条有 id 的消息（退化=近似最近存活）。
// 消息缺 time（null/非数）→ 无法证明晚于 cut 点，视同候选（宽进）。
function backtrackCut(log, cap) {
  let next = null;
  for (const m of log) {
    if (!m || typeof m.id !== 'string' || !m.id) continue;
    if (Number.isFinite(cap)) {
      const t = Number.isFinite(m.time) ? m.time : null;
      if (t !== null && t > cap) continue; // 明确晚于分支创建时间 → 必在 cut 点之后
    }
    next = m.id;
  }
  return next;
}

// 对一棵树跑一次惰性重写。返回 { changed: number, rewrites: [{nodeId, field, from, to}] }。
// readMsgs 注入面（默认 message-io.readSessionMessages）：测试用 fake log。
// 整体 try/catch：读时重写失败不抛出（调用侧另有兜底 warn），已应用的重写不回滚
// （幂等设计下下次运行补齐剩余节点）。
export function rewriteStaleRefs(store, workspace, treeId, readMsgs = readSessionMessages) {
  const rewrites = [];
  try {
    const tree = store.loadTree(workspace, treeId);
    if (!tree || !tree.nodes) return { changed: 0, rewrites };
    const logCache = new Map(); // sessionId → 消息数组 | null（同树多关系节点共享源卡，避免重复解压）
    const logOf = (sessionId) => {
      if (typeof sessionId !== 'string' || !sessionId) return null;
      if (!logCache.has(sessionId)) {
        let log = null;
        try { log = readMsgs(sessionId) ?? null; } catch { log = null; }
        logCache.set(sessionId, Array.isArray(log) ? log : null);
      }
      return logCache.get(sessionId);
    };
    const srcViewCache = new Map(); // 源节点 id → { log, ids } | null（log+id 集一次算好，分支/发散共用）
    const sourceView = (srcId) => {
      if (!srcViewCache.has(srcId)) {
        const src = tree.nodes[srcId];
        const log = src ? logOf(src.sessionId) : null;
        srcViewCache.set(srcId, log ? { log, ids: messageIds(log) } : null);
      }
      return srcViewCache.get(srcId);
    };
    for (const node of Object.values(tree.nodes)) {
      if (!node) continue;
      // ---- branching：cut 不在 log id 集 → 回溯最近存活前驱 / START ----
      const cut = node.branchingSourceMessageId;
      if (node.branchingSourceId && typeof cut === 'string' && cut && cut !== START) {
        const view = sourceView(node.branchingSourceId);
        // 源卡未物化 / 无 log → 跳过不臆测（view=null）
        if (view && !view.ids.has(cut)) {
          const cap = Date.parse(node.createdAt); // NaN → 无上界退化
          const to = backtrackCut(view.log, cap) ?? START;
          store.updateNode(workspace, treeId, node.id, { branchingSourceMessageId: to });
          rewrites.push({ nodeId: node.id, field: 'branchingSourceMessageId', from: cut, to });
        }
      }
      // ---- parallel：pcut 不在 log id 集 → 清空 null（发散卡不继承历史，无回溯）----
      const pcut = node.parallelSourceMessageId;
      if (node.parallelSourceId && typeof pcut === 'string' && pcut) {
        const view = sourceView(node.parallelSourceId);
        if (view && !view.ids.has(pcut)) {
          store.updateNode(workspace, treeId, node.id, { parallelSourceMessageId: null });
          rewrites.push({ nodeId: node.id, field: 'parallelSourceMessageId', from: pcut, to: null });
        }
      }
      // ---- sourceInfo：parentMessageId 不在 log id 集 → 整个 sourceInfo 删除 ----
      // 命中删除集 → sourceInfo 整体删除（选区引用失效退化为无选区）。
      // 前提：源卡已物化且 log 可读、parentMessageId 不在 id 集 → 删除；
      // 源卡未物化/无 log/parentCardId 悬空/无 parentMessageId → 跳过不臆测（纪律）。
      const si = node.sourceInfo;
      if (si && typeof si === 'object' && typeof si.parentMessageId === 'string' && si.parentMessageId) {
        const siSrcId = typeof si.parentCardId === 'string' ? si.parentCardId : null;
        const siView = siSrcId ? sourceView(siSrcId) : null;
        if (siView && !siView.ids.has(si.parentMessageId)) {
          store.updateNode(workspace, treeId, node.id, { sourceInfo: null });
          rewrites.push({ nodeId: node.id, field: 'sourceInfo', from: si.parentMessageId, to: null });
        }
      }
    }
  } catch { /* 读时重写失败不阻塞数据面 */ }
  return { changed: rewrites.length, rewrites };
}
