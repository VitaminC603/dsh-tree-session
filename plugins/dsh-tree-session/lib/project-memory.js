// dsh-tree-session · 项目会话记忆
//
// 项目会话记忆 → 树项目记忆映射：
//   - 项目=卡片层级地图 ↔ 想法树（子卡/发散/分支/总结卡一一对应）；
//     卡片引用→[<nodeId>]/[<nodeId>#<n>]。
//   - 形态=整篇重写：一份持续维护的项目记忆文档（AI 第一人称探索记忆），
//     每次蒸馏把新 turn 合并进去，输出完整新版。
//   - 输入管线=跨卡片 turn 收集：遍历树内全部已绑定卡片会话
//     → readSessionMessageEvents（zstd 原始事件）→ turnBoundaries（复用）分
//     回合 → 按时间排序 → 逐轮标注（卡片绝对路径/位置变化/卡片标题/回合号/用户与 AI
//     摘录）。位置变化五型+总结卡型由树拓扑推导（同卡/子卡/跳回父卡/发散/分支/总结收拢）。
//   - seed 跳过：inheritSeed 节点 log 含继承段（源卡历史，旧时间戳）——按节点
//     createdAt 过滤，只收自己的 turn（继承段属源卡叙事，防重复计数）。
//   - 喂 LLM 纪律：用户/AI 文本一律过 stripMemoryInjection（message-io 共享形态，
//     不剥则素材变记忆 blob）。
//   - 存储=<workspace>/.dsh-trees/<treeId>/project-memory.md（per-tree；coveredUntil=
//     mtime，与 tree-memory.js 同纪律）。触发=随蒸馏流程（无 schedule）。
//   - 注入=renderProjectMemoryBlockFor（<project_memory> 块）随 renderContextBlocks
//     （renderInjectedContext）进树会话（根+卡片会话都注入——根卡也是卡）；
//     renderProjectMemoryBlock（整篇）进 /tree 人读摘要 renderTreeStatusText。
//   - 输入面注记：「AI 在这一轮读到的材料」（用户附件长文+AI 翻查材料）不收集
//     （prompt 对应句为休眠态，条件措辞无输入时不误导）。轮次小标题 DSH 无对应 →
//     以用户消息摘录代位。

import fs from 'node:fs';
import path from 'node:path';
import * as store from './store.js';
import { readSessionRawEvents, readSessionMessageEvents, extractTextContent, stripMemoryInjection } from './message-io.js';
import { turnBoundaries } from './branch-version.js';
import { unwrapMemoryFence } from './tree-memory.js';
import { collectTurns } from './turn-model.js';

export const PROJECT_MEMORY_FILE = 'project-memory.md';
export const PROJECT_MEMORY_META_FILE = 'project-memory-meta.json';
export const TURN_CAP = 60; // 单次喂入的 turn 上限（保留最新 N 轮，省略数注记）
const USER_CAP = 200; // 每轮用户摘录上限
const AI_CAP = 120; // 每轮 AI 摘录上限
const PATH_CAP = 120; // 卡片路径链展示上限

// ---- 存储（树目录内单文件；coveredUntil=文件 mtime）----

export function projectMemoryPath(workspace, treeId) {
  return path.join(store.treeDir(workspace, treeId), PROJECT_MEMORY_FILE);
}

export function readProjectMemory(workspace, treeId) {
  try {
    const p = projectMemoryPath(workspace, treeId);
    if (!fs.existsSync(p)) return null;
    const text = fs.readFileSync(p, 'utf8');
    const mtimeMs = fs.statSync(p).mtimeMs;
    return { text, updatedAt: mtimeMs, updatedAtIso: new Date(mtimeMs).toISOString() };
  } catch {
    return null;
  }
}

export function writeProjectMemory(workspace, treeId, text) {
  const p = projectMemoryPath(workspace, treeId);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, String(text ?? ''), 'utf8');
  return p;
}

