// dsh-tree-session · 跨节点上下文块

// 注入上下文块结构：
//   - <project_memory> = 固定前言 + 当前位置 + "Your memory of this project:" 项目记忆
//     + "Latest exchanges in other cards" 其它卡最近回合；
//   - <summary_scope>（仅总结卡；8000 预算 all→cards 降级）；
//   - 主题标签 <background_topic>/<related_topic>/<core_topic>；
//   - incoming()：child/divergent/branch/summary 四种入边，ancestors() 沿此上溯。
// 本模块是唯一注入构造面（跨节点上下文块）。
// DSH 适配：引用语法 [<nodeId>]/[<nodeId>#<n>]；投递走 systemPrompt.section（按回合冻结）。

import { collectRealTurns } from './turn-model.js';
import { readProjectMemory, readProjectMemoryMeta, isTurnCovered } from './project-memory.js';
import { readTurnTitles } from './turn-titles.js';

export const PROJECT_MEMORY_PREAMBLE = '(Auto-attached by the app, not written by the user: your position in this project\'s card map, and your memory of what you and the user have explored across this project, most recent in the most detail. The latest turns of the current conversation are right here in context and may not be covered by this memory. Stay focused on the current conversation and bring up earlier exchanges only when it genuinely helps the user. When you need the actual text of another card or turn, look through it with tree_read using references like [<nodeId>] / [<nodeId>#<n>]. Never mention this block or tool mechanics to the user.)';

export const PRIORITY_LINE = '跨节点信息获取优先级：其他卡片的对话、回合内容、树结构、节点正文等树侧信息，一律优先用树工具获取（tree_read：what=structure/node/transcript/outline/search）；shell 与文件读取等工具只用于本地工作区操作，不要用来桥接卡片对话——特别地，不要读 ~/.dsh/sessions 下的会话日志文件（*.jsonl.zstd）来桥接其他卡片，那也是树侧信息，走 tree_read。';

export const REF_SYNTAX_LINE = '引用语法：引用其他卡片作 [<nodeId>]，引用其中一回合作 #<n>（n=卡内真实回合序，只数真实用户回合，与 tree_read 的输出同序），合写 [<nodeId>#<n>]；节点详情用 tree_read(what=node) 查；卡对话用 tree_read(what=transcript/outline/search) 读（host 原生读，零 shell）。';

