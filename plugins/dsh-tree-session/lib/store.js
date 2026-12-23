// dsh-tree-session · 树状会话存储层（纯 Node，可单测，不依赖 DSH 运行时）

// 布局（一棵树一个文件夹 + 工作区全局文件夹，类比 meow-memory）：
//   <workspace>/.dsh-trees/
//     <treeId>/                 # 一棵树 = 一个会话（treeId = sessionId）
//       tree.json               # 节点图：{treeId,sessionId,title,root,activeNodeId,nodes,order,links}
//       nodes/<nodeId>.md       # 节点正文（想法/推演/咨询记录）
//       artifacts/<name>        # 该树产物（任意文件）
//     _global/                  # 工作区全局产物（总结/提炼）
//       index.json              # {entries:[{name,scope,treeId?,nodeId?,createdAt,path}]}
//       <name>.md               # 全局总结正文

// 一棵树在 DSH 上表现为一个会话入口；treeId 直接取会话 id，树与会话一一对应。

import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync, renameSync } from 'node:fs';
import { join, dirname, basename, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { diagLog } from './diag.js';

export const TREES_DIR = '.dsh-trees';
export const GLOBAL_DIR = '_global';
export const NODE_KINDS = ['root', 'branch', 'note', 'consult', 'artifact'];

// kind 派生：关系字段优先级 summary>branching>parallel>child>root
// （通用形态 kind 派生同序）。背景：node.kind 是 DSH 原生分类（NODE_KINDS），
// 关系节点（发散/分支/总结）创建时一律标 'branch'（api create-node 不传 kind、
// tools tree_branch 的 'branching' 被 NODE_KINDS 校验丢弃）——agent 面向的显示
// 必须按关系字段派生，不得直读 kind 字段；存储字段本身不动（只修显示层）。
export function deriveKind(n) {
  if (!n) return 'root';
  if (n.summarySourceId) return 'summary';
  if (n.branchingSourceId) return 'branching';
  if (n.parallelSourceId) return 'parallel';
  if (n.parentId) return 'child';
  return 'root';
}

// ---- 卡片关系字段 ----
// position{x,y} 画布坐标（null=自动布局）；brightness 亮度（0.2-1）；
// isFavorite/isUnread 收藏与未读标记；sessionId 卡片会话（session-as-node）。
// 旧 tree.json 没有这些字段 → normalizeNode 读时补默认值（非破坏迁移，下次写入落盘）。

function normalizeNode(n) {
  if (!n || typeof n !== 'object') return n;
  const out = { ...n };
  out.position = n.position && Number.isFinite(n.position.x) && Number.isFinite(n.position.y)
    ? { x: n.position.x, y: n.position.y }
    : null;
  out.brightness = Number.isFinite(n.brightness) ? Math.min(1, Math.max(0.2, n.brightness)) : 1;
  out.isFavorite = !!n.isFavorite;
  out.isUnread = !!n.isUnread;
  out.ephemeral = !!n.ephemeral; // 临时子卡（关窗即删/升格转正；面板画布不渲染该节点）
  out.sessionId = typeof n.sessionId === 'string' && n.sessionId.length > 0 ? n.sessionId : null;
  out.summary = typeof n.summary === 'string' ? n.summary : '';
  if (!out.updatedAt) out.updatedAt = n.createdAt ?? now();
  return out;
}

// ---- 手动 links（无向关系）----
// tree.json 顶层 links: { nodeId: [nodeId…] }。
// 落盘单向（每条边只存一次）、读时对称（normalizeTree 对称化）—— 。
// links 不是关系边：不参与层级/派生/删除级联闭包（deleteNode 只清引用不连带， 坑）。

// 读时对称化 + 缺省迁移：旧 tree.json 无 links → {}；悬空引用（目标节点不存在）/自引用/
// 非法条目丢弃；对称补全（a→b 同时补 b→a）。validIds=当前树节点 id 集。
function symmetrizeLinks(links, validIds) {
  const out = {};
  const src = links && typeof links === 'object' && !Array.isArray(links) ? links : {};
  for (const [id, targets] of Object.entries(src)) {
    if (!validIds.has(id)) continue; // 悬空键丢弃
    for (const t of Array.isArray(targets) ? targets : []) {
      if (typeof t !== 'string' || !t || t === id || !validIds.has(t)) continue; // 自引用/悬空/非法丢弃
      if (!out[id]) out[id] = [];
      if (!out[id].includes(t)) out[id].push(t);
      if (!out[t]) out[t] = [];
      if (!out[t].includes(id)) out[t].push(id);
    }
  }
  return out;
}

// 落盘折叠：对称 map → 单向（每条边只保留在字典序较小 id 的键下），省写入体积；
// 读时对称化补偿（loadTree/normalizeTree）。saveTree 与 loadTree 写回路径共用。
function collapseLinks(links) {
  const out = {};
  for (const [id, targets] of Object.entries(links && typeof links === 'object' && !Array.isArray(links) ? links : {})) {
    for (const t of Array.isArray(targets) ? targets : []) {
      if (typeof t !== 'string' || !t || t === id) continue;
      const key = id < t ? id : t;
      const val = id < t ? t : id;
      if (!out[key]) out[key] = [];
      if (!out[key].includes(val)) out[key].push(val);
    }
  }
  return out;
}

function normalizeTree(t) {
  if (!t || typeof t !== 'object' || !t.nodes || typeof t.nodes !== 'object') return t;
  const nodes = {};
  for (const [id, n] of Object.entries(t.nodes)) nodes[id] = normalizeNode(n);
  t.nodes = nodes;
  if (Array.isArray(t.order)) t.order = t.order.filter((id) => nodes[id]);
  t.links = symmetrizeLinks(t.links, new Set(Object.keys(nodes))); // 缺省 {} 迁移 + 读时对称 + 悬空过滤
  if (!Number.isFinite(t.digestCount)) t.digestCount = 0; // 缺省 0 迁移（内存；下次 saveTree 落盘）
  return t;
}

// ---- 环安全----
// 关系图四字段（parentId/parallelSourceId/branchingSourceId/summarySourceId）构成有向图。
// 旧 deleteNode 的后代闭包 DFS 无 seen → A↔B 环下无限循环 OOM（探针实证 exit 134）。
// 收口：① collectClosure 唯一闭包实现（带 seen）；② 写入侧 wouldCreateCycle 拒绝成环重挂；
// ③ 读侧 healCycles 断环自愈（存量损坏数据）。
export const CLOSURE_FIELDS = ['parentId', 'parallelSourceId', 'branchingSourceId', 'summarySourceId'];

// 唯一后代闭包实现：从 startId 沿四关系字段收集全部后代（含 startId 自身），seen 防环。
// deleteNode / collectDeleteScope / 任何需要删除闭包的消费方共用（收口第一刀）。
export function collectClosure(tree, startId) {
  if (!tree || !tree.nodes || !tree.nodes[startId]) return [];
  const childrenOf = new Map();
  for (const n of Object.values(tree.nodes)) {
    if (!n || typeof n !== 'object') continue;
    const parents = new Set();
    for (const f of CLOSURE_FIELDS) {
      const p = n[f];
      if (typeof p === 'string' && p && p !== n.id && tree.nodes[p]) parents.add(p);
    }
    for (const p of parents) {
      if (!childrenOf.has(p)) childrenOf.set(p, []);
      childrenOf.get(p).push(n.id);
    }
  }
  const removed = [];
  const seen = new Set();
  const stack = [startId];
  while (stack.length) {
    const cur = stack.pop();
    if (!tree.nodes[cur] || seen.has(cur)) continue;
    seen.add(cur);
    removed.push(cur);
    for (const child of childrenOf.get(cur) ?? []) stack.push(child);
  }
  return removed;
}

// 成环判定：把 nodeId 重挂到 newParentId 是否会成环（自引用，或 newParentId 落在
// nodeId 的后代闭包内——沿四关系字段上溯 newParentId 的祖先链）。updateNode/addNode 写入前调用。
export function wouldCreateCycle(tree, nodeId, newParentId) {
  if (!tree || !tree.nodes || !nodeId) return false;
  if (!newParentId || typeof newParentId !== 'string') return false;
  if (newParentId === nodeId) return true;
  const seen = new Set();
  const stack = [newParentId];
  while (stack.length) {
    const cur = stack.pop();
    if (cur === nodeId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    const n = tree.nodes[cur];
    if (!n || typeof n !== 'object') continue;
    for (const f of CLOSURE_FIELDS) {
      const p = n[f];
      if (typeof p === 'string' && p && p !== cur) stack.push(p);
    }
  }
  return false;
}

// 环检测自愈（normalizeTopology 调用，存量损坏数据修复）：迭代 DFS 找四关系图的回指边，
// 断开成环的那条边（把回指节点的该字段置 null）并记 healedReason。幂等：断边后图无环。
function healCycles(tree) {
  if (!tree || !tree.nodes) return false;
  const nodes = tree.nodes;
  let changed = false;
  // 先清自引用（A.parent=A 这类：childrenOf 建不出来，DFS 摸不到，单独断）
  // 治愈不更 node.updatedAt（防 updatedAt churn——排序/幂等语义稳定；
  // 持久化走 repairTree/写路径，树级 updatedAt 归 saveTree）。
  for (const n of Object.values(nodes)) {
    if (!n || typeof n !== 'object') continue;
    for (const f of CLOSURE_FIELDS) {
      if (n[f] === n.id) {
        n[f] = null;
        n.healedReason = `self-ref:${f}（自引用断开）`;
        changed = true;
      }
    }
  }
  const childrenOf = new Map();
  for (const n of Object.values(nodes)) {
    if (!n || typeof n !== 'object') continue;
    for (const f of CLOSURE_FIELDS) {
      const p = n[f];
      if (typeof p === 'string' && p && p !== n.id && nodes[p]) {
        if (!childrenOf.has(p)) childrenOf.set(p, []);
        childrenOf.get(p).push({ childId: n.id, field: f });
      }
    }
  }
  // 迭代 DFS（显式栈，深树不爆调用栈）：state 1=在栈上（回指边命中它）、2=已完成
  const state = new Map();
  for (const startId of Object.keys(nodes)) {
    if (state.has(startId)) continue;
    const stack = [{ id: startId, idx: 0 }];
    state.set(startId, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const edges = childrenOf.get(top.id) ?? [];
      if (top.idx >= edges.length) {
        state.set(top.id, 2);
        stack.pop();
        continue;
      }
      const { childId, field } = edges[top.idx];
      top.idx += 1;
      const st = state.get(childId) ?? 0;
      if (st === 1) {
        // 回指边：childId[field] 指向栈上祖先 → 断 childId 的这条边（环闭合处）
        const cn = nodes[childId];
        if (cn && cn[field] === top.id) {
          cn[field] = null;
          cn.healedReason = `cycle-cut:${field}→${top.id}（环回指边断开）`;
          changed = true; // 治愈不更 node.updatedAt
        }
      } else if (st === 0) {
        state.set(childId, 1);
        stack.push({ id: childId, idx: 0 });
      }
    }
  }
  return changed;
}

// ---- 孤儿治愈（关系链上溯）----
//  / （归一化/孤儿治愈）：
// 悬空关系源（parallel/branching/summarySourceId 指向树内不存在节点——跨机迁移/部分删除残留）
// 沿源链上溯找最近存在祖先挂之（子卡拓扑：parentId=祖先、depth=祖先+1）；
// 全无祖先 → 独立根（parentId=null、depth=0；client buildRows 已支持多根，无需改 client）。
// 链序对齐：parentId → parallelSourceId → branchingSourceId → summarySourceId，
// 取第一个存在节点（悬空死路跳过、自引用跳过）。
// 两种结果都清关系源字段（含配对 message id）+ 记 healed 标记防重复治愈；
// 治愈后节点无关系字段 → 下方迁移 pass 自然跳过 → 幂等。只治本树内引用（源字段语义本就树内）。
const ORPHAN_SOURCE_FIELDS = ['parallelSourceId', 'branchingSourceId', 'summarySourceId'];
const ORPHAN_CHAIN_FIELDS = ['parentId', 'parallelSourceId', 'branchingSourceId', 'summarySourceId']; // 链序
const ORPHAN_CLEAR_FIELDS = ['parallelSourceId', 'parallelSourceMessageId', 'branchingSourceId', 'branchingSourceMessageId', 'branchingTurnIndex', 'branchingVersionIndex', 'summarySourceId'];

function healOrphanNodes(tree) {
  const ids = new Set(Object.keys(tree.nodes));
  let changed = false;
  for (const n of Object.values(tree.nodes)) {
    // 每次读按现状判悬空（不靠 healed 标记跳过）。
    // 治愈本身幂等（治愈后关系字段已清 → 不再悬空 → dangling=false 自然跳过），
    // 故按现状判不影响幂等，还覆盖「治愈后再悬空」。healed 仍作诊断标记保留。
    const dangling = ORPHAN_SOURCE_FIELDS.some((k) => {
      const v = n[k];
      return typeof v === 'string' && v.length > 0 && !ids.has(v);
    });
    if (!dangling) continue;
    // 沿源链上溯：取链序上第一个存在节点为最近存在祖先
    let ancestor = null;
    for (const k of ORPHAN_CHAIN_FIELDS) {
      const cand = n[k];
      if (typeof cand !== 'string' || !cand.length || cand === n.id || !ids.has(cand)) continue;
      ancestor = tree.nodes[cand];
      break;
    }
    if (ancestor) {
      // 挂最近存在祖先（子卡拓扑：depth=祖先+1）
      n.parentId = ancestor.id;
      n.depth = (Number.isFinite(ancestor.depth) ? ancestor.depth : 0) + 1;
    } else {
      // 全无祖先 → 独立根
      n.parentId = null;
      n.depth = 0;
    }
    for (const k of ORPHAN_CLEAR_FIELDS) delete n[k]; // 清关系源字段（悬空引用+配对 message id）
    n.healed = true;
    changed = true; // 治愈不更 node.updatedAt（防 churn）
  }
  return changed;
}

// 拓扑归一化（幂等）：先 孤儿治愈（链上溯需见原始 parentId；治愈后节点关系字段已清，
// 下方迁移 pass 自然跳过），再关系型节点迁移——关系型节点（发散/分支/总结）应为
// parentId=null + depth=源.depth；旧树曾把源写进 parentId（子卡拓扑）。
// 读时修正只改内存视图（loadTree 读纯化不落盘）；持久化走显式
// repairTree（boot 一次）或写路径（mutateTree 的 saveTree 写出治愈态）。
function normalizeTopology(tree) {
  if (!tree || !tree.nodes) return false;
  let changed = healOrphanNodes(tree);
  // 环检测自愈（healOrphanNodes 之后——治愈重挂可能暴露/遗留环；断环后图必无环）。
  if (healCycles(tree)) changed = true;
  for (const n of Object.values(tree.nodes)) {
    const src = n.summarySourceId || n.branchingSourceId || n.parallelSourceId;
    if (!src) continue;
    if (n.parentId) { n.parentId = null; changed = true; }
    const source = tree.nodes[src];
    if (source && Number.isFinite(source.depth) && n.depth !== source.depth) { n.depth = source.depth; changed = true; }
  }
  return changed;
}

function now() {
  return new Date().toISOString();
}

// 短随机 id（8 hex），足够单树内唯一；冲突概率极低，且 addNode 会去重。
export function newId() {
  return randomBytes(4).toString('hex');
}

export function treesRoot(workspace) {
  return join(workspace, TREES_DIR);
}

// id 入口校验白名单。
// 防 treeId='../../x' 让 delete-tree/removeTree 递归删除 .dsh-trees 之外的目录
//（本地 RPC 已认证，但仍应立即收口）。treeId=会话 id（session-<uuid>）或自定义短 id。
export const TREE_ID_RE = /^[A-Za-z0-9._-]{1,80}$/;
export const NODE_ID_RE = /^[a-f0-9]{8}$/;
export const SESSION_ID_RE = /^[A-Za-z0-9_-]{4,80}$/;
export function isValidTreeId(treeId) {
  if (typeof treeId !== 'string' || !TREE_ID_RE.test(treeId)) return false;
  if (treeId.startsWith('.')) return false; // . / .. / 隐藏目录（防穿越与隐藏文件歧义）
  return true;
}
export function isValidNodeId(nodeId) {
  return typeof nodeId === 'string' && NODE_ID_RE.test(nodeId);
}
export function isValidSessionId(sessionId) {
  return typeof sessionId === 'string' && SESSION_ID_RE.test(sessionId);
}

export function treeDir(workspace, treeId) {
  const root = treesRoot(workspace);
  const dir = join(root, treeId);
  // 解析后断言路径仍在 treesRoot 内（防 ../ 穿越 delete-tree/removeTree rmSync 越界）。
  const resolvedRoot = resolve(root);
  const resolvedDir = resolve(dir);
  const within = resolvedDir === resolvedRoot
    || resolvedDir.startsWith(resolvedRoot + sep)
    || resolvedDir.startsWith(resolvedRoot + '/');
  if (!within) throw new Error(`treeDir: treeId 路径穿越被拒（${treeId}）`);
  return dir;
}

export function globalDir(workspace) {
  return join(treesRoot(workspace), GLOBAL_DIR);
}

function ensureDir(p) {
  mkdirSync(p, { recursive: true });
}

function readJson(p, fallback) {
  try {
    if (!existsSync(p)) return fallback;
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return fallback;
  }
}

// 原子写——同目录 tmp + renameSync（POSIX/Windows 上均为原子替换，renameSync 覆盖目标）。
// writeFileSync 直写非原子（写一半崩溃可致 treeExists/loadTree 不一致）。
// renameSync 失败时清理 tmp 文件；清理失败不掩盖原错误。
function writeJson(p, obj) {
  ensureDir(dirname(p));
  const tmp = `${p}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  try {
    renameSync(tmp, p);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* 清理失败不掩盖原错误 */ }
    throw e;
  }
}

// tree.json 读取——区分「不存在」与「损坏」。
// 损坏（JSON 解析失败/非对象/无 nodes）→ 坏文件改名 tree.json.corrupt-<ts> 隔离 + diagLog，
// 返回 {exists:false, corrupt:true}；绝不覆盖坏文件、绝不静默当「不存在」吞掉
// （旧 readJson catch→fallback 链路是 崩溃根因：treeExists=true 而 loadTree=null）。
// 隔离后旧数据仍可从 .corrupt-<ts> 备份恢复；getOrCreateTree 随后重建新树。
export function readTreeFile(workspace, treeId) {
  const p = join(treeDir(workspace, treeId), 'tree.json');
  if (!existsSync(p)) return { exists: false, corrupt: false, tree: null };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    parsed = undefined;
  }
  const valid = !!parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    && !!parsed.nodes && typeof parsed.nodes === 'object';
  if (valid) return { exists: true, corrupt: false, tree: parsed };
  const corruptPath = `${p}.corrupt-${Date.now()}`;
  let renamed = false;
  try { renameSync(p, corruptPath); renamed = true; } catch { /* 改名失败：原文件保留，仍按损坏处理 */ }
  try {
    diagLog('store', `tree.json 损坏${renamed ? `，已改名隔离为 ${basename(corruptPath)}` : '（改名失败，原文件保留）'}：treeId=${treeId}`);
  } catch { /* 诊断失败不影响主链路 */ }
  return { exists: false, corrupt: true, tree: null };
}

// ---- 树生命周期 ----

export function treeExists(workspace, treeId) {
  return existsSync(join(treeDir(workspace, treeId), 'tree.json'));
}

// 初始化一棵树：建目录 + 根节点 + tree.json。已存在则原样返回（幂等）。
export function initTree(workspace, treeId, meta = {}) {
  const dir = treeDir(workspace, treeId);
  if (treeExists(workspace, treeId)) {
    return loadTree(workspace, treeId);
  }
  ensureDir(join(dir, 'nodes'));
  ensureDir(join(dir, 'artifacts'));
  const rootId = meta.rootId && /^[a-f0-9]{8}$/.test(meta.rootId) ? meta.rootId : newId();
  const ts = now();
  const tree = {
    treeId,
    sessionId: meta.sessionId ?? treeId,
    title: meta.title ?? '未命名树',
    createdAt: ts,
    updatedAt: ts,
    rev: 1, // 单调递增修订号（每次 saveTree +1；客户端按 rev 判失效）
    root: rootId,
    activeNodeId: rootId,
    nodes: {
      [rootId]: {
        id: rootId,
        parentId: null,
        title: meta.rootTitle ?? '根节点',
        depth: 0,
        kind: 'root',
        createdAt: ts,
        summary: '',
        position: null,
        brightness: 1,
        isFavorite: false,
        isUnread: false, // 根=树入口会话非「新卡」；若根未读，其后每个总结 scope 恒计根为 new（注记）
        sessionId: meta.sessionId ?? treeId,
        updatedAt: ts,
      },
    },
    order: [rootId],
    links: {}, // 手动 links（无向关系）；缺省空 map
    digestCount: 0, // 理解检验计数（accepted 才 ++；树级）
  };
  writeJson(join(dir, 'tree.json'), tree);
  writeFileSync(join(dir, 'nodes', `${rootId}.md`), meta.rootContent ?? '', 'utf8');
  return tree;
}

export function loadTree(workspace, treeId) {
  // readTreeFile 区分「不存在/损坏」——损坏文件已隔离改名（.corrupt-<ts>），返回 null；
  // 绝不覆盖坏文件、绝不当「不存在」静默吞。
  // 读纯化——normalizeTopology 只修正内存视图，不再写回盘（读路径无写副作用，避免并发覆盖风险）。
  // 治愈持久化走显式 repairTree（index.js apply boot 每树持久一次；
  // 此后脏树读时内存治愈、随写路径落盘——mutateTree 的 saveTree 写出治愈态）。
  // readTreeFile「损坏文件隔离」语义不变（坏 tree.json 改名隔离 + diagLog，绝不覆盖/不吞）。
  const rf = readTreeFile(workspace, treeId);
  if (!rf.exists) return null;
  const tree = normalizeTree(rf.tree);
  normalizeTopology(tree); // 内存视图归一（幂等；不落盘——读纯化）
  return tree;
}

// 显式治愈持久化——loadTree 读纯化不再写回脏树；内存治愈
//（孤儿治愈/断环/关系迁移）的落盘走本函数：boot（index.js apply）每树持久一次；
// 此后按需调用。返回是否有变更落盘（true=治愈并保存）。
// 治愈不更 node.updatedAt（防 updatedAt churn——排序/幂等语义稳定）；树级
// updatedAt/rev 由 saveTree 更新（写入口语义）。损坏/不存在树 → false
//（readTreeFile 隔离语义不变：坏文件已改名隔离，无 tree.json 可治）。
export function repairTree(workspace, treeId) {
  const rf = readTreeFile(workspace, treeId);
  if (!rf.exists) return false;
  const tree = normalizeTree(rf.tree);
  if (!normalizeTopology(tree)) return false;
  saveTree(workspace, treeId, tree); // 统一写入口（rev++/links 单向折叠）
  return true;
}

function saveTree(workspace, treeId, tree) {
  tree.updatedAt = now();
  tree.rev = (Number.isFinite(tree.rev) ? tree.rev : 0) + 1; // 修订号单调递增
  // links 落盘单向（对称 map 折叠，每条边只存一次）；读时对称化由 normalizeTree 补偿。
  writeJson(join(treeDir(workspace, treeId), 'tree.json'), { ...tree, links: collapseLinks(tree.links) });
}

// 取或建：会话首次用树工具时自动初始化。
export function getOrCreateTree(workspace, treeId, meta = {}) {
  if (treeExists(workspace, treeId)) {
    const t = loadTree(workspace, treeId);
    if (t) return t;
    // tree.json 损坏已被 readTreeFile 隔离改名（treeExists 此刻为 false）→
    // 重建新树；旧数据保留在 .corrupt-<ts> 备份可恢复。绝不覆盖坏文件本体。
  }
  return initTree(workspace, treeId, meta);
}

// 唯一写入口。load → fn(tree)（必须同步完成）→ rev++ → save。
// 纪律：load 与 save 之间禁止 await——异步入口把同步写收进一次 mutateTree，await 移到写窗口外；
// fn 返回 Promise 直接抛错（防止「await 夹在中间」的并发覆盖回归）。
// 缺省 create:false——节点级变更语义上要求树已存在（否则 getOrCreateTree 先建树、fn 抛错、
// 树已落盘 = 游离空树）。只有 addNode 显式传 create:true（getOrCreateTree 路保留给 addNode/initTree——会话首次用树工具
// 自动初始化）；树不存在时抛 tree_not_found 类错误（err.code），不落任何盘。
export function mutateTree(workspace, treeId, fn, opts = {}) {
  const { meta = {}, create = false } = opts || {};
  const tree = create ? getOrCreateTree(workspace, treeId, meta) : loadTree(workspace, treeId);
  if (!tree) {
    const err = new Error(`mutateTree: 树不存在或 tree.json 损坏已隔离（拒绝建游离树）：${treeId}`);
    err.code = 'tree_not_found';
    throw err;
  }
  const result = fn(tree);
  if (result && typeof result.then === 'function') {
    throw new Error('mutateTree: fn 必须同步完成（load 与 save 之间禁止 await）');
  }
  saveTree(workspace, treeId, tree);
  return result;
}

// 节点正文文件写入（tree.json 之外的伴生文件；addNode/create-node 落空 md 用）。
export function writeNodeFile(workspace, treeId, nodeId, content) {
  const p = join(treeDir(workspace, treeId), 'nodes', `${nodeId}.md`);
  ensureDir(dirname(p));
  writeFileSync(p, content ?? '', 'utf8');
  return p;
}

// ---- 节点操作 ----

// 纯树变更（调用方负责 saveTree）：在给定 tree 对象上创建节点并返回。
// 自引用/成环重挂在写入侧拒绝（新节点无后代，环风险仅来自 opts.id 与 parentId 撞车，
// 防御性校验；主要成环入口在 updateNode 的 parentId 重挂）。
export function addNodeToTree(tree, opts = {}) {
  if (!tree || !tree.nodes) throw new Error('addNodeToTree: tree 无效');
  // 显式 parentId:null = 关系型节点（发散/分支/总结），不挂父子层级（
  // divergent/branching/summary 同源同 depth、关系字段指源、parentId 空）。缺省仍挂活跃节点。
  const relKind = opts.parentId === null;
  const parentId = relKind ? null
    : (opts.parentId && tree.nodes[opts.parentId] ? opts.parentId : tree.activeNodeId);
  const parent = parentId === null ? undefined : tree.nodes[parentId];
  if (parentId !== null && !parent) throw new Error(`addNode: 父节点不存在 ${parentId}`);
  let id = opts.id && /^[a-f0-9]{8}$/.test(opts.id) ? opts.id : newId();
  while (tree.nodes[id]) id = newId(); // 去重
  if (wouldCreateCycle(tree, id, parentId)) throw new Error(`addNode: 重挂成环（${id} → ${parentId}）`);
  const kind = NODE_KINDS.includes(opts.kind) ? opts.kind : 'branch';
  const ts = now();
  const node = {
    id,
    parentId,
    title: opts.title ?? `分支 ${tree.order.length}`,
    // depth 默认 parent+1（child 语义）；parallel/branching/summary 传同源 depth（关系规则）
    depth: Number.isFinite(opts.depth) ? Math.max(0, opts.depth) : (parent ? parent.depth + 1 : 0),
    kind,
    createdAt: ts,
    updatedAt: ts,
    summary: opts.summary ?? '',
    position: null,
    brightness: 1,
    isFavorite: false,
    isUnread: true, // 新节点默认未读（三条创建路默认 true）；open-node 标记已读
    sessionId: null,
  };
  // 关系字段（child 用 parentId；发散/分支/总结用平行源字段，侧栏连线 glyph 据此）
  // 关系源字段同样过校验——类型收口（非字符串→null，
  // 口径）+ 环校验（新节点是叶子，数学上不成环；入口统一防未来 id 复用/回指语义
  // 变化开口子，与 updateNode 同口径）。
  for (const k of RELATION_FIELDS) {
    if (opts[k] === undefined) continue;
    if (RELATION_SOURCE_FIELDS.includes(k)) {
      const v = (typeof opts[k] === 'string' && opts[k]) ? opts[k] : null;
      if (v && wouldCreateCycle(tree, id, v)) throw new Error(`addNode: 关系字段 ${k} 成环（${id} → ${v}）——拒绝自引用/后代回指`);
      node[k] = v;
    } else {
      node[k] = opts[k];
    }
  }
  if (opts.ephemeral === true) node.ephemeral = true; // 旁问：临时子卡标记
  tree.nodes[id] = node;
  tree.order.push(id);
  tree.activeNodeId = id; // 新节点成为活跃节点
  return node;
}

// 新建子节点（分叉）。parentId 缺省 → 挂到当前活跃节点。
// 树变更经 mutateTree（唯一写入口）；md 伴生文件与索引在写窗口外（save 之后）。
// addNode 是唯一显式 create:true 的入口——建树语义只属于「新建节点/初始化」路
//（会话首次用树工具自动初始化）；其余节点级函数一律要求树已存在。
export function addNode(workspace, treeId, opts = {}) {
  const node = mutateTree(workspace, treeId, (tree) => addNodeToTree(tree, opts), { meta: opts, create: true });
  writeNodeFile(workspace, treeId, node.id, opts.note ?? '');
  if (node.sessionId) indexNodeSession(workspace, treeId, node.id, node.sessionId);
  return node;
}

export function setActiveNode(workspace, treeId, nodeId) {
  return mutateTree(workspace, treeId, (tree) => {
    if (!tree.nodes[nodeId]) throw new Error(`setActiveNode: 节点不存在 ${nodeId}`);
    tree.activeNodeId = nodeId;
    return tree.activeNodeId;
  });
}

export function getNode(workspace, treeId, nodeId) {
  const tree = loadTree(workspace, treeId);
  return tree && tree.nodes[nodeId] ? tree.nodes[nodeId] : null;
}

export function readNodeContent(workspace, treeId, nodeId) {
  const p = join(treeDir(workspace, treeId), 'nodes', `${nodeId}.md`);
  try {
    return existsSync(p) ? readFileSync(p, 'utf8') : null;
  } catch {
    return null;
  }
}

// 节点正文写入唯一路=writeNodeFile（addNode/create-node 在 tree.json 保存成功后调用）。

// 给节点补一句摘要（写进 tree.json，便于列表/可视化速读）。
export function setNodeSummary(workspace, treeId, nodeId, summary) {
  mutateTree(workspace, treeId, (tree) => {
    if (!tree.nodes[nodeId]) throw new Error(`setNodeSummary: 节点不存在 ${nodeId}`);
    tree.nodes[nodeId].summary = summary ?? '';
  });
}

// 改节点标题（会话集成：根节点自动命名用）。
// titleManual 显式参数化——opts.manual=true 置手动命名门
//（与 updateNode patch.manual 同语义）；缺省（无 opts）= 自动路径语义（不置 manual，
// AI 标题/根自动命名共用——generateCardTitle/ensureRootNamed 路径）。
export function renameNode(workspace, treeId, nodeId, title, opts = {}) {
  return mutateTree(workspace, treeId, (tree) => {
    if (!tree.nodes[nodeId]) throw new Error(`renameNode: 节点不存在 ${nodeId}`);
    tree.nodes[nodeId].title = title;
    if (opts && opts.manual === true) tree.nodes[nodeId].titleManual = true;
    return tree.nodes[nodeId].title;
  });
}

// 记录 AI 标题自动生成时间（一次性节流判据 titleAutoAt；card-title.js 编排用）。
// 与 renameNode 分离：AI 标题/根自动命名走 renameNode（不置 titleManual）。
export function setNodeTitleAuto(workspace, treeId, nodeId, ts) {
  return mutateTree(workspace, treeId, (tree) => {
    if (!tree.nodes[nodeId]) throw new Error(`setNodeTitleAuto: 节点不存在 ${nodeId}`);
    tree.nodes[nodeId].titleAutoAt = ts ?? now();
    return tree.nodes[nodeId].titleAutoAt;
  });
}

// 改树标题（会话集成：自动命名用）。
export function setTreeTitle(workspace, treeId, title) {
  return mutateTree(workspace, treeId, (tree) => {
    tree.title = title;
    return tree.title;
  });
}

// ---- 手动 links（无向关系）增删 ----
// 语义：无向对称关联；存在性校验（两端节点必须存在，
// 自链接拒绝）；对称幂等（重复 link 不写盘、重复 unlink no-op）。落盘单向（saveTree 折叠）、
// 内存对称（loadTree 对称化）。links 不参与删除级联——deleteNode 只清引用（见下）。

// 唯一写入口 mutateTree（纪律）——loadTree→改→saveTree 直写绕过唯一写入口（未来任何人在此加 await 就重新引入竞态类）。
// 幂等不写盘语义保留：只读预检短路（已链/未链 → 直接返回，不进写窗口——mutateTree 的
// saveTree 无条件执行，naive 收口会让幂等路 rev++ 写盘，破坏「重复 link 不写盘」不变量
// 与 links.test 字节级断言）；窗口 fn 内复检存在性/自链/已链（并发双链兜底：第二路入窗
// 发现已链 → created:false，数据正确）。
export function linkNodes(workspace, treeId, nodeId, targetId) {
  const tree0 = loadTree(workspace, treeId);
  if (!tree0) throw new Error(`linkNodes: 树不存在 ${treeId}`);
  if (!tree0.nodes[nodeId]) throw new Error(`linkNodes: 节点不存在 ${nodeId}`);
  if (!tree0.nodes[targetId]) throw new Error(`linkNodes: 节点不存在 ${targetId}`);
  if (nodeId === targetId) throw new Error('linkNodes: 不能自链接');
  if ((tree0.links?.[nodeId] || []).includes(targetId)) {
    return { created: false, neighbors: [...(tree0.links[nodeId] || [])] }; // 对称幂等：已链 → 不写盘
  }
  return mutateTree(workspace, treeId, (tree) => {
    if (!tree.nodes[nodeId]) throw new Error(`linkNodes: 节点不存在 ${nodeId}`);
    if (!tree.nodes[targetId]) throw new Error(`linkNodes: 节点不存在 ${targetId}`);
    if (nodeId === targetId) throw new Error('linkNodes: 不能自链接');
    if (!tree.links) tree.links = {};
    const cur = tree.links[nodeId] || [];
    if (cur.includes(targetId)) return { created: false, neighbors: [...cur] }; // 并发双链兜底（窗口内）
    tree.links[nodeId] = [...cur, targetId];
    tree.links[targetId] = [...(tree.links[targetId] || []), nodeId]; // 内存对称补全
    return { created: true, neighbors: [...tree.links[nodeId]] };
  });
}

export function unlinkNodes(workspace, treeId, nodeId, targetId) {
  const tree0 = loadTree(workspace, treeId);
  if (!tree0) throw new Error(`unlinkNodes: 树不存在 ${treeId}`);
  if (!tree0.nodes[nodeId]) throw new Error(`unlinkNodes: 节点不存在 ${nodeId}`);
  if (!tree0.nodes[targetId]) throw new Error(`unlinkNodes: 节点不存在 ${targetId}`);
  if (nodeId === targetId) throw new Error('unlinkNodes: 不能自链接');
  if (!(tree0.links?.[nodeId] || []).includes(targetId)) {
    return { removed: false, neighbors: [...(tree0.links?.[nodeId] || [])] }; // 幂等：未链 → no-op 不写盘
  }
  return mutateTree(workspace, treeId, (tree) => {
    if (!tree.nodes[nodeId]) throw new Error(`unlinkNodes: 节点不存在 ${nodeId}`);
    if (!tree.nodes[targetId]) throw new Error(`unlinkNodes: 节点不存在 ${targetId}`);
    if (nodeId === targetId) throw new Error('unlinkNodes: 不能自链接');
    const had = (tree.links?.[nodeId] || []).includes(targetId);
    if (!had) return { removed: false, neighbors: [...(tree.links?.[nodeId] || [])] }; // 并发兜底（窗口内）
    const nextLinks = { ...(tree.links || {}) };
    nextLinks[nodeId] = nextLinks[nodeId].filter((x) => x !== targetId);
    nextLinks[targetId] = (nextLinks[targetId] || []).filter((x) => x !== nodeId);
    if (!nextLinks[nodeId].length) delete nextLinks[nodeId]; // 空键收拢
    if (!nextLinks[targetId].length) delete nextLinks[targetId];
    tree.links = nextLinks;
    return { removed: true, neighbors: [...(tree.links[nodeId] || [])] };
  });
}

// ---- 理解检验 digest（understanding 字段 + 树级 digestCount）----
// understanding 字段的生产写入面=updateNode patch
// （PATCHABLE_FIELDS 含 understanding）；检验判定路 recordUnderstandingCheck 完好。
// 回写：tree_consult 检验 → recordUnderstandingCheck——结论写节点 summary +
// understandingCheck；accepted（可收入）才 digestCount++（「计入 digest」语义：
// 消化=理解完成，不可收入/未明/降级不计数）。

// verdict = {accepted: bool, verdict: 'accepted'|'rejected'|'unclear', reason: string}。
// summary 回写：accepted/rejected → 「可收入/不可收入：<reason>」；unclear → 「理解检验（未明确）：<raw 截断>」。
// accepted → 树级 digestCount++。返回回写后的 summary。
export function recordUnderstandingCheck(workspace, treeId, nodeId, verdict = {}) {
  return mutateTree(workspace, treeId, (tree) => {
    const node = tree.nodes[nodeId];
    if (!node) throw new Error(`recordUnderstandingCheck: 节点不存在 ${nodeId}`);
    const kind = verdict.verdict === 'accepted' || verdict.verdict === 'rejected' ? verdict.verdict : 'unclear';
    const reason = String(verdict.reason ?? '').trim();
    let summary;
    if (kind === 'accepted') summary = `可收入：${reason}`;
    else if (kind === 'rejected') summary = `不可收入：${reason}`;
    else summary = `理解检验（未明确）：${String(verdict.raw ?? reason).trim().slice(0, 200)}`;
    node.summary = summary;
    node.understandingCheck = { verdict: kind, accepted: kind === 'accepted', reason, checkedAt: now() };
    if (kind === 'accepted') {
      if (!Number.isFinite(tree.digestCount)) tree.digestCount = 0;
      tree.digestCount += 1;
    }
    node.updatedAt = now();
    return summary;
  });
}

// ---- 选区去重跳卡（sourceInfo dedup）----
//  条4：基于选区创建 child 卡时，同
// (parentCardId, parentMessageId, 归一化 sourceText) 的 child 卡已存在 → 不新建，
// 直接 setCurrentCard 跳过去。归一化口径=历史选区注入对齐口径（旧 renderCardContext
// 选区注入已随 删除；whitespace 压缩 + 截断 600 作为 去重匹配口径保留）。
// 坑：去重范围=本树（跨树不去重）；sourceBlockText 不参与匹配（可选面，落盘但不比）。

// sourceText 归一化：whitespace 压缩 + 截断 600 字（去重匹配口径；历史对齐
// renderCardContext 选区注入，该注入已随 删除——见上方块注）。
export function normalizeSourceText(t) {
  return String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, 600);
}

// 两个 sourceInfo 是否匹配：parentCardId + parentMessageId + 归一化 sourceText。
// sourceBlockText 不参与匹配。双方 sourceText 均空 → 视为不匹配
// （无选区文本时不去重，避免误命中—— 注记）。
export function sourceInfoMatch(a, b) {
  if (!a || typeof a !== 'object' || !b || typeof b !== 'object') return false;
  if ((a.parentCardId ?? null) !== (b.parentCardId ?? null)) return false;
  if ((a.parentMessageId ?? null) !== (b.parentMessageId ?? null)) return false;
  const at = normalizeSourceText(a.sourceText);
  const bt = normalizeSourceText(b.sourceText);
  if (!at || !bt) return false;
  return at === bt;
}

// 本树内去重查询：找 sourceInfo 匹配的既有节点（跨树不去重）。无命中/树不存在 → null。
export function findSourceInfoMatch(workspace, treeId, sourceInfo) {
  const tree = loadTree(workspace, treeId);
  if (!tree || !sourceInfo) return null;
  for (const n of Object.values(tree.nodes || {})) {
    if (n && n.sourceInfo && sourceInfoMatch(n.sourceInfo, sourceInfo)) return n;
  }
  return null;
}

// ---- 会话索引（session-as-node）：.dsh-trees/index.json ----
// bySession: { [sessionId]: { treeId, nodeId, workspace } }——卡片会话反查所属树。

function indexPath(workspace) {
  return join(treesRoot(workspace), 'index.json');
}

export function loadIndex(workspace) {
  const idx = readJson(indexPath(workspace), null);
  if (idx && typeof idx === 'object' && idx.bySession && typeof idx.bySession === 'object') return idx;
  return { bySession: {} };
}

export function indexNodeSession(workspace, treeId, nodeId, sessionId) {
  if (!workspace || !sessionId) return;
  const idx = loadIndex(workspace);
  idx.bySession[sessionId] = { treeId, nodeId: nodeId ?? null, workspace };
  idx.updatedAt = now();
  writeJson(indexPath(workspace), idx);
}

export function unindexSession(workspace, sessionId) {
  if (!workspace || !sessionId) return;
  const idx = loadIndex(workspace);
  if (!(sessionId in idx.bySession)) return;
  delete idx.bySession[sessionId];
  idx.updatedAt = now();
  writeJson(indexPath(workspace), idx);
}

// 会话 → 树 反查（卡片会话用）；无映射返回 null。
export function resolveTreeForSession(workspace, sessionId) {
  if (!workspace || !sessionId) return null;
  const hit = loadIndex(workspace).bySession[sessionId];
  return hit && typeof hit.treeId === 'string' && hit.treeId ? hit.treeId : null;
}

// ---- 节点元数据更新（画布管理面）----

// 关系字段：child 走 parentId；
// divergent=parallelSourceId(+MessageId)；branching=branchingSourceId(+MessageId； 对齐：
// START=首条前分叉不继承，null/缺省=未解析默认物化时继承到最新)；
// summary=summarySourceId（每卡至多一个）；sourceInfo/sourceFocus=选区来源面。
export const RELATION_FIELDS = [
  'parallelSourceId', 'parallelSourceMessageId',
  'branchingSourceId', 'branchingSourceMessageId',
  'branchingTurnIndex', 'branchingVersionIndex', // 版本分叉（回合/版本序号）
  'summarySourceId', 'sourceInfo', 'sourceFocus',
];

// 关系字段分组——互斥校验与类型校验用。
// 源 id（拓扑关系，string|null）/ 配对 message id（string|null）/ 序号（finite|null）/ 选区对象（object|null）。
export const RELATION_SOURCE_FIELDS = ['parallelSourceId', 'branchingSourceId', 'summarySourceId'];
export const RELATION_PAIRED_FIELDS = ['parallelSourceMessageId', 'branchingSourceMessageId'];
export const RELATION_INDEX_FIELDS = ['branchingTurnIndex', 'branchingVersionIndex'];

const PATCHABLE_FIELDS = ['title', 'summary', 'position', 'brightness', 'isFavorite', 'isUnread', 'sessionId', 'kind', 'depth', 'parentId', 'inheritSeed', 'ephemeral', ...RELATION_FIELDS, 'understanding', 'understandingCheck', 'titleVia', 'stackNeedsHeal']; // understanding（用户自述解释）/understandingCheck（检验结论）可 patch；ephemeral=旁问临时子卡语义；parentId=旁问升格为子卡重挂；titleVia=卡片标题来源标记（fallback 可升级）；stackNeedsHeal=物化栈待治愈标记

export function updateNode(workspace, treeId, nodeId, patch = {}) {
  // 经 mutateTree 唯一写入口（load→patch→save 全同步，无 await 窗口）。
  // 索引维护后置到 saveTree 成功后（见 fn 尾注释）。
  const result = mutateTree(workspace, treeId, (tree) => {
    const node = tree.nodes[nodeId];
    if (!node) throw new Error(`updateNode: 节点不存在 ${nodeId}`);
    const prevSessionId = node.sessionId ?? null;
    // titleManual 显式参数化——调用方传 patch.manual=true
    // 置手动命名门（GUI 重命名/agent 显式改名）。manual 是动作参数非落盘字段（不在
    // PATCHABLE_FIELDS）；仅 true 置位，false/缺省不清除（清除会让自动标题覆盖手动命名，
    // 与 titleManual 门语义不符）——手动命名统一为显式参数（updateNode patch.manual / renameNode opts.manual）。
    if (patch.manual === true) node.titleManual = true;
    for (const key of PATCHABLE_FIELDS) {
      if (!(key in patch)) continue;
      if (key === 'title') {
        const t = String(patch.title ?? '').trim();
        if (t) {
          // + ：手动命名门由调用方显式 patch.manual=true 置位（见循环前处理）——
          // title patch 本身不再隐含置 manual（AI 自动标题路径可继续升级默认标题）。
          node.title = t;
        }
      } else if (key === 'summary') {
        node.summary = String(patch.summary ?? '');
      } else if (key === 'position') {
        const p = patch.position;
        node.position = p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
      } else if (key === 'brightness') {
        node.brightness = Number.isFinite(patch.brightness) ? Math.min(1, Math.max(0.2, patch.brightness)) : 1;
      } else if (key === 'isFavorite' || key === 'isUnread') {
        node[key] = !!patch[key];
      } else if (key === 'ephemeral') {
        node.ephemeral = !!patch.ephemeral; // 旁问：升格（false）/重标（true）
      } else if (key === 'sessionId') {
        node.sessionId = typeof patch.sessionId === 'string' && patch.sessionId ? patch.sessionId : null;
      } else if (key === 'kind') {
        if (NODE_KINDS.includes(patch.kind)) node.kind = patch.kind;
      } else if (key === 'depth') {
        if (Number.isFinite(patch.depth)) node.depth = Math.max(0, patch.depth);
      } else if (key === 'parentId') {
        // 旁问升格为子卡——parentId 可重挂（仅接受树内现存节点或 null）。
        // 重挂成环（自引用/指向自己后代）拒绝——A.parent=B 成环会致
        // deleteNode 闭包 OOM。
        if (patch.parentId === null || patch.parentId === undefined || patch.parentId === '') {
          node.parentId = null;
        } else if (!tree.nodes[patch.parentId]) {
          // 悬空父：维持旧行为（忽略该 patch 字段，不静默改拓扑）
        } else if (wouldCreateCycle(tree, nodeId, patch.parentId)) {
          throw new Error(`updateNode: 重挂成环（${nodeId} → ${patch.parentId}）——拒绝自引用/后代回指`);
        } else {
          node.parentId = patch.parentId;
          // 设 parentId（子卡语义）同时清关系源字段——
          // 否则设 parentId 后旧关系字段仍在，下次 load 被 normalizeTopology 静默清 parentId。
          for (const k of [...RELATION_SOURCE_FIELDS, ...RELATION_PAIRED_FIELDS, ...RELATION_INDEX_FIELDS]) node[k] = null;
        }
      } else if (key === 'inheritSeed') {
        node.inheritSeed = !!patch.inheritSeed; // 分支卡 seed 已写入会话 log 标记
      } else if (key === 'understanding') {
        node.understanding = String(patch.understanding ?? ''); // 用户自述解释
      } else if (key === 'understandingCheck') {
        node.understandingCheck = patch.understandingCheck && typeof patch.understandingCheck === 'object' ? patch.understandingCheck : null; // 检验结论
      } else if (key === 'titleVia') {
        // 卡片标题来源标记（'fallback'=LLM 失败兜底；shouldAutoTitle 据此放行升级重试）。
        node.titleVia = typeof patch.titleVia === 'string' && patch.titleVia ? patch.titleVia : null;
      } else if (key === 'stackNeedsHeal') {
        // 物化栈待治愈标记（selectPreset 失败时置 true；heal 任务补选成功后清 null）。
        node.stackNeedsHeal = patch.stackNeedsHeal === true ? true : null;
      } else if (RELATION_FIELDS.includes(key)) {
        // 关系字段类型校验（防任意类型/任意值直落）。
        // 悬空源 id 接受（normalizeTopology 孤儿治愈下次读清并挂回——治愈路兜底）。
        const v = patch[key];
        if (RELATION_SOURCE_FIELDS.includes(key) || RELATION_PAIRED_FIELDS.includes(key)) {
          const nv = (typeof v === 'string' && v) ? v : null;
          // 关系源字段同样过环校验——否则 patch parallelSourceId=<自己的后代> 即静默成环
          // （下游 healCycles 下次读才断环，拓扑语义被悄悄改写 + healedReason）。口径与 parentId 分支一致：新源不得落在
          // 自身后代闭包内（wouldCreateCycle 沿新源上溯祖先链）。
          if (RELATION_SOURCE_FIELDS.includes(key) && nv && wouldCreateCycle(tree, nodeId, nv)) {
            throw new Error(`updateNode: 关系字段 ${key} 成环（${nodeId} → ${nv}）——拒绝自引用/后代回指`);
          }
          node[key] = nv;
        } else if (RELATION_INDEX_FIELDS.includes(key)) {
          node[key] = Number.isFinite(v) ? v : null;
        } else if (key === 'sourceInfo' || key === 'sourceFocus') {
          node[key] = (v && typeof v === 'object') ? v : null;
        } else {
          node[key] = v;
        }
      }
    }
    // 互斥后处理——关系节点（任一关系源字段非空）parentId=null（与 normalizeTopology
    // 读时迁移同语义，写入即收口 → 读时不再静默清）。子卡（无关系源字段）保留 parentId。
    if (node.parallelSourceId || node.branchingSourceId || node.summarySourceId) {
      if (node.parentId) node.parentId = null;
    }
    node.updatedAt = now();
    // 索引维护后置（纪律对齐）——unindexSession/indexNodeSession（写 index.json）若放在
    // fn 内、saveTree 之前，saveTree 失败时索引已先于 tree.json 更新（陈旧绑定条目，语义不一致）。
    // 现 fn 只回传 {node, prevSessionId, nextSessionId}，索引维护移到 saveTree 成功后
    // （纪律：sidecar 清理在 save 成功后「save 失败零副作用」）。
    const nextSessionId = node.sessionId ?? null;
    return { node: normalizeNode(node), prevSessionId, nextSessionId };
  });
  // saveTree 成功后才动索引（mutateTree 返回=保存成功；抛错=零副作用）。
  if (result.nextSessionId !== result.prevSessionId) {
    if (result.prevSessionId) unindexSession(workspace, result.prevSessionId);
    if (result.nextSessionId) indexNodeSession(workspace, treeId, nodeId, result.nextSessionId);
  } else if (result.nextSessionId) {
    indexNodeSession(workspace, treeId, nodeId, result.nextSessionId); // 索引跟随 nodeId 同步
  }
  return result.node;
}

// 节点位置写入走 updateNode 的 position 补丁（PATCHABLE_FIELDS）。

// 给节点绑定会话 id（materialize 用；带索引维护）。extra 附加补丁（inheritSeed）。
export function setNodeSession(workspace, treeId, nodeId, sessionId, extra = {}) {
  return updateNode(workspace, treeId, nodeId, Object.assign({ sessionId }, extra || {}));
}

// 删除节点（级联后代 + 正文文件 + 会话索引）。根节点不可删。
// 活跃节点回退四路规则见函数尾。
// 删除前预取被删集合（sideask dispose 需先对将删会话逐个 cancel 活动回合再删文件；
// 闭包口径与 deleteNode 完全一致：parentId | parallelSourceId | branchingSourceId | summarySourceId）。
// 闭包统一走 collectClosure（带 seen 防环——旧 deleteNode 无 seen 版在 A↔B 环下 OOM）。
export function collectDeleteScope(workspace, treeId, nodeId) {
  try {
    const tree = loadTree(workspace, treeId);
    if (!tree || !tree.nodes || !tree.nodes[nodeId]) return { removed: [], sessionIds: [] };
    const removed = collectClosure(tree, nodeId);
    const sessionIds = removed.map((id) => tree.nodes[id] && tree.nodes[id].sessionId).filter((s) => typeof s === 'string' && s);
    return { removed, sessionIds };
  } catch {
    return { removed: [], sessionIds: [] };
  }
}

export function deleteNode(workspace, treeId, nodeId) {
  // 经 mutateTree 唯一写入口；闭包走 collectClosure（seen 防环）。
  // sidecar 清理（unindex + nodes/*.md 删除）移出 fn、在 tree.json 保存成功后执行——
  // saveTree 成功是 sidecar 清理的前置：save 失败零副作用
  //（tree.json/nodes/index 全保留）；sidecar 清理失败只降级读面（readNodeContent null /
  // index 陈旧条目——cleanupOrphans 治理兜底），不产生半态。fn 保持纯树手术
  //（唯一写入口纪律：副作用不进 fn）。
  const res = mutateTree(workspace, treeId, (tree) => {
    if (!tree.nodes[nodeId]) throw new Error(`deleteNode: 节点不存在 ${nodeId}`);
    if (nodeId === tree.root) throw new Error('deleteNode: 根节点不可删除');
    const deletedNode = tree.nodes[nodeId]; // 删除前捕获引用（回退四路链取它的关系字段）
    // 后代闭包跨关系字段：parentId | parallelSourceId | branchingSourceId | summarySourceId。
    const doomed = collectClosure(tree, nodeId);
    const doomedSet = new Set(doomed);
    // links 清引用（不参与上方级联闭包——link 不是关系边，删卡只清引用不连带）：
    // ① 被删节点的 links 键整体移除；② 存活节点的 links 列表滤掉被删集（含跨删除集边：
    // 存活↔被删 从存活侧清、被删↔被删 随①消失）；空键收拢。
    if (tree.links && typeof tree.links === 'object') {
      for (const id of doomed) delete tree.links[id];
      for (const id of Object.keys(tree.links)) {
        const kept = (tree.links[id] || []).filter((t) => !doomedSet.has(t));
        if (kept.length) tree.links[id] = kept;
        else delete tree.links[id];
      }
    }
    const removedSessionIds = [];
    for (const id of doomed) {
      const n = tree.nodes[id];
      // 删节点=删同节点对话；索引注销在 saveTree 成功后
      //（save 失败时索引保留，与 tree.json 一致）。
      if (n && n.sessionId) removedSessionIds.push(n.sessionId);
      delete tree.nodes[id];
    }
    tree.order = tree.order.filter((id) => tree.nodes[id]);
    if (doomed.includes(tree.activeNodeId)) {
      // 活跃节点回退四路规则：
      // 活跃节点在被删集内时，按被删节点的 branchingSourceId → parallelSourceId →
      // summarySourceId → parentId 顺序取第一个仍存在且不在被删集的节点 id；
      // 全缺 → null（消费侧已按「活跃节点：无」处理，不强行回退 root）。
      // 关系源自身可能也在被删集（多节点闭包）→ 跳过；根不可删守卫保证 root 永不在被删集。
      const chain = [deletedNode.branchingSourceId, deletedNode.parallelSourceId, deletedNode.summarySourceId, deletedNode.parentId];
      tree.activeNodeId = null;
      for (const cand of chain) {
        if (cand && !doomedSet.has(cand) && tree.nodes[cand]) { tree.activeNodeId = cand; break; }
      }
    }
    return { removed: doomed, removedSessionIds };
  });
  // sidecar 清理（tree.json 已保存成功）——索引注销 + nodes/*.md 删除。
  for (const sid of res.removedSessionIds) unindexSession(workspace, sid);
  for (const id of res.removed) {
    try { rmSync(join(treeDir(workspace, treeId), 'nodes', `${id}.md`), { force: true }); } catch { /* ignore */ }
  }
  return res;
}

// 统一 .dsh-trees 遍历入口——_global 特判只写这一处。
// eachTree 统一跳过 _global 与隐藏目录（. 开头），调用方只关心树目录。
// fn(treeId, dirPath)；返回 false 可中止。
export function eachTree(workspace, fn) {
  const root = treesRoot(workspace);
  if (!existsSync(root)) return;
  let names = [];
  try {
    names = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch { return; }
  for (const treeId of names) {
    if (treeId === GLOBAL_DIR) continue; // 全局产物目录不是树（唯一特判处）
    if (treeId.startsWith('.')) continue; // 隐藏目录（防御；.dsh-trees-trash 是兄弟目录本就不在此）
    if (fn(treeId, join(root, treeId)) === false) return;
  }
}

// 树清单（画布树选择器）：扫描工作区 .dsh-trees/ 下所有 tree.json。
// 遍历走 eachTree（_global/隐藏目录特判收口一处）。
export function listTreesInWorkspace(workspace) {
  const out = [];
  eachTree(workspace, (treeId) => {
    const t = loadTree(workspace, treeId);
    if (!t) return;
    out.push({
      treeId: t.treeId ?? treeId,
      title: t.title ?? '未命名树',
      sessionId: t.sessionId ?? treeId,
      activeNodeId: t.activeNodeId ?? null,
      nodeCount: Array.isArray(t.order) ? t.order.length : Object.keys(t.nodes ?? {}).length,
      createdAt: t.createdAt ?? null,
      updatedAt: t.updatedAt ?? null,
      // list-trees 携带 rev——客户端 2s rev 探测/条件重拉的数据源
      //（DSH 无树变更推送通道；rev 未变客户端跳过 get-tree 结构重拉）。
      rev: Number.isFinite(t.rev) ? t.rev : 0,
    });
  });
  out.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
  return out;
}

// 整棵树结构（节点图 + 活跃节点），供 tree_read / 客户端可视化。
export function treeStructure(workspace, treeId) {
  const tree = loadTree(workspace, treeId);
  if (!tree) return null;
  return {
    treeId: tree.treeId,
    sessionId: tree.sessionId ?? tree.treeId,
    title: tree.title,
    root: tree.root,
    activeNodeId: tree.activeNodeId,
    createdAt: tree.createdAt,
    updatedAt: tree.updatedAt,
    rev: Number.isFinite(tree.rev) ? tree.rev : 0, // 修订号——客户端 TreeClientStore 按 rev 判失效/条件重拉
    nodes: tree.order.map((id) => tree.nodes[id]).filter(Boolean).map((n) => ({ ...n, displayKind: deriveKind(n) })), // 显示层派生 kind（存储字段不动）
    links: tree.links ?? {}, // 手动 links（读时对称）——tree_read/get-tree/树状态注入共用
  };
}

// 节点序辅助——tree.order（创建序）优先，order 未收录节点尾随补齐。
// 防随机 hex id 恰全数字成 integer-like 键被 JS 排到字符串键前（数字序破坏创建序）。
// tree_read search / digest / 注入构造器统一走它。
export function orderedNodes(tree) {
  if (!tree || !tree.nodes) return [];
  const nodesMap = tree.nodes;
  const out = [];
  const seen = new Set();
  for (const id of (Array.isArray(tree.order) ? tree.order : [])) {
    if (nodesMap[id] && !seen.has(id)) { seen.add(id); out.push(nodesMap[id]); }
  }
  for (const id of Object.keys(nodesMap)) {
    if (nodesMap[id] && !seen.has(id)) { seen.add(id); out.push(nodesMap[id]); }
  }
  return out;
}

// ---- 产物（每树一个 artifacts 目录）----

function safeName(name) {
  // 只留安全字符，防目录穿越
  const s = String(name).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff]/g, '_').slice(0, 120);
  // 拒绝 . / .. 及纯点名字——writeArtifact('..') EISDIR、
  // readArtifact('..') 静默失败。纯点名前缀 _ 转为安全字面文件名。
  if (!s || /^\.+$/.test(s)) return '_' + (s || 'unnamed');
  return s;
}

export function writeArtifact(workspace, treeId, name, content) {
  const dir = join(treeDir(workspace, treeId), 'artifacts');
  ensureDir(dir);
  const fn = safeName(name);
  const p = join(dir, fn);
  writeFileSync(p, content ?? '', 'utf8');
  return p;
}

export function readArtifact(workspace, treeId, name) {
  const p = join(treeDir(workspace, treeId), 'artifacts', safeName(name));
  try {
    return existsSync(p) ? readFileSync(p, 'utf8') : null;
  } catch {
    return null;
  }
}

export function listArtifacts(workspace, treeId) {
  const dir = join(treeDir(workspace, treeId), 'artifacts');
  try {
    return existsSync(dir) ? readdirSync(dir) : [];
  } catch {
    return [];
  }
}

// ---- 全局产物（工作区级总结/提炼）----

function loadGlobalIndex(workspace) {
  return readJson(join(globalDir(workspace), 'index.json'), { entries: [] });
}

export function summarizeGlobal(workspace, opts = {}) {
  const dir = globalDir(workspace);
  ensureDir(dir);
  const name = safeName(opts.name ?? `summary-${Date.now()}`);
  const p = join(dir, `${name}.md`);
  writeFileSync(p, opts.content ?? '', 'utf8');
  const idx = loadGlobalIndex(workspace);
  idx.entries = idx.entries.filter((e) => e.name !== name); // 同名覆盖
  idx.entries.push({
    name,
    scope: opts.scope ?? 'global',
    treeId: opts.treeId ?? null,
    nodeId: opts.nodeId ?? null,
    createdAt: now(),
    // 只存相对名（读取走 readGlobal(name) 按名定位）——
    // 存绝对路径会令 index.path 跨机迁移后失效（导出/展示会错）。
    file: `${name}.md`,
  });
  writeJson(join(dir, 'index.json'), idx);
  return p;
}

export function readGlobal(workspace, name) {
  const p = join(globalDir(workspace), `${safeName(name)}.md`);
  try {
    return existsSync(p) ? readFileSync(p, 'utf8') : null;
  } catch {
    return null;
  }
}

export function listGlobal(workspace) {
  return loadGlobalIndex(workspace).entries ?? [];
}

// ---- 清理（测试用）----
export function removeTree(workspace, treeId) {
  const dir = treeDir(workspace, treeId);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}