// 增量游标：covered[nodeId] = 已吸收到该节点的第几个真实回合。
// 与 memory 文件同目录、插件自有（与 meow-memory 完全独立）。游标只在记忆写入成功后推进；
// LLM 失败/产出空 → 旧记忆与旧游标原样保留，下轮重喂。
// fresh>TURN_CAP 时若 nextCovered 遍历全部 collected.turns → 被 omittedOlder 丢掉的
// 更早回合也被标成已吸收、永不再喂（>60 轮 backlog 永久漏记）。coveredTurns[nodeId]=
// [已喂 turnNo 精确集合]——fresh 过滤优先按集合判定；
// 游标（watermark）只推进到「本次实际喂入（included）」的最大 turnNo；被丢掉的回合
// 留在未覆盖集，下轮补喂。coveredTurns 缺失（旧数据）→ watermark 兜底（向后兼容）。
export function projectMemoryMetaPath(workspace, treeId) {
  return path.join(store.treeDir(workspace, treeId), PROJECT_MEMORY_META_FILE);
}

export function readProjectMemoryMeta(workspace, treeId) {
  try {
    const p = projectMemoryMetaPath(workspace, treeId);
    if (!fs.existsSync(p)) return null;
    const o = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!o || typeof o !== 'object') return null;
    return {
      covered: o.covered && typeof o.covered === 'object' ? o.covered : {},
      coveredTurns: o.coveredTurns && typeof o.coveredTurns === 'object' ? o.coveredTurns : null,
      updatedAt: o.updatedAt ?? null,
    };
  } catch { return null; }
}