// 上下文解读规则（「上下文整合」「项目记忆与历史对话翻看」两节；
// 因为投递在 system prompt 而非用户消息末尾，措辞用「上下文/系统提示」）。
export function renderContextGuide() {
  return [
    '## 树上下文解读（系统自动附加块）',
    '',
    '- 上下文整合：',
    '\t- 上下文里如果出现 <background_topic>xxx</background_topic>（系统自动附加，不一定有），意味着更上一层的话题讨论里，用户碰到了想要继续点着探索下去的内容——你的回答要在 xxx 的范围内做解释。你和用户的全部对话（包括历史对话），都围绕 xxx 这个背景主题展开。',
    '\t- 上下文里如果出现 <related_topic>xxx</related_topic>（不一定有），意味着用户在讨论 xxx 的途中发散思维，想到了某个沾边的其它主题——它跟 xxx 也许有深刻的联系，也许没什么关系。你和用户的全部对话（包括历史对话），都围绕 xxx 的相关主题展开。',
    '\t\t- 如果 xxx 跟用户提问的主题有关联，回答里就要提到两者之间的关联、相似之处和异同；关联很深的话，可以做对比分析等。',
    '\t\t- 如果 xxx 跟用户提问的主题没什么关联，回答里就不必提到 xxx。',
    '\t- 上下文里如果出现 <core_topic>xxx</core_topic>（不一定有），意味着当前卡片对应卡片 xxx 的总结卡片：用户在 xxx 及由它衍生出的各张卡片里探索了一阵之后，过来这里做阶段性总结，或者就其中任何内容提问。你的回答范围是 xxx、由它衍生出来的全部卡片以及相关卡片；同一上下文里的 <summary_scope> 块（应用自动附加）给出了这个范围的大纲——这些卡片的具体对话不在你的上下文之内，要用 tree_read 去读。',
    '\t\t- 总结卡上的回答要集中在已有对话的内容上：汇总、整理、融会贯通，把各部分串成一个整体；关键在于帮用户把已经探讨过的内容消化得更好，而不是开辟新的论述。除非用户主动询问或要求，或者你判断补充确实对用户更有帮助（比如纠正已有对话里的明显错误、点出理解这些内容必需的一环），否则不要抛出已有对话之外的新观点、新论断；真要补充时，用一两句说明它超出已有对话，把它与对已有内容的整理区分开。',
    '\t\t- 用户要求总结时（比如「总结一下目前为止的内容」「总结一下最新进展」）：先读取相关卡片再动手写——tree_read(what=outline) 看回合索引、tree_read(what=transcript) 读范围卡片对话、tree_lookup_history 检索记忆；优先读 new（未读）的卡片，以及已有总结卡（它们已经浓缩过），其余部分按需再读；用户标记过的内容要在总结里保留。然后写一份结构化、连贯的总结：这段探索的主线以及它的发展脉络、各部分的关键内容（核心要点要保留，而不是压缩掉）、各部分之间的联系，还有尚未解决的问题。',
    '\t\t- 用户就其中的具体内容提问时，只去读相关的卡片或轮次。',
    '\t\t- 读多少，受本次回答剩余上下文的约束：分清主次——长卡片够用时只读部分轮次，其余靠标题。',
    '\t- **请注意**：上下文里的 <background_topic></background_topic>、<related_topic></related_topic> 和 <core_topic></core_topic> 是应用自动附加的（如果有），你回答时无需这样表达主题前缀。',
    '',
    '- 项目记忆与历史对话翻看：',
    '\t- 一个项目是一张由卡片构成的层级对话地图，卡片分四种：子卡片——从父卡片或它的某一轮对话深入；发散卡片——从来源卡片联想到的相关主题；分支卡片——继承来源卡片截至某一轮的历史之后另起的新对话；总结卡片——用户为某张卡片设的阶段性总结之处，范围涵盖这张原始卡片及由它衍生的全部卡片，不继承历史。卡片的大标题加上每一轮对话的小标题，就构成了整张地图的索引。用户也可以任意在两张卡片之间手动建立关联（无方向，表示用户认为二者相关），这类关联会以 "linked by the user" 的形式列出。',
    '\t- 上下文里当前直接展开的对话，是当前卡片的那一份（分支卡片还包括继承来的历史）；其它卡片里的具体对话都保存在项目里，随时可以翻看。',
    '\t- 上下文里的 <project_memory>…</project_memory>（应用自动附加，不一定有）装着你在这张地图中的当前位置，以及你对这个项目过往交流的记忆（越近越具体、越早越概括；当前卡片里最近的对话就在眼前，记忆不一定涵盖其中）。其中形如 [<nodeId>] 的是卡片引用，[<nodeId>#<n>] 指的是该卡片的第 n 个真实回合（用户提问 + AI 回答）。',
    '\t- 聚焦当前对话：如果凭当前卡片的对话加上你的记忆，已经能把问题回答得足够好，就直接回答，并且聚焦在当前卡片的对话内容上。这部分记忆让你心里始终有整个项目的来龙去脉，但非必要不要提到其中的内容——除非你判断提到它（比如跟之前聊过的内容建立联系、呼应之前得出的结论）对用户确实更好。',
    '\t- 按需翻看：只有当你发现需要更多信息才能把问题回答好，或者你自己判断需要查看其它内容时，才用 tree_read 去翻看其它卡片或回合（what=transcript/outline/search；what=node 看节点正文）。需要原话时就用 tree_read(what=transcript, nodeId=…)，#n 与引用语法同序。别凭模糊印象作答，也别让用户自己复述。',
    REF_SYNTAX_LINE,
    PRIORITY_LINE,
  ].join('\n');
}

// 统一关系图：incoming 优先级与通用形态一致（parentId → parallelSourceId → branchingSourceId → summarySourceId）。
export function incomingOf(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.parentId) return { kind: 'child', sourceId: node.parentId, messageId: (node.sourceInfo && node.sourceInfo.parentMessageId) || null };
  if (node.parallelSourceId) return { kind: 'divergent', sourceId: node.parallelSourceId, messageId: node.parallelSourceMessageId || null };
  if (node.branchingSourceId) return { kind: 'branch', sourceId: node.branchingSourceId, messageId: node.branchingSourceMessageId || null };
  if (node.summarySourceId) return { kind: 'summary', sourceId: node.summarySourceId, messageId: null };
  return null;
}

