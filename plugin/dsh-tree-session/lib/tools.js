// dsh-tree-session · 树状会话专属工具（模式独有 toolcall）

// 四个工具（树生长全归用户 UI——建卡/写树/提炼/链接皆用户动作，AI 不写树；
// 蒸馏触发面保留）：
//   tree_read      读树结构 / 节点正文 / 产物清单 / 跨卡会话（AI 可自用）
//   tree_consult   咨询 analyst 独立推演（不建节点不留档）+ 理解检验通道
//   tree_lookup_history  meow-memory 历史记忆查询（只读，AI 可自用）
//   tree_digest    蒸馏本树（三产物；agent 可主动调用）
// 写面工具未提供（tree_branch/tree_write/tree_summarize/tree_link）——建卡/写树/提炼/链接
// 全为用户 UI 动作（树面板右键菜单/操作条/旁问入口）；store 数据面不变（api create-node/
// sideask/tree_consult 仍走 store），links 的 UI 入口（client/src/components/tree-panel.js linkCard）。

// treeId = 会话 id（一棵树 = 一个会话入口）。workspace = 会话 cwd。
// 建树=树模式会话 tree-state 注入首轮自动建立（session.js ensureRootNamed），工具面不再建树。
// 工具只返回结构化对象，由 DSH 序列化进 tool result。
// 注：各工具 treeId 解析走 ctxOf（修复：卡片会话 index 反查优先/根会话自有树/
// 树模式会话保留诞生路径）——旧版 header.id 直当 treeId 会让卡片会话静默建垃圾树。

import * as store from './store.js';
import { runAnalyst } from './analyst.js';
import { readSessionMessageEvents, readSessionMessages } from './message-io.js';
import { collectRealTurns } from './turn-model.js';
import { readTurnTitles } from './turn-titles.js';
import { buildUnderstandingCheckSystem, buildUnderstandingCheckUser, parseUnderstandingVerdict } from './understanding.js';
import { runDistillation } from './distill.js';
import { DIGEST_PERIODS } from './digest.js';

const KIND_ENUM = store.NODE_KINDS;

// 从执行上下文解析 workspace + treeId：
//   卡片会话（treeId≠sessionId）→ index 反查父树优先（旧版 header.id 直当 treeId 会让
//   卡片会话指向不存在的树，addNode→getOrCreateTree 静默建垃圾树——同族 bug 曾在
//   注入面修过、工具面漏修）；根会话自有树（treeExists(sessionId)）→ sessionId；
//   两者皆无 → sessionId 保留（兜底；建树已归注入面 ensureRootNamed，工具面不建树——
//    写工具删除）。tree_digest 不用本函数——它拒绝非树会话（蒸馏不诞生树）。
function ctxOf(exec) {
  const header = exec?.agent?.session?.header ?? {};
  const workspace = typeof header.cwd === 'string' && header.cwd.length > 0 ? header.cwd : null;
  const sessionId = typeof header.id === 'string' && header.id.length > 0 ? header.id : 'default';
  let treeId = sessionId;
  if (workspace) {
    try {
      const idx = store.resolveTreeForSession(workspace, sessionId);
      if (idx && idx !== sessionId && store.treeExists(workspace, idx)) treeId = idx; // 卡片会话 → 父树
    } catch { /* 解析失败 → 保留 sessionId（诞生路径） */ }
  }
  return { workspace, treeId };
}

function needWorkspace(workspace, tool) {
  if (!workspace) throw new Error(`${tool}: 无法确定工作区（会话无 cwd）——树工具需在有工作区的会话内调用`);
}