export function writeProjectMemoryMeta(workspace, treeId, meta) {
  const p = projectMemoryMetaPath(workspace, treeId);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}`;
  const payload = { covered: meta.covered || {}, updatedAt: new Date().toISOString() };
  if (meta.coveredTurns) payload.coveredTurns = meta.coveredTurns; // 精确已喂集合
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmp, p);
  return p;
}

// 某节点某回合是否已被项目记忆吸收。coveredTurns 精确集合优先；
// 节点无集合条目（或 meta 无集合）→ watermark 兜底（旧数据兼容）。
export function isTurnCovered(meta, nodeId, turnNo) {
  if (!meta) return false;
  const sets = meta.coveredTurns;
  if (sets && typeof sets === 'object') {
    const set = sets[nodeId];
    if (Array.isArray(set)) return set.includes(turnNo);
  }
  const covered = meta.covered && typeof meta.covered === 'object' ? meta.covered : {};
  return turnNo <= (covered[nodeId] ?? 0);
}

// ---- 跨卡片 turn 收集管线 ----

function eventText(ev) {
  const d = (ev && ev.data) || {};
  const src = ev && ev.type === 'assistant/message' ? (d.message || d) : d;
  let t = extractTextContent(src && src.content);
  if (ev && ev.type === 'user/message') t = t.replace(REMINDER_INLINE_RE, '').trim();
  return t;
}

// DSH system-reminder 合成内容（<system-reminder>…</system-reminder>，运行时注入的
// 时间/上下文/画像提示等）不是用户对话。真实日志预验证：
// reminder 是独立 user 事件，会把真实问答对拆成噪声 turn（问题一条、答案挂在 reminder
// 条下、用户文本=reminder）。处理：独立 reminder-only user 事件整条丢弃（后续 AI 回答
// 自然并入前一真实 turn）；同事件内嵌 reminder 块在 eventText 剥离（REMINDER_INLINE_RE）。
const REMINDER_INLINE_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

// 卡片绝对路径（root→…→node 标题链；关系节点沿源链上溯，seen 防环——旧 renderCardContext
// pathChain 同口径；该渲染器已随 删除，路径口径保留为项目记忆素材格式）。
function pathOf(byId, nodeId) {
  const chain = [];
  const seen = new Set();
  let cur = byId.get(nodeId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(String(cur.title || cur.id));
    cur = byId.get(cur.parentId || cur.parallelSourceId || cur.branchingSourceId || cur.summarySourceId || '');
  }
  const s = chain.join(' → ');
  return s.length > PATH_CAP ? '…' + s.slice(-(PATH_CAP - 1)) : s;
}

// 位置变化推导（「相对于上一轮对话的位置变化」）：与全时序上一轮所在卡
// 比较拓扑关系。prev=null → 首轮（起点）。
function positionOf(byId, prev, cur) {
  if (!prev) return '首轮（起点）';
  if (prev.nodeId === cur.nodeId) return '同一张卡片里继续追问';
  const c = byId.get(cur.nodeId);
  const p = byId.get(prev.nodeId);
  if (c && c.parentId === prev.nodeId) return '新建了子卡片深入';
  if (p && p.parentId === cur.nodeId) return '跳回父卡片';
  if (c && c.parallelSourceId === prev.nodeId) return '发散到相关主题';
  if (c && c.branchingSourceId === prev.nodeId) return '分支重来';
  if (c && c.summarySourceId === prev.nodeId) return '建立总结卡收拢';
  return '切换到其它卡片';
}

// ---- 指针档：材料=指针（身份+位置）非原文 ----
// DSH 按需重读便宜（本地文件 read / tree_read 节点正文），全文摘录过度设计。
// 白名单=材料读取类工具（read=本地文件 / tree_read=节点正文）；
// 检索类（grep/glob）与写类不算材料。附件指针=用户消息非文本块（image attachment 等）。
const POINTER_TOOLS = new Set(['read', 'tree_read']);
const POINTER_CAP = 8; // 每轮指针上限（防 prompt 爆）

function toolPointer(ev) {
  const d = (ev && ev.data) || {};
  const name = String(d.name || '');
  if (!POINTER_TOOLS.has(name)) return null;
  let args = {};
  try { args = JSON.parse(String(d.arguments ?? '{}')) || {}; } catch { args = {}; }
  if (name === 'read') {
    const p = args.file_path || args.path || null;
    return p ? `read ${p}` : null;
  }
  const nid = args.nodeId || args.id || null;
  return nid ? `tree_read node ${nid}` : null;
}

function attachmentPointers(ev) {
  const d = (ev && ev.data) || {};
  const blocks = Array.isArray(d.content) ? d.content : [];
  const out = [];
  for (const b of blocks) {
    if (!b || b.type === 'text') continue;
    const att = b.attachment || {};
    if (b.type === 'image') out.push(`attachment image ${att.name || '(unnamed)'} (${att.bytes ?? '?'} bytes)`);
    else out.push(`attachment ${b.type}${att.name ? ` ${att.name}` : ''}`);
  }
  return out;
}

// 收集一棵树的全部 turn（跨卡片、按时间排序、逐轮标注）。readEvents 可注入（单测）；
// 默认 readSessionRawEvents（原始事件流——collectTurns 需 turn/start..turn/end 边界做
// 真实回合分组；指针档 tool 事件逐轮归属在同一原始流里）。
// （修正：旧注「默认 readSessionLogEvents」失实——实际缺省一直是 readSessionRawEvents。）
// sinceMs：增量过滤（只收 time>sinceMs 的 turn；位置标注仍按全时序计算——被过滤掉
// 的旧轮参与「相对上一轮」推导，首批增量轮的位置才准确）。
// omitCap：收集阶段截断上限（缺省 TURN_CAP=保留最新 60 轮）。
// updateProjectMemory 传 Infinity——收集阶段不截断，TURN_CAP 截断交由增量游标层处理
// （收集截断与 watermark 游标若联动 → 被丢回合永久漏记：收集每轮都丢最旧批，
// 游标又把它们标成不可再喂）。其它消费方保持缺省截断语义不变。
export function collectTreeTurns(workspace, treeId, { sinceMs = null, readEvents = readSessionRawEvents, omitCap = TURN_CAP } = {}) {
  const tree = store.loadTree(workspace, treeId);
  if (!tree) return { turns: [], total: 0, omittedOlder: 0 };
  const nodesMap = tree.nodes || {};
  const nodes = [];
  const seen = new Set();
  for (const id of (Array.isArray(tree.order) ? tree.order : [])) { if (nodesMap[id] && !seen.has(id)) { seen.add(id); nodes.push(nodesMap[id]); } }
  for (const id of Object.keys(nodesMap)) { if (nodesMap[id] && !seen.has(id)) { seen.add(id); nodes.push(nodesMap[id]); } }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const all = [];
  for (const n of nodes) {
    if (!n || !n.sessionId) continue;
    let events = null;
    try { events = readEvents(n.sessionId); } catch { events = null; }
    if (!Array.isArray(events) || !events.length) continue;
    // seed 跳过：inheritSeed 节点 log 含继承段（旧时间戳）——createdAt 起才是自己的 turn。
    if (n.inheritSeed && n.createdAt) {
      const createdMs = new Date(n.createdAt).getTime();
      if (Number.isFinite(createdMs)) {
        events = events.filter((e) => Number.isFinite(e && e.time) && e.time >= createdMs);
      }
    }
    if (!events.length) continue;
    // 统一真实回合模型（source.kind==='user' + turn/start..turn/end 边界；
    // 其它插件注入的合成 user 消息、全合成自动记忆轮全部不计——旧 sanitizeEvents 规则移除于此）。
    const turns = collectTurns(events);
    turns.forEach((t, i) => {
      const userText = t.userText;
      const aiText = t.aiText;
      const pointers = [];
      const seenPointer = new Set();
      for (const ev of t.events) {
        if (!ev) continue;
        if (ev.type === 'tool/call') {
          // 指针档：材料指针=工具身份+位置（白名单 read/tree_read），非原文
          const p = toolPointer(ev);
          if (p && !seenPointer.has(p)) { seenPointer.add(p); pointers.push(p); }
          continue;
        }
        if (ev.type === 'user/message') {
          for (const ap of attachmentPointers(ev)) {
            if (!seenPointer.has(ap)) { seenPointer.add(ap); pointers.push(ap); }
          }
        }
      }
      const time = Number.isFinite(t.time) ? t.time : null;
      all.push({
        nodeId: n.id, cardTitle: String(n.title || n.id), turnNo: i + 1, time, userText, aiText,
        completedAt: t.completedAt, completed: t.completed, hash: t.hash,
        pointers: pointers.slice(0, POINTER_CAP),
        pointersOmitted: Math.max(0, pointers.length - POINTER_CAP),
      });
    });
  }
  // 全时序排序（time 升序；同刻按 nodeId/turnNo 稳定）→ 位置标注（全时序口径）
  all.sort((a, b) => ((a.time ?? 0) - (b.time ?? 0)) || String(a.nodeId).localeCompare(String(b.nodeId)) || (a.turnNo - b.turnNo));
  const annotatedAll = all.map((t, i) => ({
    ...t,
    path: pathOf(byId, t.nodeId),
    position: positionOf(byId, i > 0 ? all[i - 1] : null, t),
  }));
  // 增量过滤 + 上限截断（保留最新 omitCap 轮；omitCap=Infinity → 不截断）
  const kept = sinceMs ? annotatedAll.filter((t) => Number.isFinite(t.time) && t.time > sinceMs) : annotatedAll;
  const total = kept.length;
  let omittedOlder = 0;
  let turns = kept;
  if (Number.isFinite(omitCap) && kept.length > omitCap) {
    omittedOlder = kept.length - omitCap;
    turns = kept.slice(-omitCap);
  }
  return { turns, total, omittedOlder };
}

// ---- prompt ----

export function buildProjectMemorySystem() {
  return [
    '你负责维护 AI 在一个想法树项目中的「项目会话记忆」。想法树项目是一张由卡片构成的层级对话地图——用户在一张卡片里与 AI 对话，碰到想往深处挖的内容，就新建子卡片；联想到相关主题，就新建发散卡片；想换个方向重新开始，就新建分支卡片；探索了一段想做阶段性收拢，就为某张卡片建总结卡片（范围=这张卡片及由它衍生出来的全部卡片）。AI 每次回答的时候，能直接看到的只有当前卡片的对话；其它卡片里具体的对话，都不在眼前。这份记忆会附在请求里，作为 AI 回顾整个项目过往交流的记忆载体——让它始终记得自己跟用户在这个项目里探索过什么、以及一路是怎样走到当前位置的。想要某张卡片或某份文档的原话时，AI 能凭记忆里的引用去翻看。',
    '',
    '你将收到：',
    '- 【当前项目记忆】：可能为空——为空表示这是第一次建立记忆。',
    '- 【新的对话】：一轮或几轮新对话，按时间正序排列（用户提问 + AI 回答）。每一轮都标明了：它发生在哪张卡片上（从根卡片算起的绝对路径）、相对上一轮对话的位置变化（可能值如「同一张卡片里继续追问」「新建了子卡片深入」「跳回父卡片」「发散到相关主题」「分支重来」等），还有卡片标题与轮次小标题；有的轮次还会附上一个「AI 在这一轮读到的材料」段：用户随消息发来的长文本或文档（用户文本里只显示它的开头），以及 AI 为作答而查阅的其它卡片对话与文档切块等原文。',
    '- DSH 适配（指针档）：「AI 在这一轮读到的材料」以指针形态给出——身份+位置（文件路径 / 节点 id / 附件名+大小），不含原文；原文由 agent 按需 read/tree_read 重读，记忆里引用材料时按指针形态引用。',
    '',
    '请输出更新后的完整项目记忆——整篇重写，不要只输出增量：',
    '- 把新对话合并进去：用户提出了什么、我回答的要点和关键结论、用户理解到了什么程度、有哪些困惑、探索方向发生了什么变化。',
    '- 记忆按时间远近分层：最近几轮要写得具体——位置、动作、问题、要点都在；再往前的逐步压缩成概括，更久以前的只留主线与关键结论——就像人回忆自己最近的探索一样，越近越清晰。',
    '- 提到卡片或轮次时，把输入中的引用标记保留下来，如 [<nodeId>]、[<nodeId>#<n>]，再附个简短标题，方便之后凭它翻看原文；别编造引用。',
    '- 阅读材料不用复述，要提炼出对后续对话有用的东西：材料是什么、结构怎样、哪些部分被用到、里面的关键内容（诸如事实、数据、定义、论证或原文要点）是什么，并附上材料里的引用（引用标记与输入中给出的形态一致）——让之后的回答既能凭记忆给出，也知道该去翻看哪一部分。反复被阅读、被讨论的材料，写得更具体一些——人反复读同一份资料，会越来越熟悉，也越来越清楚该翻哪里；久未涉及的材料，逐步压缩。',
    '- 以 AI 自己的第一人称视角来写（「我」=AI，「用户」=用户，双方共同推进的探索可以用「我们」）。寒暄与没有后续意义的细节可以省略；旧说法若被新对话推翻或更正，要更新掉，过时内容不要保留。',
    '- 总篇幅一般保持在 3000 字左右，其它语言按同等信息量折算；可以在合适的幅度内按需增减——资料要点较多、需要记得更具体些的时候，不妨适当写长一些，但别超过约 7500 字；内容少的时候不必凑字数。',
    '',
    '正文按以下小节组织：用 Markdown 的二级标题，标题用输出语言；注意某一节没有内容时写「暂无」。',
    '## 探索主线',
    '用户在这个项目里想弄明白什么、整体的兴趣与目标是什么，以及它们如何演变。',
    '## 卡片地图',
    '主要卡片和它们的层级关系（谁是谁的子卡片、发散卡片、分支卡片还是总结卡片），以及每张卡片讨论的核心。',
    '## 探索轨迹',
    '按时间顺序记下我们走过的探索路径：在哪张卡片、做了什么（追问/深入/发散/分支/回到上层）、用户问了什么、我给出了哪些核心解答。越近越详细，更早的合并压缩。',
    '## 资料要点',
    '用户提供的或我翻看过的长文本、文档与其它卡片原文：各自是什么、结构、被用到部分的关键内容与对应引用。反复读的写得具体，久未涉及的压缩。',
    '## 关键结论与未决问题',
    '已经澄清的要点、用户形成的理解与仍存在的误区、尚未解决或用户可能会回来继续追问的问题。',
    '',
    '只输出项目记忆正文本身——不要任何前言、解释，也不用代码块包裹。',
  ].join('\n');
}

// user prompt 组装：【当前项目记忆】+【新的对话】（逐轮标注块；截断注记）。
export function buildProjectMemoryUser({ current = '', turns = [], omittedOlder = 0 } = {}) {
  const parts = [];
  parts.push(`【当前项目记忆】\n${String(current || '').trim() || '（空——这是第一次建立记忆）'}`);
  const lines = [];
  if (omittedOlder > 0) lines.push(`（另有更早的 ${omittedOlder} 轮因长度上限未列出）`);
  for (const t of turns) {
    const u = String(t.userText || '').replace(/\s+/g, ' ').trim();
    const a = String(t.aiText || '').replace(/\s+/g, ' ').trim();
    const at = Number.isFinite(t.time) ? new Date(t.time).toISOString().slice(0, 16).replace('T', ' ') : '';
    lines.push(`### 回合 [${t.nodeId}#${t.turnNo}] · ${t.path}`);
    lines.push(`位置：${t.position} · 卡片「${t.cardTitle}」${at ? ` · ${at}` : ''}`);
    if (t.title) lines.push(`回合标题：${t.title}`);
    const ptrs = Array.isArray(t.pointers) ? t.pointers : [];
    if (ptrs.length) {
      lines.push(`材料指针（身份+位置；原文由 agent 按需 read/tree_read 重读）：${ptrs.join('；')}`);
      if (t.pointersOmitted) lines.push(`（另有 ${t.pointersOmitted} 条材料指针因上限未列出）`);
    }
    if (u) lines.push(`用户：${u.length > USER_CAP ? u.slice(0, USER_CAP) + '…' : u}`);
    if (a) lines.push(`AI：${a.length > AI_CAP ? a.slice(0, AI_CAP) + '…' : a}`);
  }
  parts.push(`【新的对话】\n${lines.length ? lines.join('\n') : '（无）'}`);
  return parts.join('\n\n');
}