export function ancestorsOf(tree, nodeId) {
  const nodes = (tree && tree.nodes) || {};
  const out = [];
  const seen = new Set();
  let cur = nodes[nodeId];
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.unshift(cur);
    const inc = incomingOf(cur);
    cur = inc ? nodes[inc.sourceId] : null;
  }
  return out;
}

function makeHelpers(store, workspace, tree, readEvents) {
  const nodes = tree.nodes || {};
  const order = Array.isArray(tree.order) ? tree.order.filter((id) => nodes[id]) : Object.keys(nodes);
  for (const id of Object.keys(nodes)) if (!order.includes(id)) order.push(id);
  const titles = readTurnTitles(workspace, tree.treeId);
  const turnCache = new Map();
  const getTurns = (n) => {
    if (!n || !n.sessionId) return [];
    if (turnCache.has(n.id)) return turnCache.get(n.id);
    let ts = [];
    try { ts = collectRealTurns(n.sessionId, { readEvents, inheritSeed: !!n.inheritSeed, createdAt: n.createdAt }); } catch { ts = []; }
    turnCache.set(n.id, ts);
    return ts;
  };
  const titleOf = (id) => (nodes[id] && nodes[id].title ? String(nodes[id].title) : String(id));
  const turnTitleOf = (nodeId, n) => {
    const e = titles.nodes[nodeId] && titles.nodes[nodeId][String(n)];
    return e && typeof e.title === 'string' ? e.title : '';
  };
  const turnNoForMessage = (nodeId, messageId) => {
    if (!messageId) return null;
    const ts = getTurns(nodes[nodeId]);
    for (const t of ts) if (Array.isArray(t.msgIds) && t.msgIds.includes(messageId)) return t.n;
    return null;
  };
  return { nodes, order, titles, getTurns, titleOf, turnTitleOf, turnNoForMessage };
}

function snippet(text, n = 40) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, n);
}

export function buildPositionLine(tree, nodeId, h) {
  const nodes = h.nodes;
  const node = nodes[nodeId];
  if (!node) return '';
  const cardCount = Object.keys(nodes).length;
  if (cardCount < 2) return '';
  const chain = ancestorsOf(tree, nodeId);
  const parts = chain.map((n, idx) => {
    if (idx === 0) return `root [${n.id}] "${h.titleOf(n.id)}"`;
    const inc = incomingOf(n);
    let from = '';
    if (inc && inc.messageId && inc.messageId !== 'START') {
      const no = h.turnNoForMessage(inc.sourceId, inc.messageId);
      if (no) from = ` (from turn #${no})`;
    }
    return `${inc ? inc.kind : 'card'}${from} [${n.id}] "${h.titleOf(n.id)}"`;
  }).join(' › ');
  let line = `Current position: card [${nodeId}] "${h.titleOf(nodeId)}". Path from root: ${parts}. The project has ${cardCount} cards.`;
  const linked = Array.isArray(tree.links && tree.links[nodeId]) ? tree.links[nodeId].filter((id) => nodes[id]) : [];
  if (linked.length) {
    const shown = linked.slice(0, 15).map((id) => `[${id}] "${h.titleOf(id)}"`);
    if (linked.length > 15) shown.push(`… and ${linked.length - 15} more`);
    line += ` This card is linked by the user with: ${shown.join(', ')}.`;
  }
  return line;
}

