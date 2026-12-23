// dsh-tree-session · 旁问管线

// 交互：树模式会话划选/点 terms chip → 自动建**临时子卡**
// （ephemeral 树节点，sourceInfo=去重键）→ 物化卡片会话 → sessionController steer
// 自动提问 → client 小窗轮询答案。关小窗=删临时卡（dispose）；升格=ephemeral 清零。
// ① 建卡不即挂工作区——「物化+attach+steer」会让会话在自动提问落盘前的空白期就处于登记态，
// DSH createInWorkspace 复用池（登记+blank+cwd+未归档，navigation.ts:251-260）会把「新对话」命中到空白 side
// 会话上 → 新会话落进树的子会话。open-node 点击时才 attach
// （insertSessionBefore 实证可靠）；dock 卡轮询走 get-session-messages 文件读，不依赖登记。
// ② 自动提问投递失败即回滚（删节点+删会话产物）——防留下「登记空白诱饵」
// （物化成功 steer 未落盘）的空白会话。
// 交互链路：preview→convert（term-click）；
// 去重=findSourceInfoMatch（api create-node 同语义）。

// 自动提问投递面 = 官方 session_send_message 工具同款（tool-session-control/src/index.ts:110-131）：
// ctx.sessionController.resolveAgent(id) → agent.steer(createUserMessage 形状消息)。
// createUserMessage=dsh-llm createMessage({...input, id: randomUUID(), role})——本文件手工
// 同形构造（零新依赖；source=agent-message/relay 与官方工具一致，sender=触发旁问的会话）。

import { randomUUID } from 'node:crypto';
import { materializeNodeSession } from './sessions.js';
import { syncSessionTitle } from './session-title-sync.js';
// 统一删除前会话处置——dispose/rollback 改调 disposeSessions
//（cancel→wait→unindex→detach→deleteArtifacts→unregister 唯一序列；取消失败记入结果不吞）。
// detachSessionFromRegistry/deleteSessionArtifacts 直用点随之移除（处置序列内聚到 disposer）。
import { disposeSessions } from './session-disposer.js';

// 诊断落盘：本部署 ctx.logger 不落盘（desktop stdout 丢失），host 侧排障直写
// ~/.dsh/tree-diag.log（与 client setDiag 同文件）——dispose 失败若全静默，关窗后临时卡残留无从排查。
// 共享通道见 lib/diag.js（preset select 静默失败排障同文件留痕）。
import { diagLog, diagLogSampled } from './diag.js';
const sideAskDiag = (msg) => diagLog('sideask', msg);

export const SIDE_ASK_TITLE_MAX = 24;
export const SIDE_ASK_SOURCE_TEXT_MAX = 8000; // btw 划词引用上限同款（README：8000 UTF-16 单元）

// 选区/词条文本归一化：term 剥 @@…@@ / ==…== 包裹标记（两种生成侧语法都容忍）+ 压空白单行化；
// selection 保换行仅 trim。两者都截断到上限（去重匹配由 findSourceInfoMatch 内部归一化，不重复压）。
export function normalizeSideAskText(raw, kind) {
  let t = String(raw ?? '');
  if (kind === 'term') {
    t = t.trim(); // 先 trim 再剥包裹（chip 文本可能带空白）
    t = t.replace(/^@@\s*([\s\S]+?)\s*@@$/u, '$1').replace(/^==\s*([\s\S]+?)\s*==$/u, '$1');
    t = t.replace(/\s+/g, ' ').trim();
  } else {
    // selection：保段落结构，逐行 trim（引用进 prompt 的排版干净）。
    t = t.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).join('\n').trim();
  }
  if (t.length > SIDE_ASK_SOURCE_TEXT_MAX) t = t.slice(0, SIDE_ASK_SOURCE_TEXT_MAX);
  return t;
}