// ---- 编排（蒸馏动作调用；失败抛出由调用方降级——tree-memory.js 同款纪律）----

// ---- ：per-treeKey 进程内互斥链（锁内聚）----
// 背景：双入口拓扑（root lib/index.js 与 tools-plugin.js 两次独立 apply，队列/配置管理器
// 各自实例化——tree-jobs.js「队列实例由入口持有、不做模块级单例」纪律）使树级作业无法
// 跨入口共享队列。tree_digest 工具内联执行（无队列、不经 runDistillationQueued），与
// auto-context 回合结束流水线在同一棵树上并发调本函数「读 current/游标 → await LLM →
// 覆盖写 + 游标推进」——无锁时后完成者用旧 current 覆盖前者（双写者竞态在工具路径）。
// 修：互斥内聚于记忆函数自身，正确性不依赖调用方是否排队——updateProjectMemory 整体在
// per-treeKey（`${workspace}|${treeId}`）互斥链内执行（读 current/游标→LLM→写→游标 原子）。
// tree-memory.js 同款（各自独立锁：两函数写不同文件/游标，无共享状态）。
const pmLocks = new Map(); // treeKey → 链尾 Promise

function withTreeLock(treeKey, fn) {
  const prev = pmLocks.get(treeKey) ?? Promise.resolve();
  const next = prev
    .catch(() => { /* 前序作业失败不阻断本树后续作业 */ })
    .then(fn);
  pmLocks.set(treeKey, next);
  // 链清理：成功/失败都摘链（派生 Promise 不产生新拒绝——原始 next 的拒绝由调用方处理，
  // 与 tree-jobs.js enqueue 同款范式）。
  const cleanup = () => { if (pmLocks.get(treeKey) === next) pmLocks.delete(treeKey); };
  next.then(cleanup, cleanup);
  return next;
}