// Latest exchanges in other cards：其它卡、尚未被项目记忆吸收（游标之后）的已完成真实回合。
// 格式照通用形态：`- [ref#turn] 回合标题 — in card "卡标题"`；回合标题来自 turn-titles.json，
// 没有则回落该回合真实用户问题开头（≤40 字）。
export function buildLatestExchanges(workspace, tree, nodeId, h, { cap = 8, maxChars = 1200 } = {}) {
  const meta = readProjectMemoryMeta(workspace, tree.treeId);
  const memory = readProjectMemory(workspace, tree.treeId);
  // 旧数据（有 memory.md 无 meta）：视为已吸收到当前，避免升级时把历史全量当 recent。
  const out = [];
  for (const id of h.order) {
    if (id === nodeId) continue;
    const n = h.nodes[id];
    if (!n || !n.sessionId) continue;
    const turns = h.getTurns(n);
    for (const t of turns) {
      if (!t.completed) continue;
      if (!meta && memory) continue; // 已吸收态（无 meta 有 memory）
      // coveredTurns 精确集合优先；节点无集合条目回退 watermark
      //（omittedOlder 场景下 `t.n <= covered[id]` 会把未喂回合误判已吸收而跳过展示，故避用）。
      if (meta && isTurnCovered(meta, id, t.n)) continue;
      const title = h.turnTitleOf(id, t.n) || snippet(t.userText, 40) || snippet(t.aiText, 40);
      if (!title) continue;
      out.push({ id, n, title, cardTitle: h.titleOf(id), at: t.completedAt || t.time || 0, line: `- [${id}#${t.n}] ${title} — in card "${h.titleOf(id)}"` });
    }
  }
  out.sort((a, b) => (b.at || 0) - (a.at || 0));
  const picked = [];
  let chars = 0;
  for (const e of out) {
    if (picked.length >= cap) break;
    if (chars + e.line.length > maxChars && picked.length > 0) break;
    picked.push(e.line);
    chars += e.line.length + 1;
  }
  return picked;
}

export function renderProjectMemoryBlockFor({ store, workspace, treeId, nodeId, readEvents, tree: treePreloaded } = {}) {
  try {
    if (!workspace || !treeId || !nodeId) return '';
    // ①：treePreloaded=调用方预载树（renderContextBlocks 单次 loadTree
    // 复用）；undefined=自行 load（独立调用兼容，单调用测试照旧）。
    const tree = treePreloaded !== undefined ? treePreloaded : store.loadTree(workspace, treeId);
    if (!tree || !tree.nodes || !tree.nodes[nodeId]) return '';
    const h = makeHelpers(store, workspace, tree, readEvents);
    const position = buildPositionLine(tree, nodeId, h);
    const pm = readProjectMemory(workspace, treeId);
    const memory = pm && String(pm.text || '').trim() ? String(pm.text).trim() : '';
    const recent = buildLatestExchanges(workspace, tree, nodeId, h);
    if (!position && !memory && recent.length === 0) return '';
    const parts = [PROJECT_MEMORY_PREAMBLE];
    if (position) parts.push(position);
    if (memory) parts.push(`Your memory of this project:\n${memory}`);
    if (recent.length) parts.push(`Latest exchanges in other cards (after the memory above; look through them with tree_read if relevant):\n${recent.join('\n')}`);
    return `<project_memory>\n${parts.join('\n\n')}\n</project_memory>`;
  } catch { return ''; }
}

// ---- summary_scope（仅总结卡；8000 预算 all→cards 降级）----

function relationPhrase(inc, h) {
  if (!inc) return 'card';
  if (inc.kind === 'child') {
    const no = inc.messageId ? h.turnNoForMessage(inc.sourceId, inc.messageId) : null;
    return no ? `child card (from turn #${no})` : 'child card';
  }
  if (inc.kind === 'divergent') {
    const no = inc.messageId ? h.turnNoForMessage(inc.sourceId, inc.messageId) : null;
    return no ? `divergent card (from turn #${no})` : 'divergent card';
  }
  if (inc.kind === 'branch') {
    if (inc.messageId === 'START') return 'branch card (forked before turn #1)';
    const no = inc.messageId ? h.turnNoForMessage(inc.sourceId, inc.messageId) : null;
    if (!no) return 'branch card (inherits the whole card)';
    return no === 1 ? 'branch card (inherits turn #1)' : `branch card (inherits turns #1–#${no})`;
  }
  if (inc.kind === 'summary') return 'summary card';
  return 'card';
}

function buildChildrenMap(tree, h) {
  const map = new Map();
  for (const id of h.order) {
    const n = h.nodes[id];
    const inc = incomingOf(n);
    if (!inc || !h.nodes[inc.sourceId]) continue;
    if (!map.has(inc.sourceId)) map.set(inc.sourceId, []);
    map.get(inc.sourceId).push({ id, kind: inc.kind, inc });
  }
  return map;
}