// 自动提问文本（user 消息 = 来源焦点 + 上下文；context 由树会话注入面
// renderInjectedContext 承担——旧 renderCardContext sourceInfo 注入已随 删除，
// 这里只发焦点问题）。question 覆盖参数在 handler 层处理。
export function buildSideAskQuestion(kind, text) {
  if (kind === 'term') {
    return `请解释「${text}」这个概念——要清晰、面向学习者，并结合来源卡的上下文来展开。`;
  }
  return `下面这段选区内容，请解释并分析，并结合来源会话的上下文：\n\n${text}`;
}

// 自动提问消息（createUserMessage 同形：id + role + content + source；无 createdAt——会话落盘时盖）。
export function buildSideAskMessage(text, senderSessionId) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: senderSessionId
      ? { kind: 'agent-message', form: 'relay', senderSessionId }
      : { kind: 'user' },
  };
}

function safeGet(ctx, key) {
  try { return ctx ? ctx[key] : undefined; } catch { return undefined; }
}

// 服务解析：cordis 属性代理对**未注入**服务返回 undefined（拓扑敏感）；严格 ctx.get 读全局服务存储。
// sessionController 不在本插件 inject 名单（只声明 ['tools']），故先走 ctx.get 兜底属性访问。
//  CUA 实证坑：只读属性代理 → undefined → side_ask_unavailable（物化完成但自动提问未投递）。
function resolveService(ctx, key) {
  try {
    if (ctx && typeof ctx.get === 'function') {
      const svc = ctx.get(key);
      if (svc) return svc;
    }
  } catch { /* ignore */ }
  return safeGet(ctx, key);
}

// preset 选择面闭包（sideask 管线与 api.js 物化路共用）——物化后给子会话
// 显式 select preset 栈（创建头 agentPreset 是冻结创建事实不驱动栈；子卡会话跑默认栈
// 无 tree 工具）；agent 等待重试 + 双通道服务解析 + 落盘诊断（静默跳过会致
// 「卡片会话 prompt 提 tree 工具但工具列表没有」）。
// 返回 {ok, reason/composed}——selectPreset 失败不再静默 void，
// 调用方（materializeNodeSession）据此给节点打 stackNeedsHeal 标记交唯一 heal 任务修。
export function makeSelectPresetCallback(ctx) {
  return async (sid, preset) => {
    let agent = null;
    for (let i = 0; i < 10 && !agent; i++) {
      try {
        const ag = ctx.agents || (typeof ctx.get === 'function' ? ctx.get('agents') : undefined);
        agent = ag && typeof ag.get === 'function' ? ag.get(sid) : null;
      } catch { agent = null; }
      if (!agent) await new Promise((r) => setTimeout(r, 150));
    }
    const presets = (() => {
      try { return ctx.agentPresets || resolveService(ctx, 'agentPresets'); } catch { return resolveService(ctx, 'agentPresets'); }
    })();
    const presetsOk = !!(presets && typeof presets.select === 'function');
    // 降噪：begin 是每次 select 必发的高频行 → 降采样（1/5）；SKIP/ERR 保留。
    diagLogSampled('select-begin', 5, 'select', `begin ${String(sid).slice(8, 16)} agent=${agent ? 'ok' : 'NULL'} presets=${presetsOk ? 'ok' : 'NULL'}`);
    if (!presetsOk || !agent) {
      diagLog('select', `SKIP ${String(sid).slice(8, 16)}（agent/presets 缺失，卡保持默认栈）`);
      return { ok: false, reason: !presetsOk ? 'no-presets-service' : 'agent-not-resolvable' };
    }
    try {
      const composed = await presets.select(agent, preset);
      // 降噪：ok 高频 → 降采样（1/5）；ERR 保留。
      diagLogSampled('select-ok', 5, 'select', `ok ${String(sid).slice(8, 16)} → ${composed}`);
      return { ok: true, composed };
    } catch (e) {
      diagLog('select', `ERR ${String(sid).slice(8, 16)}: ${String((e && e.message) || e)}`);
      return { ok: false, reason: String((e && e.message) || e) };
    }
  };
}

