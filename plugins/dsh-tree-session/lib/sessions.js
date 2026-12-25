// dsh-tree-session · session-as-node

// 每张卡片节点可物化为一个真实 DSH Session（agents.create：parentSession 指向父卡片/树会话、
// agentPreset=tree、非根节点 origin=side 原生侧栏隐藏）。node.sessionId + .dsh-trees/index.json
// 提供「会话 → 树」反查，使卡片会话内的树工具/命令/prompt 注入正确路由到父树（treeId ≠ sessionId）。

// 契约来源：
//   agents.create({ sessionId, meta: { cwd, parentSession, agentPreset } }) → AgentHandle{agent:{id}}
//   SessionHeader.parentSession 原生存在 → GUI lineage/面包屑的数据源。
// 纯函数可单测；materialize 依赖注入的 agents（缺失时抛错由调用方降级）。

import { randomUUID } from 'node:crypto';
import { diagLog } from './diag.js';
import { readSessionMessageEvents, readSessionSystemHead } from './message-io.js';
import { computeInheritCut, buildBranchTranscriptSeed } from './seed.js';
import { resolveVersionBranch, buildVersionSeedEvents } from './branch-version.js';

// DSH 会话 id 形态：session-<uuid>（~/.dsh/sessions/<workspace>/ 实测）。
export function newSessionId() {
  return `session-${randomUUID()}`;
}

// 解析会话所属树：根会话（treeId=sessionId）或卡片会话（索引反查）。永不抛。
// 返回 null 表示该会话不属于任何树（普通会话）。
export function resolveTreeContext(store, workspace, sessionId) {
  try {
    if (!workspace || !sessionId) return null;
    if (store.treeExists(workspace, sessionId)) {
      return { treeId: sessionId, isRoot: true, cardNodeId: null };
    }
    const treeId = store.resolveTreeForSession(workspace, sessionId);
    if (treeId && store.treeExists(workspace, treeId)) {
      const tree = store.loadTree(workspace, treeId);
      const node = tree ? Object.values(tree.nodes).find((n) => n && n.sessionId === sessionId) : null;
      return { treeId, isRoot: false, cardNodeId: node ? node.id : null };
    }
    return null;
  } catch {
    return null;
  }
}

// 把节点物化为独立会话（幂等：已有 sessionId 直接返回）。
// 物化竞态（孤儿会话）——getNode→sessionId 检查与 setNodeSession 之间隔 agents.create（异步）：
// 并发 open-node（双击/重试）都读到 null → 两次 create → 后写覆盖 → 第一个会话成孤儿。
// 故模块级 per-node 在飞 promise map（key=`${workspace}|${treeId}|${nodeId}`）——同节点并发共享同一 create；settle
// （成功/失败）删条目（不永久残留；失败后重试可重新物化）。
const materializing = new Map(); // key → 在飞 Promise<sessionId>

export async function materializeNodeSession(opts = {}) {
  const { workspace, treeId, nodeId } = opts || {};
  if (!workspace || !treeId || !nodeId) return materializeNodeSessionInner(opts); // 缺参由内层抛错
  const key = `${workspace}|${treeId}|${nodeId}`;
  const inFlight = materializing.get(key);
  if (inFlight) return inFlight; // 同节点在飞 → 共享同一物化（不二次 create）
  const promise = materializeNodeSessionInner(opts).finally(() => {
    if (materializing.get(key) === promise) materializing.delete(key);
  });
  materializing.set(key, promise);
  return promise;
}