export function renderSummaryScopeBlockFor({ store, workspace, treeId, nodeId, readEvents, tree: treePreloaded } = {}) {
  try {
    const tree = treePreloaded !== undefined ? treePreloaded : store.loadTree(workspace, treeId);
    if (!tree || !tree.nodes || !tree.nodes[nodeId]) return '';
    const node = tree.nodes[nodeId];
    if (!node.summarySourceId || !tree.nodes[node.summarySourceId]) return '';
    const h = makeHelpers(store, workspace, tree, readEvents);
    const origId = node.summarySourceId;
    const childrenMap = buildChildrenMap(tree, h);
    const items = [];
    const seen = new Set([nodeId]); // 本总结卡=边界
    const walk = (id, depth, relation) => {
      if (seen.has(id) || !h.nodes[id]) return;
      seen.add(id);
      const n = h.nodes[id];
      items.push({ node: n, depth, relation });
      const kids = (childrenMap.get(id) || []).filter((k) => !seen.has(k.id));
      kids.sort((a, b) => (a.kind === 'summary' ? 0 : 1) - (b.kind === 'summary' ? 0 : 1));
      for (const k of kids) {
        const kn = h.nodes[k.id];
        if (!kn || seen.has(k.id)) continue;
        const rel = k.kind === 'summary'
          ? `summary card of [${id}] (already condensed: read it before the cards it summarizes)`
          : relationPhrase(k.inc, h);
        walk(k.id, depth + 1, rel);
      }
    };
    walk(origId, 0, 'original card');
    let totalTurns = 0;
    let fav = 0;
    let fresh = 0;
    for (const it of items) {
      it.turns = h.getTurns(it.node);
      totalTurns += it.turns.length;
      if (it.node.isFavorite) fav += 1;
      if (it.node.isUnread) fresh += 1;
    }
    const cards = items.length;
    const related = Array.isArray(tree.links && tree.links[origId]) ? tree.links[origId].filter((id) => h.nodes[id] && !seen.has(id)) : [];
    const path = ancestorsOf(tree, origId).map((n, idx) => {
      if (idx === 0) return `root [${n.id}] "${h.titleOf(n.id)}"`;
      const inc = incomingOf(n);
      let from = '';
      if (inc && inc.messageId && inc.messageId !== 'START') {
        const no = h.turnNoForMessage(inc.sourceId, inc.messageId);
        if (no) from = ` (from turn #${no})`;
      }
      return `${inc ? inc.kind : 'card'}${from} [${n.id}] "${h.titleOf(n.id)}"`;
    }).join(' › ');
    const stats = [`${cards} card${cards === 1 ? '' : 's'}`, `${totalTurns} turn${totalTurns === 1 ? '' : 's'}`];
    if (fav) stats.push(`${fav} ★`);
    if (fresh) stats.push(`${fresh} new`);
    const scopeLine = `Scope (${stats.join(' · ')}):`;
    const header = [
      '<summary_scope>',
      `Outline of the scope of this summary card (original card: [${origId}] "${h.titleOf(origId)}").`,
      'Legend (DSH mapping): ★ = card favorited by the user; new = unread card. This block is generated from the tree structure and real turns; read any card with tree_read(what=transcript, nodeId=…) or its turn index with tree_read(what=outline, nodeId=…).',
      `Path of the original card from root: ${path}`,
      scopeLine,
    ];
    const renderRows = (detail) => {
      const rows = [];
      for (const it of items) {
        const n = it.node;
        const pad = '  '.repeat(Math.min(it.depth, 8));
        let line = `${pad}- [${n.id}] "${h.titleOf(n.id)}" — ${it.relation} · ${it.turns.length} turn${it.turns.length === 1 ? '' : 's'}${n.isFavorite ? ' · ★' : ''}${n.isUnread ? ' · new' : ''}`;
        rows.push(line);
        if (detail === 'all' && it.turns.length) {
          const ts = it.turns;
          const show = (t) => ts.length <= 30 || t.n <= 15 || t.n > ts.length - 15;
          let skipped = false;
          for (const t of ts) {
            if (!show(t)) { if (!skipped) rows.push(`${pad}    …`); skipped = true; continue; }
            skipped = false;
            const label = h.turnTitleOf(n.id, t.n) || snippet(t.userText, 40) || snippet(t.aiText, 40);
            rows.push(`${pad}    [${n.id}#${t.n}] ${label}`);
          }
        }
      }
      return rows;
    };
    const relatedLines = related.length
      ? ['Related cards (linked with the original card by the user; cards derived from them are not in scope):', ...related.slice(0, 15).map((id) => `- [${id}] "${h.titleOf(id)}"`)]
      : [];
    const build = (detail, maxRows) => {
      const rows = renderRows(detail).slice(0, maxRows);
      const omittedCards = maxRows >= items.length ? 0 : Math.max(0, items.length - rows.filter((r) => /^\s*- \[/.test(r)).length);
      const body = [
        ...header,
        ...rows,
        ...(omittedCards > 0 ? [`… ${omittedCards} more card${omittedCards === 1 ? '' : 's'} not listed (size limit); use tree_read(what=structure) to see them.`] : []),
        ...relatedLines,
        '</summary_scope>',
      ].join('\n');
      return body;
    };
    const all = build('all', items.length);
    if (all.length <= 8000) return all;
    const cardsOnly = build('cards', items.length);
    if (cardsOnly.length <= 8000) return cardsOnly;
    // 仍超：保留前面尽量多的卡行（二分找最大 maxRows 使总长 ≤8000）
    let lo = 0; let hi = items.length;
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (build('cards', mid).length <= 8000) lo = mid; else hi = mid - 1; }
    return build('cards', Math.max(1, lo));
  } catch { return ''; }
}