// 旁问端点工厂：注入 api.js 作用域的 helper（避免循环 import）。
// deps.helpers = { findAgents, defaultModelSelection, resolveWorkspaces, attachSessionToWorkspace, rpcError, needStrings }
// configManager 注入——配置消费（sideAskEffort/cardAgentPreset/
// workspaceRoots）经统一 getConfig() 调用时读取（保存后恒新鲜）；回退路径（单测直传
// config）：apply config 快照。
export function makeSideAskHandlers({ store, ctx, config = {}, logger, helpers, live, configManager = null }) {
  const { findAgents, defaultModelSelection, resolveWorkspaces, rpcError, needStrings, supportedEffortSlots } = helpers;
  const readCfg = () => {
    if (configManager && typeof configManager.getConfig === 'function') {
      try { return configManager.getConfig(); } catch { /* 回落 apply config */ }
    }
    return config;
  };

  const materialize = async (workspace, treeId, nodeId) => {
    const realId = await materializeNodeSession({
    store,
    agents: findAgents(ctx),
    workspace, treeId, nodeId,
    agentPreset: typeof readCfg().cardAgentPreset === 'string' ? readCfg().cardAgentPreset : 'tree',
    //  旁问思考强度：模型/供应商继承主窗选择，强度走设置 sideAskEffort——
    // default/空=不写（跟模型默认档，主窗 effort 也不继承）；其余槽位写 reasoningEffort。
    modelSelection: (() => {
      const ms = defaultModelSelection(ctx);
      if (!ms) return null;
      //  档位 sanitize：sideAskEffort 不在当前模型支持档位（provider reasoningEfforts 映射）
      // 回退 default 不写 + warn（DSH describableReasoningLevel 校验在请求层才报，提前拦）。
      let eff = typeof readCfg().sideAskEffort === 'string' ? readCfg().sideAskEffort.trim() : '';
      if (eff && eff !== 'default' && typeof supportedEffortSlots === 'function') {
        const sup = supportedEffortSlots(ctx);
        if (sup && Array.isArray(sup.slots) && sup.slots.length && !sup.slots.includes(eff)) {
          if (logger && typeof logger.warn === 'function') logger.warn(`[dsh-tree-session] sideAskEffort=${eff} 不在当前模型支持档位（${sup.slots.join('/')}），回退 default`);
          eff = 'default';
        }
      }
      if (!eff || eff === 'default') {
        const { reasoningEffort, ...rest } = ms;
        return rest;
      }
      return { ...ms, reasoningEffort: eff };
    })(),
    logger,
    // 物化后显式 select tree preset（选择面驱动栈；创建头 agentPreset 不驱动）。
    selectPreset: makeSelectPresetCallback(ctx),
    });
    // 物化后会话名同步节点标题。
    void syncSessionTitle(ctx, realId, (store.getNode(workspace, treeId, nodeId) || {}).title);
    return realId;
  };

  // tree-of-session 同款扫描：根命中（treeId=sessionId）或成员命中（index 反查）。
  const resolveTarget = (sessionId) => {
    const resolved = resolveWorkspaces(ctx, readCfg());
    for (const w of resolved.workspaces) {
      try {
        if (store.treeExists(w.workspace, sessionId)) {
          const tree = store.loadTree(w.workspace, sessionId);
          return { workspace: w.workspace, treeId: sessionId, nodeId: tree ? tree.root : null, isRoot: true };
        }
        const treeId = store.resolveTreeForSession(w.workspace, sessionId);
        if (treeId && store.treeExists(w.workspace, treeId)) {
          const tree = store.loadTree(w.workspace, treeId);
          const node = tree ? Object.values(tree.nodes).find((n) => n && n.sessionId === sessionId) : null;
          if (node) return { workspace: w.workspace, treeId, nodeId: node.id, isRoot: false };
        }
      } catch { /* ignore */ }
    }
    return null;
  };

  return {
    // 起旁问：去重 →（未命中）建临时子卡 + 物化 + 挂工作区 + 自动提问 steer。
    'side-ask/start': async (payload) => {
      const { sessionId } = needStrings(payload, ['sessionId']);
      const kind = payload && payload.kind === 'selection' ? 'selection' : 'term';
      const text = normalizeSideAskText(payload && payload.sourceText, kind);
      if (!text) throw rpcError('invalid_input', kind === 'term' ? 'term 为空' : '选区为空');
      const target = resolveTarget(sessionId);
      if (!target || !target.nodeId) {
        throw rpcError('not_in_tree', '旁问仅在树状思考模式可用（当前会话不属于任何想法树节点）');
      }
      const sourceInfo = {
        parentCardId: target.nodeId,
        parentMessageId: typeof payload.parentMessageId === 'string' && payload.parentMessageId ? payload.parentMessageId : null,
        sourceText: text,
      };
      // 去重检查+建卡收进同一 mutateTree 写窗口
      //（照 api.js create-node 的 summary/sourceInfo 去重收口范式，纪律）——
      // findSourceInfoMatch（读）与 addNode（写）若分离，检查与写之间的窗口靠
      // 「miss→建卡路径恰好全同步」兜着；唯一写入口让「先查后建」构造性原子（未来任何
      // await 插入不再重新打开重复卡窗口）。materialize/steer 留在窗口外（同步纪律）。
      const created = store.mutateTree(target.workspace, target.treeId, (tree) => {
        // 窗口内去重：findSourceInfoMatch 同语义（纯树手术——sourceInfoMatch 同口径，
        // 不重读文件）。
        const hit = Object.values(tree.nodes || {}).find((n) => n && n.sourceInfo && store.sourceInfoMatch(n.sourceInfo, sourceInfo));
        if (hit) return { existing: hit };
        const srcNode = tree.nodes ? tree.nodes[target.nodeId] : null;
        if (!srcNode) throw rpcError('node_not_found', `源节点不存在：${target.nodeId}`);
        const prevActive = tree.activeNodeId;
        // 旁问派生=发散卡（parallel 同层发散），
        // 非子卡。发散拓扑=parallelSourceId 指源+parentId null+与源同 depth（store 关系节点语义）。
        const node = store.addNodeToTree(tree, {
          parentId: null,
          parallelSourceId: target.nodeId,
          depth: srcNode && typeof srcNode.depth === 'number' ? srcNode.depth : undefined,
          kind: 'parallel',
          title: `旁问 · ${text.slice(0, SIDE_ASK_TITLE_MAX)}`,
          sourceInfo,
          ephemeral: true,
          isUnread: false,
        });
        // addNodeToTree 把新节点设为 active——旁问不应移动树焦点，恢复原活跃节点
        //（窗口内直接改字段，替代旧 setActiveNode 二次写）。
        if (prevActive && prevActive !== node.id) tree.activeNodeId = prevActive;
        return { node };
      }, { create: false });
      if (created.existing) {
        // 去重跳卡语义：复用既有卡（未物化则顺手物化——在飞 map 保证与首路
        // 物化共享同一 create，不产生孤儿会话），client 据此跳卡/订阅。
        const existing = created.existing;
        let sid = existing.sessionId ?? null;
        if (!sid) sid = await materialize(target.workspace, target.treeId, existing.id);
        if (live && typeof live.register === 'function') live.register(sid);
        return {
          existed: true, nodeId: existing.id, sessionId: sid,
          ephemeral: existing.ephemeral === true,
          workspace: target.workspace, treeId: target.treeId,
        };
      }
      const node = created.node;
      // 节点正文文件（与 addNode/create-node 同纪律：tree.json 保存后落空 md）。
      store.writeNodeFile(target.workspace, target.treeId, node.id, '');
      const childSessionId = await materialize(target.workspace, target.treeId, node.id);
      // 回滚器：自动提问投递失败时删节点+会话产物（统一处置序列——cancel 先行、
      // detach/删文件/disposeSessions 注销），绝不留下「登记空白会话」进新对话复用池。
      const rollback = async (why) => {
        if (logger && typeof logger.warn === 'function') {
          logger.warn(`[dsh-tree-session] 旁问自动提问投递失败，回滚卡片与会话（${why}）：节点 ${node.id} / 会话 ${String(childSessionId).slice(8, 16)}`);
        }
        try { await disposeSessions(ctx, { workspace: target.workspace, sids: [childSessionId], logger, live }); } catch { /* ignore */ }
        try { store.deleteNode(target.workspace, target.treeId, node.id); } catch { /* ignore */ }
      };
      // 自动提问（sessionController steer，官方 session_send_message 同底层）。
      const controller = resolveService(ctx, 'sessionController');
      if (!controller || typeof controller.resolveAgent !== 'function') {
        await rollback('sessionController 不可用');
        throw rpcError('side_ask_unavailable', 'sessionController 服务不可用，无法投递自动提问');
      }
      const found = await controller.resolveAgent(childSessionId);
      if (!found || 'error' in found) {
        await rollback(`resolveAgent 失败：${(found && found.error && found.error.code) || 'unknown'}`);
        throw rpcError('side_ask_delivery_failed', `自动提问投递失败：${(found && found.error && found.error.code) || 'unknown'}`);
      }
      const question = payload && typeof payload.question === 'string' && payload.question.trim()
        ? payload.question.trim()
        : buildSideAskQuestion(kind, text);
      try {
        found.agent.steer(buildSideAskMessage(question, sessionId));
      } catch (e) {
        await rollback(`steer 抛错：${(e && e.message) || e}`);
        throw rpcError('side_ask_delivery_failed', `自动提问投递失败：${(e && e.message) || e}`);
      }
      // live 中继登记：此后该会话的 assistant-stream delta 进缓冲（token 级流式）。
      if (live && typeof live.register === 'function') live.register(childSessionId);
      if (logger && typeof logger.info === 'function') {
        logger.info(`[dsh-tree-session] 旁问：节点 ${node.id} ← ${kind}「${text.slice(0, 20)}」→ 会话 ${String(childSessionId).slice(0, 8)}（临时卡）`);
      }
      return {
        existed: false, nodeId: node.id, sessionId: childSessionId, ephemeral: true,
        workspace: target.workspace, treeId: target.treeId,
      };
    },

    // 升格：
    //   kind='child'（缺省/最高频）=转正为来源节点的正式子卡（parentId=来源、depth=来源+1、
    //     清发散/分支/总结关系字段、ephemeral=false）；
    //   kind='divergent'（别名 parallel）=保持同层发散卡（旧行为，parallelSourceId=来源）；
    //   kind='branch'（别名 branching）=转为分支卡（branchingSourceId=来源）。
    //   语义注记：branch 升格只改拓扑字段——seed/继承只在
    //   物化时发生（sessions.js materializeNodeSession 的 branchingSourceId 路径）；已物化的
    //   旁问卡（带 sideask 会话）升格分支卡后不继承来源历史（会话里没有继承的历史，节点
    //   字段却声称是分支卡）。「升格即重建会话」方案留作未来，本轮最小披露：
    //   client 升格成功 toast 明示（sideask-bubble/sideask-dock）。
    // 只作用被升格的临时节点；既有树不动（存量旁问保持原关系）。
    'side-ask/promote': async (payload) => {
      const { workspace, treeId, nodeId } = needStrings(payload, ['workspace', 'treeId', 'nodeId']);
      const node = store.getNode(workspace, treeId, nodeId);
      if (!node) throw rpcError('node_not_found', `节点不存在：${nodeId}`);
      if (node.ephemeral !== true) return { node, promoted: false, reason: 'not-ephemeral' };
      let kind = 'child';
      const rawKind = payload && payload.kind != null ? String(payload.kind).trim().toLowerCase() : '';
      if (rawKind && rawKind !== 'child') {
        if (rawKind === 'divergent' || rawKind === 'parallel') kind = 'divergent';
        else if (rawKind === 'branch' || rawKind === 'branching') kind = 'branch';
        else throw rpcError('invalid_input', `不支持的升格目标：${payload.kind}（可选 child / divergent / branch）`);
      }
      const tree = store.loadTree(workspace, treeId);
      const nodes = (tree && tree.nodes) || {};
      const sourceId = node.parallelSourceId || node.branchingSourceId
        || (node.sourceInfo && node.sourceInfo.parentCardId) || node.parentId || null;
      const source = sourceId ? nodes[sourceId] : null;
      if (!sourceId || !source) throw rpcError('invalid_input', '升格失败：找不到来源卡（旁问的来源节点已不存在）');
      const depth = (Number.isFinite(source.depth) ? source.depth : 0);
      const msgId = node.parallelSourceMessageId ?? (node.sourceInfo && node.sourceInfo.parentMessageId) ?? null;
      // 清掉旧关系字段（normalizeTopology 对带 relation 字段的节点会强制 parentId=null/同级 depth）。
      const clear = {
        parallelSourceId: null, parallelSourceMessageId: null,
        branchingSourceId: null, branchingSourceMessageId: null,
        branchingTurnIndex: null, branchingVersionIndex: null, summarySourceId: null,
      };
      let patch;
      if (kind === 'child') {
        patch = { ...clear, parentId: sourceId, depth: depth + 1, ephemeral: false };
      } else if (kind === 'divergent') {
        patch = { ...clear, parentId: null, parallelSourceId: sourceId, parallelSourceMessageId: msgId, depth, ephemeral: false };
      } else {
        // branch 只落拓扑字段（branchingSourceId/MessageId）——不触发 seed/继承
        // （那只发生在物化时，sessions.js）；已物化卡升格后历史不注入，client toast 披露。
        patch = { ...clear, parentId: null, branchingSourceId: sourceId, branchingSourceMessageId: msgId, depth, ephemeral: false };
      }
      const updated = store.updateNode(workspace, treeId, nodeId, patch);
      sideAskDiag(`promote ok ${nodeId} kind=${kind} source=${sourceId} depth=${updated && updated.depth}`);
      return { node: updated, promoted: true, kind };
    },

    // 关窗即删：仅临时卡可走此路；delete-node 同款三处同清
    // （registry 注销/会话文件/projcache）。改调统一处置序列
    // disposeSessions（cancel→wait→unindex→detach→deleteArtifacts→unregister）——
    // 删除前终止在途 LLM 回合，取消失败记入 cancelFailures 不吞。
    'side-ask/dispose': async (payload) => {
      const { workspace, treeId, nodeId } = needStrings(payload, ['workspace', 'treeId', 'nodeId']);
      sideAskDiag(`dispose begin ${workspace} ${treeId} ${nodeId}`);
      try {
        const node = store.getNode(workspace, treeId, nodeId);
        if (!node) return { disposed: true, reason: 'already-gone' };
        if (node.ephemeral !== true) {
          throw rpcError('invalid_input', '已升格的卡请走树面板删除路径（旁问小窗关闭仅隐藏）');
        }
        // 会话集合与 deleteNode 同一闭包（collectDeleteScope=collectClosure，防环）。
        const scope = store.collectDeleteScope(workspace, treeId, nodeId);
        const doomedSids = Array.from(new Set((scope && scope.sessionIds) || []));
        // 统一处置序列——cancel 在途回合 → wait 安静 → unindex/detach/删文件/unregister。
        const dispose = await disposeSessions(ctx, { workspace, sids: doomedSids, logger, live, store });
        for (const r of dispose.results) {
          if (r.stage === 'cancel') sideAskDiag(`dispose cancel ${String(r.sessionId).slice(8, 16)} ok=${r.ok}${r.error ? ` ERR ${r.error}` : ''}`);
          if (r.stage === 'wait') sideAskDiag(`dispose wait ${String(r.sessionId).slice(8, 16)} ok=${r.ok}${r.error ? ` ERR ${r.error}` : ''}`);
        }
        const res = store.deleteNode(workspace, treeId, nodeId);
        sideAskDiag(`dispose ok ${nodeId} removed=${(res.removed || []).join(',')}`);
        if (logger && typeof logger.info === 'function') {
          logger.info(`[dsh-tree-session] 旁问临时卡删除：${nodeId}（关窗即删）`);
        }
        return { disposed: true, ...res, cancelFailures: dispose.cancelFailures };
      } catch (e) {
        sideAskDiag(`dispose ERR ${nodeId}: ${String((e && e.message) || e)}`);
        throw e;
      }
    },
  };
}