// 工具定义清单。index.js 遍历 ctx.tools.register 注册。
// deps={llm, config, memorySearch, resolveCurrentModel, configSource}：llm 服务供 tree_consult
// 发起独立 analyst 推演；config 为调用方传入的插件配置快照（consultProvider/consultModel/
// consultEffort/consultMaxTokens，见 lib/analyst.js）；configSource为 tools 侧 live
// 配置读函数（config 之家=root 级 tree-session 行，本行 config 空——tools-plugin 接
// getLiveTreeConfig）；memorySearch 为 tree_lookup_history 的查询解析器
// （lib/memory-lookup.js makeMemorySearchResolver；缺省时工具返回明确不可用消息，不崩）；
// resolveCurrentModel 为当前模型选择解析器（agentDefaultModel.currentSelection()，
// index.js 接线，见下 analyst 路由）。
export function buildTools(deps = {}) {
  const { llm, config = {}, memorySearch, resolveCurrentModel, configSource } = deps;
  // consult 配置优先 configSource live 读（保存后恒新鲜），缺省回落调用方 config。
  const cfgNow = () => {
    if (typeof configSource === 'function') {
      try {
        const live = configSource();
        if (live && typeof live === 'object') return live;
      } catch { /* 回落 apply config */ }
    }
    return config;
  };
  // analyst 路由优先级：
  // ① 当前模型选择（agentDefaultModel.currentSelection()——volatile、模型菜单切换即更新，
  //    与会话物化/模型菜单同源）；② 显式 config（consultProvider/consultModel，选择不可用时兜底）；
  // ③ 自动发现。
  // reasoningEffort 不随选择携带——pi-ai 档位映射不齐会打断路由，让 provider profile 默认生效。
  const consultConfig = () => {
    const cfg = cfgNow();
    try {
      if (typeof resolveCurrentModel === 'function') {
        const sel = resolveCurrentModel();
        if (sel && sel.provider && sel.model) return { ...cfg, consultProvider: sel.provider, consultModel: sel.model };
      }
    } catch { /* 选择不可用 → config/发现 */ }
    return cfg;
  };
  return [
    {
      name: 'tree_read',
      description:
        '读取树状态：what=structure（默认）返回整棵树的节点图（含活跃节点）；what=node 返回某节点正文（nodeId 缺省活跃节点）；what=artifacts 返回该树产物清单；what=transcript 返回节点真实回合全文（用户提问 + 最终回答，#n=回合引用）；what=outline 返回回合索引（#n + 回合标题或用户问题开头）；what=search 按 query 搜节点正文+会话（hits 带 [nodeId#n] 引用）。transcript/outline/search=跨卡会话读取：host 侧原生读会话，零 shell 依赖，禁命令执行也 work。引用语法：[<nodeId>] 卡、#<n> 回合（n=卡内真实回合序，只数真实用户回合）；what=node/transcript 的 nodeId 即引用里的 id。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          what: { type: 'string', enum: ['structure', 'node', 'artifacts', 'transcript', 'outline', 'search'], description: '读什么，默认 structure' },
          nodeId: { type: 'string', description: '目标节点（what=node/transcript/outline 时）；缺省活跃节点；引用语法 [<nodeId>] 里的 id 可直接传入' },
          query: { type: 'string', description: '搜索词（what=search 时必填）' },
        },
      },
      async execute(args, exec) {
        const { workspace, treeId } = ctxOf(exec);
        needWorkspace(workspace, 'tree_read');
        const what = args.what ?? 'structure';
        if (what === 'artifacts') {
          return { ok: true, what, treeId, artifacts: store.listArtifacts(workspace, treeId) };
        }
        if (what === 'node') {
          const tree = store.loadTree(workspace, treeId);
          const nodeId = args.nodeId ?? tree?.activeNodeId;
          if (!nodeId) throw new Error('tree_read: 无活跃节点');
          const nodeObj = store.getNode(workspace, treeId, nodeId);
          // 带 displayKind 返回（关系字段派生）——agent 不必从 kind 字段猜关系类型
          return { ok: true, what: 'node', nodeId, node: nodeObj ? { ...nodeObj, displayKind: store.deriveKind(nodeObj) } : null, content: store.readNodeContent(workspace, treeId, nodeId) };
        }
        // transcript/outline 读节点会话（host 原生 readSessionMessages，
        // #n=回合引用与引用语法一致）；search 跨节点正文+会话关键词搜（hits 带引用）。
        if (what === 'transcript' || what === 'outline') {
          const tree = store.loadTree(workspace, treeId);
          const nodeId = args.nodeId ?? tree?.activeNodeId;
          if (!nodeId) throw new Error('tree_read: 无活跃节点');
          const nodeObj = store.getNode(workspace, treeId, nodeId);
          const sid = nodeObj && nodeObj.sessionId;
          if (!sid) return { ok: true, what, nodeId, turns: [] };
          // 真实回合模型（其它插件注入的合成 user 消息、自动记忆轮、工具调用
          // 不再计入 #n；assistant 取每回合最终回答）。#n 与自动附加块引用同序。
          const realTurns = collectRealTurns(sid, { inheritSeed: !!nodeObj.inheritSeed, createdAt: nodeObj.createdAt });
          const titleData = readTurnTitles(workspace, treeId);
          const titleOf = (n) => {
            const e = titleData.nodes[nodeId] && titleData.nodes[nodeId][String(n)];
            return e && typeof e.title === 'string' ? e.title : '';
          };
          const turns = realTurns.map((t) => ({
            n: t.n,
            title: titleOf(t.n),
            user: t.userText,
            ai: t.aiText,
            completed: !!t.completed,
          }));
          return { ok: true, what, nodeId, turns };
        }
        if (what === 'search') {
          const q = String(args.query ?? '').trim();
          if (!q) throw new Error('tree_read: what=search 需要 query');
          const tree = store.loadTree(workspace, treeId);
          const hits = [];
          const lq = q.toLowerCase();
          // 走 store.orderedNodes（tree.order 创建序，顺序稳定）——
          // Object.entries(tree.nodes) 会让数字型 hex id 排到前面，结果顺序不稳定。
          for (const n of store.orderedNodes(tree)) {
            if (hits.length >= 20) break;
            if (!n || !n.id) continue;
            const nid = n.id;
            const md = store.readNodeContent(workspace, treeId, nid) || '';
            if (md.toLowerCase().includes(lq)) hits.push({ nodeId: nid, n: 0, role: 'node-md', snippet: md.slice(0, 80) });
            if (n.sessionId) {
              const realTurns = collectRealTurns(n.sessionId, { inheritSeed: !!n.inheritSeed, createdAt: n.createdAt });
              for (const rt of realTurns) {
                if (hits.length >= 20) break;
                for (const [role, textRaw] of [['user', rt.userText], ['assistant', rt.aiText]]) {
                  if (hits.length >= 20) break;
                  const tt = String(textRaw || '');
                  const at = tt.toLowerCase().indexOf(lq);
                  if (at > -1) hits.push({ nodeId: nid, n: rt.n, role, snippet: tt.slice(Math.max(0, at - 30), at + q.length + 50) });
                }
              }
            }
          }
          return { ok: true, what, query: q, hits };
        }
        const structure = store.treeStructure(workspace, treeId);
        if (!structure) throw new Error('tree_read: 树尚未初始化');
        return { ok: true, what: 'structure', ...structure };
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            what: { type: 'string', enum: ['structure', 'node', 'artifacts', 'transcript', 'outline', 'search'] },
            treeId: { type: 'string' },
            nodeId: { type: 'string' },
            content: { type: 'string' },
            turns: { type: 'array', items: { type: 'object', additionalProperties: true } },
            hits: { type: 'array', items: { type: 'object', additionalProperties: true } },
            query: { type: 'string' },
            artifacts: { type: 'array', items: { type: 'string' } },
            root: { type: 'string' },
            activeNodeId: { type: 'string' },
            title: { type: 'string' },
            nodes: { type: 'array', items: { type: 'object', additionalProperties: true } },
          },
        },
        render: (_args, value) => {
          if (value.what === 'artifacts') {
            const list = Array.isArray(value.artifacts) && value.artifacts.length > 0 ? value.artifacts.map((a) => `- ${a}`).join('\n') : '（空）';
            return [{ type: 'text', text: `产物清单（树 ${value.treeId}）：\n${list}` }];
          }
          if (value.what === 'node') {
            const ptr = value.node && value.node.sessionId
              ? '\n（该卡对话不在上正文里：tree_read what=transcript 读全文 / outline 读回合索引，#n=回合引用）'
              : '';
            return [{ type: 'text', text: `节点 ${value.nodeId} 正文：\n${value.content ?? '（空）'}${ptr}` }];
          }
          if (value.what === 'transcript' || value.what === 'outline') {
            const one = (s) => String(s || '').replace(/\s+/g, ' ').trim();
            const lines = (value.turns || []).map((t) => (value.what === 'outline'
              ? `#${t.n} ${t.title ? `【${t.title}】 ` : ''}${one(t.user).slice(0, 40)}`
              : `#${t.n} [用户] ${t.user || ''}\n#${t.n} [AI] ${t.ai || '（无回答）'}`)).join('\n') || '（空：会话无真实回合）';
            return [{ type: 'text', text: `节点 ${value.nodeId} 会话（${value.what === 'outline' ? '大纲=回合索引' : '全文'}；#n=引用语法回合号）：\n${lines}` }];
          }
          if (value.what === 'search') {
            const lines = (value.hits || []).map((h) => `[${h.nodeId}${h.n ? '#' + h.n : ''}] [${h.role}] …${h.snippet}…`).join('\n') || `（无命中「${value.query}」）`;
            return [{ type: 'text', text: `search「${value.query}」命中（上限 20；全文用 what=transcript 读）：\n${lines}` }];
          }
      // [kind] 显示按关系字段派生（store.deriveKind，通用形态 kind 派生对齐）——关系节点存储 kind 恒 'branch' 不可直读。
      const nodes = Array.isArray(value.nodes) ? value.nodes.map((n) => `${n.depth === 0 ? '' : '  '.repeat(n.depth)}- [${store.deriveKind(n)}] ${n.id}${n.id === value.activeNodeId ? '（活跃）' : ''} ${n.title ?? ''}`).join('\n') : '（空）';
          return [{ type: 'text', text: `树结构（${value.treeId}）：\n${nodes}` }];
        },
      },
    },
    {
      name: 'tree_consult',
      description:
        '发起一次「咨询 analyst」深度推演：把问题与补充材料交独立推理模型（不共享本会话上下文）作答，结论返回给你——把 analyst 的结论作为回答主体呈现给用户（可以组织表述，不要改动结论，也不要另起与问题无关的新论述）。用于需要多步推理、反复权衡的难点。本工具不建节点、不留档（咨询本身不入树）。analyst 不可用时降级（status=degraded），由你自己继续深入作答。带 understanding 参数时进入理解检验通道：用 analyst 判定该表述是否自成一体/可收入，结论回写目标节点 summary，可收入时 digestCount++。',
      timeoutMs: 300000,
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          question: { type: 'string', description: '要咨询 analyst 的问题（与 understanding 二选一；理解检验优先）' },
          context: { type: 'string', description: '可选：给 analyst 的补充材料（树内容摘录、约束、背景）；理解检验时=表述所在对话前文（conversation 态）' },
          reasoning: { type: 'string', description: '可选：你自己的初步推演——并入简报交 analyst（不替代 analyst 结论）' },
          understanding: { type: 'string', description: '可选：用户用自己的话表达的理解（理解检验）——传入即检验 <understanding> 是否自成一体/可收入，结论回写 nodeId 节点 summary；可收入时树级 digestCount++' },
          nodeId: { type: 'string', description: '可选：理解检验的目标节点（understanding 传入时）；缺省活跃节点' },
        },
      },
      async execute(args, exec) {
        const { workspace, treeId } = ctxOf(exec);
        needWorkspace(workspace, 'tree_consult');
        // ---- 理解检验通道：understanding 传入 → 检验 <understanding>（通用形态
        // C 标准语义），结论回写目标节点 summary + digestCount++（可收入才计数）。
        // 不建 consult 节点——回写对象是被检验节点自身（文档  适配注记）。----
        if (typeof args.understanding === 'string' && args.understanding.trim()) {
          const tree = store.loadTree(workspace, treeId);
          const nodeId = args.nodeId ?? tree?.activeNodeId;
          if (!nodeId) throw new Error('tree_consult: 理解检验需要 nodeId（或存在活跃节点）');
          const check = {
            system: buildUnderstandingCheckSystem(),
            user: buildUnderstandingCheckUser({ understanding: args.understanding, context: args.context }),
          };
          let analystText = null;
          let degradeReason = null;
          try {
            const r = await runAnalyst({ llm, config: consultConfig(), userText: check.user, system: check.system, signal: exec?.signal });
            analystText = r.text;
          } catch (e) {
            degradeReason = e?.message ?? String(e);
          }
          if (!analystText) {
            // 降级路径：记录原因不崩、不计数（验收口径）。
            return { ok: true, status: 'degraded', reason: degradeReason, understanding: true, nodeId };
          }
          const verdict = parseUnderstandingVerdict(analystText);
          const summary = store.recordUnderstandingCheck(workspace, treeId, nodeId, verdict);
          return { ok: true, status: 'ok', understanding: true, nodeId, accepted: verdict.accepted, verdict: verdict.verdict, reason: verdict.reason, summary };
        }
        if (!args.question) throw new Error('tree_consult: question 或 understanding 必填');
        // analyst：独立推演。llm 不可用/路由失败/空产出 → 降级：
        // 不建节点不留档，咨询本身不入树；reasoning 并入简报交 analyst）。
        const brief = [
          args.context && String(args.context).trim() ? String(args.context).trim() : null,
          args.reasoning && String(args.reasoning).trim() ? `## 你的初步推演\n${String(args.reasoning).trim()}` : null,
        ].filter(Boolean).join('\n\n');
        let analystText = null;
        let degradeReason = null;
        try {
          const r = await runAnalyst({ llm, config: consultConfig(), question: args.question, context: brief || undefined, signal: exec?.signal });
          analystText = r.text;
        } catch (e) {
          degradeReason = e?.message ?? String(e);
        }
        return analystText
          ? { ok: true, status: 'ok', analyst: analystText }
          : { ok: true, status: 'degraded', reason: degradeReason };
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            status: { type: 'string', enum: ['ok', 'degraded'] },
            reason: { type: 'string' },
            nodeId: { type: 'string' },
            analyst: { type: 'string' },
            understanding: { type: 'boolean' },
            accepted: { type: 'boolean' },
            verdict: { type: 'string', enum: ['accepted', 'rejected', 'unclear'] },
            summary: { type: 'string' },
          },
        },
        render: (_args, value) => {
          if (value.understanding) {
            if (value.status === 'degraded') return [{ type: 'text', text: `理解检验降级（${value.reason}）——analyst 不可用，未计数；节点 ${value.nodeId} 的 understanding 保留，可稍后重试。` }];
            if (value.verdict === 'accepted') return [{ type: 'text', text: `理解检验：可收入，已计入 digest（digestCount++）。结论回写节点 ${value.nodeId} summary：${value.summary}` }];
            if (value.verdict === 'rejected') return [{ type: 'text', text: `理解检验：不可收入（未计数）。结论回写节点 ${value.nodeId} summary：${value.summary}` }];
            return [{ type: 'text', text: `理解检验未明确（未计数）。节点 ${value.nodeId} summary：${value.summary}` }];
          }
          return [{ type: 'text', text: value.status === 'ok'
            ? `analyst 推演完成（把 analyst 的结论作为回答主体呈现给用户，可以组织表述、不要改动结论）：${String.fromCharCode(10, 10)}${value.analyst}`
            : `analyst 不可用（${value.reason}），未产生结论——由你自己继续深入作答，不要向用户转述「已咨询」。` }];
        },
      },
    },
    {
      name: 'tree_lookup_history',
      description:
        '查询本工作区的长期记忆（meow-memory）——检索过往的事实/话题/规则/项目记忆条目。依赖 meow-memory 插件；未安装时返回不可用消息。本工具只读：只检索、不写记忆。查询策略（多粒度阶梯）：由粗到细——tree-state 注入的「会话记忆」摘要（最粗）→ 本工具按关键词检索记忆条目 → tree_read 翻看树节点内容 → 节点会话原文（最细）；返回的内容不够详细时，换关键词或调整 days 参数再次调用；通常 1~3 次调用就足够，避免无谓的重复查询。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['query'],
        properties: {
          query: { type: 'string', description: '检索词（必填）——要在历史记忆中找什么' },
          k: { type: 'integer', description: '返回条数上限（默认 5，上限 50）' },
          project: { type: 'string', description: '可选：按项目名过滤（树作用域过滤可选）；缺省全库检索' },
          days: { type: 'integer', description: '可选：只看最近 N 天创建的条目' },
        },
      },
      async execute(args, exec) {
        const { workspace } = ctxOf(exec);
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) throw new Error('tree_lookup_history: query 必填');
        if (typeof memorySearch !== 'function') {
          return { ok: false, source: 'unavailable', reason: '记忆查询不可用（memorySearch 解析器未接线）' };
        }
        try {
          const r = await memorySearch({
            query,
            k: Number.isFinite(args.k) ? args.k : 5,
            project: typeof args.project === 'string' && args.project ? args.project : undefined,
            days: Number.isFinite(args.days) && args.days > 0 ? args.days : undefined,
            workspace,
          });
          if (!r || r.source === 'unavailable') {
            return { ok: false, source: 'unavailable', reason: (r && r.reason) || '记忆查询不可用' };
          }
          if (r.source === 'memory_search') {
            return { ok: true, source: 'memory_search', text: r.text || '' };
          }
          return { ok: true, source: 'sqlite', hits: Array.isArray(r.hits) ? r.hits : [] };
        } catch (e) {
          return { ok: false, source: 'unavailable', reason: `记忆查询失败：${(e && e.message) || e}` };
        }
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            source: { type: 'string', enum: ['memory_search', 'sqlite', 'unavailable'] },
            reason: { type: 'string' },
            text: { type: 'string' },
            hits: { type: 'array', items: { type: 'object', additionalProperties: true } },
          },
        },
        render: (_args, value) => {
          if (!value.ok) return [{ type: 'text', text: `记忆查询不可用：${value.reason}` }];
          if (value.source === 'memory_search') return [{ type: 'text', text: value.text || '（无命中）' }];
          const hits = Array.isArray(value.hits) && value.hits.length
            ? value.hits.map((h) => `- [${h.level}] ${h.id}（${h.project ?? '全局'}）：${h.content}`).join('\n')
            : '（无命中）';
          return [{ type: 'text', text: `记忆检索（SQLite 只读回退，${(value.hits || []).length} 条）：\n${hits}` }];
        },
      },
    },
    {
      name: 'tree_digest',
      description:
        '蒸馏当前会话所属的树（蒸馏=三产物）：周期 digest（结构化总结，存 _global digest-<档>-<日期>）+ 树会话记忆（整篇重写，session-memory.md）+ 项目记忆（整篇重写，project-memory.md）。触发场景：用户要求蒸馏/总结这棵树/更新记忆；你判断探索告一段落、记忆值得沉淀时也可主动调用；自动化任务也可调用。周期缺省取配置（week），可用 period 参数覆盖。无增量→对应产物 skip（no-increments）；首次运行时树会话记忆带最新 digest 作历史总结背景。返回三产物状态。',
      // 对齐 tree_consult——蒸馏可达分钟级，须有超时护栏。
      timeoutMs: 300000,
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: [],
        properties: {
          period: { type: 'string', enum: ['week', 'month', 'semester'], description: '可选：digest 周期档（缺省取配置 digestPeriod，即 week）' },
        },
      },
      async execute(args, exec) {
        if (!llm || typeof llm.stream !== 'function') throw new Error('tree_digest: llm 服务不可用');
        const header = exec?.agent?.session?.header ?? {};
        const workspace = typeof header.cwd === 'string' && header.cwd.length > 0 ? header.cwd : null;
        needWorkspace(workspace, 'tree_digest');
        const sessionId = typeof header.id === 'string' && header.id.length > 0 ? header.id : null;
        // 树解析（根+卡片会话正确形态）：卡片会话 index 反查优先（treeId≠sessionId），
        // 根会话自有树；两者皆无 → 非树会话拒绝。
        let treeId = null;
        if (sessionId) {
          const idx = store.resolveTreeForSession(workspace, sessionId);
          if (idx && store.treeExists(workspace, idx)) treeId = idx;
          else if (store.treeExists(workspace, sessionId)) treeId = sessionId;
        }
        if (!treeId) throw new Error('tree_digest: 当前会话不属于任何树（蒸馏仅在树会话内可用）');
        const cfg = Object.assign({}, consultConfig()); // 复制——consultConfig 无选择时返回 config 本体，防污染共享配置
        if (DIGEST_PERIODS.includes(args.period)) cfg.digestPeriod = args.period;
        // exec.signal 透传 runDistillation → 三产物 runAnalyst（dispose/取消
        // 中断在途 LLM）。同树串行化不依赖队列——锁内聚于 updateProjectMemory/updateTreeMemory
        // 自身（project-memory.js/tree-memory.js per-treeKey 互斥链）。
        const out = await runDistillation({ llm, config: cfg, workspace, treeId, signal: exec?.signal });
        const memBrief = (m, withTurns) => {
          if (!m) return null;
          if (m.ok && m.skipped) return { skipped: m.skipped };
          if (!m.ok) return { ok: false, error: m.error };
          return { ok: true, first: !!m.first, ...(withTurns ? { turns: m.turns } : { items: m.items }) };
        };
        return {
          ok: true,
          treeId,
          digest: out.skipped ? { skipped: out.skipped } : { name: out.name, segments: out.segments, items: out.items },
          treeMemory: memBrief(out.treeMemory, false),
          projectMemory: memBrief(out.projectMemory, true),
        };
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: true,
          required: ['ok'],
          properties: {
            ok: { type: 'boolean' },
            treeId: { type: 'string' },
            digest: { type: 'object', additionalProperties: true },
            treeMemory: { type: 'object', additionalProperties: true },
            projectMemory: { type: 'object', additionalProperties: true },
          },
        },
        render: (_args, value) => {
          if (!value.ok) return [{ type: 'text', text: '蒸馏失败' }];
          const fmt = (m, label) => (!m ? `${label}：未执行`
            : m.skipped ? `${label}：无增量（${m.skipped}）`
              : m.ok === false ? `${label}：失败（${m.error}）`
                : `${label}：${m.first ? '首次整篇重写' : '已更新'}`);
          const digestLine = value.digest && value.digest.skipped
            ? `周期 digest：无增量（${value.digest.skipped}）`
            : value.digest && value.digest.name
              ? `周期 digest：${value.digest.name}（${value.digest.items} 条 → ${value.digest.segments} 段）`
              : '周期 digest：未执行';
          return [{ type: 'text', text: [digestLine, fmt(value.treeMemory, '树会话记忆'), fmt(value.projectMemory, '项目记忆')].join('\n') }];
        },
      },
    },
  ];
}