// agents 缺失/创建失败 → 抛错（调用方决定降级文案）。
// 分支卡数据级继承：branching 节点物化时读源卡会话 transcript（cut 点前），
// 构造合成生命周期 seed（lib/seed.js）随 agents.create 原子写入子会话 log
// （meta.isSeeded + inheritedEventCount + parentSource，DSH 原生 fork 通道）。
// seed 首事件带保护头帧（readSessionSystemHead 读源卡头；缺失→合成占位头，
// 见 lib/seed.js 头注保护头补充）。
// 源卡无会话/无 transcript/读取失败 → 降级为无 seed 物化（node.inheritSeed 不置位——
// 注入/标题/蒸馏侧 collectRealTurns 据此不按 createdAt 滤继承段。readMessageEvents 可注入（测试用）。
async function materializeNodeSessionInner({ store, agents, workspace, treeId, nodeId, agentPreset = 'tree', modelSelection = null, logger, readMessageEvents = readSessionMessageEvents, readSystemHead = readSessionSystemHead, selectPreset = null } = {}) {
  if (!agents || typeof agents.create !== 'function') {
    throw new Error('agents 服务不可用，无法物化卡片会话');
  }
  const node = store.getNode(workspace, treeId, nodeId);
  if (!node) throw new Error(`materialize: 节点不存在 ${nodeId}`);
  if (node.sessionId) return node.sessionId;
  const tree = store.loadTree(workspace, treeId);
  // parentSession 链上溯：父节点未绑定则沿 parentId 链找最近已绑定会话，兜底树会话
  // （lineage 完整，子代理子 session 同构：父链可回）。
  let p = node.parentId && tree ? tree.nodes[node.parentId] : null;
  let parentSession = null;
  while (p && !parentSession) {
    parentSession = p.sessionId || null;
    p = p.parentId && tree ? tree.nodes[p.parentId] : null;
  }
  if (!parentSession && tree) parentSession = tree.sessionId || null;
  const sessionId = newSessionId();
  // 旧路线：普通会话懒 1:1 绑定。
  // origin='side'：
  // DSH 原生侧栏隐藏——dsh-client-ui-workspace tree.ts sessionVisible 闸门对 origin subagent|side
  // 不渲染行；side 无 subagent address（session-controller manager.ts 回退分支仅认 subagent）
  // → 无只读横幅、composer 完全可用；host 主列表 list() 不过滤 origin → retain/openSession 可解析；
  // 面包屑（ConversationSession deriveAncestry）沿 parentId 回溯已列出祖先 → 选中态回指树根。
  // 根守卫：根 = parentId 空且无任何关系字段（parallel/branching/summarySourceId 全空），
  // 保持可见（session tab 是树入口）。子卡（parentId 非空）与关系型节点（拓扑修正后
  // parentId=null 但关系字段非空）都要打 side 隐藏——不能只看 parentId 判根，
  // 否则发散/分支/总结被误判成根、session 漏进侧栏。
  const meta = { cwd: workspace, agentPreset };
  if (parentSession) meta.parentSession = parentSession;
  if (node.parentId || node.parallelSourceId || node.branchingSourceId || node.summarySourceId) meta.origin = 'side';
  // 分支卡数据级继承：branching 节点 → 源卡 transcript seed（cut 点前消息）。
  // 失败/无源 → seedInfo=null 降级（无 seed 物化，prompt 注入走回退路径）。
  let seedInfo = null;
  let seedSourceSessionId = null;
  if (node.branchingSourceId && tree) {
    const srcNode = tree.nodes[node.branchingSourceId];
    if (srcNode && srcNode.sessionId && srcNode.sessionId !== sessionId) {
      try {
        const msgEvents = typeof readMessageEvents === 'function' ? readMessageEvents(srcNode.sessionId) : null;
        if (msgEvents && msgEvents.length) {
          // 保护头读取（见 lib/seed.js 头注）：源卡首条 system/message
          // append 帧。读取失败/缺失 → null → seed builder 合成占位头（headSource=
          // 'synthetic' 时 warn，诊断纪律留痕）。
          let headFrame = null;
          if (typeof readSystemHead === 'function') {
            try { headFrame = readSystemHead(srcNode.sessionId); } catch (e) { headFrame = null; }
          }
          // 版本分叉：节点带 {branchingTurnIndex, branchingVersionIndex} → 解析回合/版本，
          // seed = 继承前缀 + 版本消息（buildVersionSeedEvents 交 buildBranchTranscriptSeed 包裹）。
          if (Number.isInteger(node.branchingTurnIndex) && Number.isInteger(node.branchingVersionIndex)) {
            const rv = resolveVersionBranch(msgEvents, node.branchingTurnIndex, node.branchingVersionIndex);
            if (rv.ok) {
              seedInfo = buildBranchTranscriptSeed(buildVersionSeedEvents(msgEvents, rv.cutCount, rv.versionEvent), rv.cutCount + 1, headFrame);
            } else {
              seedInfo = null;
              if (logger && typeof logger.warn === 'function') {
                logger.warn(`[dsh-tree-session] 版本分叉解析失败（降级无 seed 物化）：${rv.message}`);
              }
            }
          } else {
            const cut = computeInheritCut(msgEvents, node.branchingSourceMessageId);
            seedInfo = buildBranchTranscriptSeed(msgEvents, cut, headFrame);
          }
          if (seedInfo) {
            seedSourceSessionId = srcNode.sessionId;
            if (seedInfo.headSource === 'synthetic' && logger && typeof logger.warn === 'function') {
              logger.warn(`[dsh-tree-session] 源卡系统头帧不可读——seed 合成占位头帧（protected-head 读回要求）`);
            }
          }
          else seedInfo = null;
        }
      } catch (e) {
        seedInfo = null;
        if (logger && typeof logger.warn === 'function') {
          logger.warn(`[dsh-tree-session] seed 构造失败（降级无 seed 物化）：${(e && e.message) || e}`);
        }
      }
    }
  }
  if (seedInfo) {
    meta.isSeeded = true;
    if (logger && typeof logger.info === 'function') {
      logger.info(`[dsh-tree-session] 分支卡数据级继承：节点 ${nodeId} ← 源卡 ${seedSourceSessionId} 继承 ${seedInfo.stats.users + seedInfo.stats.assistants} 条消息（cut=${node.branchingSourceMessageId ?? '（默认=继承到最新）'}，seed ${seedInfo.seed.length} 事件）`);
    }
  }
  // agentOptions：默认模型选择（agentDefaultModel.currentSelection）。
  // 不传则 agents.create 出来的 agent 无 provider/model，用户发消息即
  // 「has no provider/model」运行失败。
  const createOpts = { sessionId, meta };
  if (seedInfo) {
    // DSH 原生 fork 通道（实证 dsh-agent-loop createAgent → sessionData.create）：
    // seed 随创建原子物化（checkSessionLog + surface replay fail-fast，见 lib/seed.js 头注）。
    createOpts.seed = seedInfo.seed;
    createOpts.inheritedEventCount = seedInfo.inheritedEventCount;
    createOpts.parentSource = { sessionId: seedSourceSessionId, endSeq: seedInfo.inheritedEventCount };
  }
  if (modelSelection && modelSelection.provider && modelSelection.model) {
    createOpts.agentOptions = {
      provider: modelSelection.provider,
      model: modelSelection.model,
      ...(modelSelection.reasoningEffort ? { reasoningEffort: modelSelection.reasoningEffort } : {}),
    };
  }
  const handle = await agents.create(createOpts);
  const realId = (handle && handle.agent && handle.agent.id) || sessionId;
  // inheritSeed 标记：turn-model.collectRealTurns 据此（配合 node.createdAt）滤掉 seed
  // 继承段——注入（context-blocks）/回合标题（auto-context）/卡片标题（card-title）/
  // 项目记忆（project-memory）统一口径区分「transcript 已在 log」（数据级）与无 seed 降级。
  store.setNodeSession(workspace, treeId, nodeId, realId, seedInfo ? { inheritSeed: true } : {});
  if (logger && typeof logger.info === 'function') {
    logger.info(`[dsh-tree-session] 卡片会话已物化：节点 ${nodeId} → ${realId}（父会话 ${parentSession ?? '无'}）`);
  }
  // preset 栈跟选择面（agentPresets.select），创建头 agentPreset 是冻结创建事实不驱动栈
  //（子卡会话跑默认栈无 tree 工具）。物化后显式 select；失败降级默认栈+warn 不阻塞物化。
  // selectPreset 失败不静默——节点打 stackNeedsHeal 标记（PATCHABLE_FIELDS
  // 白名单）+ diagLog，唯一 heal 任务（healAgentStackDelayed / boot 扫）负责修；静默 SKIP 会致
  // 卡片静默跑默认栈（无 tree 工具、无注入）。
  if (typeof selectPreset === 'function') {
    let selResult = null;
    try { selResult = await selectPreset(realId, agentPreset); } catch (e) {
      diagLog('sessions', `selectPreset threw（子卡保持默认栈）：${String((e && e && e.message) || e)}`);
      selResult = { ok: false, reason: String((e && e.message) || e) };
    }
    if (selResult && selResult.ok === false) {
      try { store.updateNode(workspace, treeId, nodeId, { stackNeedsHeal: true }); } catch { /* 标记失败不阻塞 */ }
      diagLog('sessions', `stackNeedsHeal marked（node ${nodeId} ← ${realId.slice(8, 16)}）：${selResult.reason}`);
      if (logger && typeof logger.warn === 'function') logger.warn(`[dsh-tree-session] preset select 失败（已打 stackNeedsHeal，待 heal）：${selResult.reason}`);
    }
  }
  return realId;
}