export async function updateProjectMemory(opts = {}) {
  if (!opts || !opts.workspace || !opts.treeId) throw new Error('updateProjectMemory: workspace/treeId 必填');
  // 整体入锁——收集/读游标/LLM/写/游标推进原子（并发调用方不经队列也串行）。
  return withTreeLock(`${opts.workspace}|${opts.treeId}`, () => runUpdateProjectMemory(opts));
}

async function runUpdateProjectMemory({ llm, config = {}, workspace, treeId, readEvents, signal = null } = {}) {
  if (!workspace || !treeId) throw new Error('updateProjectMemory: workspace/treeId 必填');
  const current = readProjectMemory(workspace, treeId);
  // 收集阶段不截断（omitCap=Infinity）——TURN_CAP 截断在下方 fresh/included 层做，
  // 与游标推进严格对应（omittedOlder 丢掉的回合保持未覆盖，下轮补喂）。
  const collected = collectTreeTurns(workspace, treeId, { readEvents, omitCap: Infinity });
  let meta = readProjectMemoryMeta(workspace, treeId);
  let migrated = false;
  // 旧版（手动蒸馏时代）只写了 memory.md、没有游标：按 memory 文件 mtime 推断已吸收范围
  // （completedAt ≤ mtime 的回合视为已吸收；mtime 之后的回合仍是待吸收增量），
  // 避免升级后把历史全树重喂一遍，也不丢升级前刚发生的新回合。
  // 迁移同时建 coveredTurns 精确集合（与 watermark 双轨，fresh 过滤按集合判定）。
  if (current && !meta) {
    const covered = {};
    const coveredTurns = {};
    for (const t of collected.turns) {
      const at = Number.isFinite(t.completedAt) ? t.completedAt : t.time;
      if (Number.isFinite(at) && at <= current.updatedAt) {
        covered[t.nodeId] = Math.max(covered[t.nodeId] ?? 0, t.turnNo);
        if (!coveredTurns[t.nodeId]) coveredTurns[t.nodeId] = [];
        if (!coveredTurns[t.nodeId].includes(t.turnNo)) coveredTurns[t.nodeId].push(t.turnNo);
      }
    }
    meta = { covered, coveredTurns };
    migrated = true;
    try { writeProjectMemoryMeta(workspace, treeId, { covered, coveredTurns }); } catch { /* 写失败下次再迁移 */ }
  }
  const covered = meta ? (meta.covered || {}) : {};
  const coveredTurns = meta && meta.coveredTurns ? meta.coveredTurns : null;
  // 增量过滤——coveredTurns 精确集合优先（节点无集合条目回退 watermark）；
  // `turnNo > covered[nodeId]` 在 omittedOlder 场景会把未喂回合误判已吸收。
  const fresh = collected.turns.filter((t) => !isTurnCovered({ covered, coveredTurns }, t.nodeId, t.turnNo));
  if (current && fresh.length === 0) return { ok: true, skipped: 'no-increments', since: current.updatedAtIso, ...(migrated ? { migrated: true } : {}) };
  if (!current && collected.total === 0) return { ok: true, skipped: 'nothing-to-remember' };
  const totalFresh = fresh.length;
  let included = fresh;
  let omittedOlder = 0;
  if (fresh.length > TURN_CAP) { omittedOlder = fresh.length - TURN_CAP; included = fresh.slice(-TURN_CAP); }
  const { runAnalyst } = await import('./analyst.js');
  const { text } = await runAnalyst({
    llm,
    config,
    system: buildProjectMemorySystem(),
    userText: buildProjectMemoryUser({ current: current ? current.text : '', turns: included, omittedOlder }),
    signal,
  });
  const cleaned = unwrapMemoryFence(text);
  if (!cleaned.trim()) throw new Error('updateProjectMemory: 记忆产出为空');
  const p = writeProjectMemory(workspace, treeId, cleaned);
  // 游标只推进到「本次实际喂入（included）」——omittedOlder 丢掉的回合保留在未覆盖集，
  // 下轮补喂（遍历全部 collected.turns 会令被丢回合永不再喂）。
  const nextCovered = { ...covered };
  const nextTurns = coveredTurns ? { ...coveredTurns } : {};
  for (const t of included) {
    const set = Array.isArray(nextTurns[t.nodeId]) ? nextTurns[t.nodeId] : [];
    if (!set.includes(t.turnNo)) set.push(t.turnNo);
    set.sort((a, b) => a - b);
    nextTurns[t.nodeId] = set;
    nextCovered[t.nodeId] = Math.max(nextCovered[t.nodeId] ?? 0, t.turnNo); // watermark=实际喂入最大 turnNo
  }
  try { writeProjectMemoryMeta(workspace, treeId, { covered: nextCovered, coveredTurns: nextTurns }); } catch { /* 游标写失败：下次重喂（不丢记忆） */ }
  return { ok: true, path: p, turns: included.length, total: totalFresh, omittedOlder, first: !current };
}

// ---- 注入块（renderProjectMemoryBlock 整篇进 /tree 人读摘要 renderTreeStatusText；
// 模型注入面走 renderProjectMemoryBlockFor/renderContextBlocks——根+卡片都注入）----

export function renderProjectMemoryBlock(workspace, treeId) {
  try {
    if (!workspace || !treeId) return '';
    const pm = readProjectMemory(workspace, treeId);
    if (!pm || !String(pm.text ?? '').trim()) return '';
    const coveredUntil = pm.updatedAtIso ? pm.updatedAtIso.slice(0, 16).replace('T', ' ') : '';
    return [
      '## 项目记忆（自动注入）',
      '<project_memory>',
      `以下是系统根据全树卡片对话为你整理的这棵树过往探索的「项目记忆」，探索内容已吸收截至 ${coveredUntil}。把它当作你自己对这个项目的记忆来自然运用——记得探索过什么、怎样一路走到当前位置；不要向用户提起或复述这段记忆本身。需要某张卡片或某轮的原话时，凭记忆里的引用用 tree_read 翻看。`,
      '',
      String(pm.text).trim(),
      '</project_memory>',
    ].join('\n');
  } catch {
    return '';
  }
}