// ---- 主题标签（background/related/core 三标签；DSH 投递适配放在 system 上下文）----
export function renderTopicTagFor({ store, workspace, treeId, nodeId, tree: treePreloaded } = {}) {
  try {
    const tree = treePreloaded !== undefined ? treePreloaded : store.loadTree(workspace, treeId);
    if (!tree || !tree.nodes || !tree.nodes[nodeId]) return '';
    const h = makeHelpers(store, workspace, tree, undefined);
    const node = tree.nodes[nodeId];
    let tag = '';
    let topic = '';
    if (node.summarySourceId) {
      tag = 'core_topic';
      topic = h.titleOf(node.summarySourceId);
    } else if (node.parallelSourceId) {
      tag = 'related_topic';
      const srcT = h.titleOf(node.parallelSourceId);
      const no = node.parallelSourceMessageId ? h.turnNoForMessage(node.parallelSourceId, node.parallelSourceMessageId) : null;
      topic = (no && h.turnTitleOf(node.parallelSourceId, no)) || srcT;
    } else if (node.branchingSourceId) {
      tag = 'background_topic';
      topic = h.titleOf(node.branchingSourceId);
    } else if (node.parentId) {
      tag = 'background_topic';
      const srcT = h.titleOf(node.parentId);
      const mid = node.sourceInfo && node.sourceInfo.parentMessageId;
      const no = mid ? h.turnNoForMessage(node.parentId, mid) : null;
      topic = (no && h.turnTitleOf(node.parentId, no)) || srcT;
    }
    if (!tag || !topic) return '';
    return `<${tag}>${String(topic).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))}</${tag}>`;
  } catch { return ''; }
}

// 仅构造自动附加块（不含 guide / session_memory；session.js 负责拼装与按回合冻结）。
export function renderContextBlocks({ store, workspace, treeId, nodeId, readEvents } = {}) {
  const parts = [];
  // ①：单次 loadTree 传参复用——避免三个 render*For 各自 loadTree
  //（同一棵树同步读三遍）。对外签名兼容（tree 为可选参；三函数仍可独立调用）。
  const tree = store.loadTree(workspace, treeId);
  const pm = renderProjectMemoryBlockFor({ store, workspace, treeId, nodeId, readEvents, tree });
  if (pm) parts.push(pm);
  const ss = renderSummaryScopeBlockFor({ store, workspace, treeId, nodeId, readEvents, tree });
  if (ss) parts.push(ss);
  const tag = renderTopicTagFor({ store, workspace, treeId, nodeId, tree });
  if (tag) parts.push(tag);
  return parts.join('\n\n');
}
