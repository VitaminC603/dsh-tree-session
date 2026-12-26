// dsh-tree-session · Host 数据 API（客户端画布面板的数据面）

// 注册面机制（精确路由注册 + rpc.call 信封 + 响应解包）：
//   host:  ctx.connection.fetch.register({ path: '/api/tree-session/<ep>', methods:['POST'],
//          requestBody:'buffered', fetch })   ← 精确 Connection 路由，继承 /api 认证与 Host/Origin 栅栏
//   client: ctx.connection.rpc.call('/api', 'tree-session/<ep>', payload)
//          → POST api/tree-session/<ep>，信封 {type:'client-request', rpcId, method, payload}
//   响应:  Response.json({type:'server-response', rpcId, result:{ok:true, value: reply}})
//          reply = {ok:true, value} | {ok:false, error:string, code}
//          （外层恒 ok:true，client 解包 outer.value 得 reply——与 rpc.ts parseConnectionResponse 兼容）

// RPC host 注册面 = fetch.register 精确路由（rpc.call('/api', …) 的正确注册面）。

// /tree 命令走 renderTreeStatusText（人读摘要，
// 模型上下文唯一构造面是 session.js renderInjectedContext）。
import { resolveTreeContext, materializeNodeSession } from './sessions.js';
import { makeSideAskHandlers, makeSelectPresetCallback } from './sideask.js';
import { createLiveRelay } from './live-relay.js';
import { resolveService } from './svc-resolve.js';

//  旁问强度档位 live 适配：
// 档位来源=当前选择模型的 provider config reasoningEfforts 映射键（per-model，实证
// off/low/high/max 无 medium；DSH describableReasoningLevel 校验档位支持）。读不到映射回退固定六槽。
const EFFORT_FALLBACK = ['default', 'off', 'low', 'medium', 'high', 'max'];
function supportedEffortSlots(ctx) {
  try {
    const dm = resolveService(ctx, 'agentDefaultModel');
    const sel = dm && typeof dm.currentSelection === 'function' ? dm.currentSelection() : null;
    if (!sel || !sel.provider) return { slots: EFFORT_FALLBACK, model: null, mapped: false };
    const cfgSvc = resolveService(ctx, 'config');
    const synced = cfgSvc && typeof cfgSvc.resolveConfigByPackage === 'function' ? cfgSvc.resolveConfigByPackage('@deepseek-ai/dsh-llm-pi-ai') : null;
    const cfg = synced ? (synced.value ?? synced.current ?? synced) : null;
    const prov = cfg && cfg.providers ? cfg.providers[sel.provider] : null;
    const models = prov && Array.isArray(prov.models) ? prov.models : [];
    const m = models.find((x) => x && x.id === sel.model);
    const keys = m && m.reasoningEfforts && typeof m.reasoningEfforts === 'object' ? Object.keys(m.reasoningEfforts) : [];
    if (!keys.length) return { slots: EFFORT_FALLBACK, model: sel.model, mapped: false };
    return { slots: ['default', ...keys], model: sel.model, mapped: true };
  } catch { return { slots: EFFORT_FALLBACK, model: null, mapped: false }; }
}

// preset 选择面闭包统一归 lib/sideask.js makeSelectPresetCallback
//（api.js 物化路与 sideask 管线同一闭包）。

// 活组成治愈：boot 清扫摸不到懒物化 agent（boot 时 agents.list 空）；卡会话进活
// = open-node 后 navigate/retain，延迟重试等 agent 活→composedPreset≠tree→补 select（diag 留痕）。
// 补选成功（或本就 tree）时清节点 stackNeedsHeal 标记（nodeRef 注入）——
// 标记由 materializeNodeSession 在 selectPreset 失败时打，唯一 heal 任务负责修与清。
function healAgentStackDelayed(ctx, sessionId, attempts = 10, nodeRef = null) {
  const clearHealMark = () => {
    if (!nodeRef) return;
    try { nodeRef.store.updateNode(nodeRef.workspace, nodeRef.treeId, nodeRef.nodeId, { stackNeedsHeal: false }); } catch { /* ignore */ }
  };
  const tick = (n) => {
    try {
      const prop = (c, k) => { try { return c ? c[k] : undefined; } catch { return undefined; } };
      const agents = prop(ctx, 'agents');
      const presets = prop(ctx, 'agentPresets');
      const agent = agents && typeof agents.get === 'function' ? agents.get(sessionId) : null;
      if (!agent) {
        if (n === attempts) diagLog('heal', `exhausted ${String(sessionId).slice(8, 16)}（窗口内 agent 未活：agents=${agents ? 'ok' : 'NULL'}）`);
        if (n > 0) setTimeout(() => tick(n - 1), 500);
        return;
      }
      if (!presets || typeof presets.composedPreset !== 'function' || typeof presets.select !== 'function') {
        diagLog('heal', `no-presets ${String(sessionId).slice(8, 16)}（presets=${presets ? 'obj' : 'NULL'}）`);
        return;
      }
      let cur = null;
      try { cur = presets.composedPreset(agent.ctx ?? agent); } catch { cur = null; }
      if (cur === 'tree') { diagLog('heal', `skip ${String(sessionId).slice(8, 16)}（composed=tree）`); clearHealMark(); return; }
      presets.select(agent, 'tree').then(
        (c) => { diagLog('heal', `${String(sessionId).slice(8, 16)}: composed was=${cur ?? 'null'} → ${c}`); clearHealMark(); },
        (e) => diagLog('heal', `ERR ${String(sessionId).slice(8, 16)} (was=${cur ?? 'null'}): ${String((e && e.message) || e)}`),
      );
    } catch (e) { diagLog('heal', `tick ERR ${String(sessionId).slice(8, 16)}: ${String((e && e.message) || e)}`); }
  };
  tick(attempts);
}
import { diagLog, diagLogPath } from './diag.js';
// id 入口校验纯函数（store.js 导出；不依赖 store 实例——needStrings 是模块级函数，
// 而 store 是 registerRoutes 的参数注入，模块作用域取不到）。
import { isValidTreeId, isValidNodeId, isValidSessionId } from './store.js';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const CHANNEL = '/api';
const PREFIX = 'tree-session/';

function safeGet(ctx, key) {
  try { return ctx ? ctx[key] : undefined; } catch { return undefined; }
}

function findConnection(ctx) {
  const direct = safeGet(ctx, 'connection');
  if (direct) return direct;
  if (ctx && typeof ctx.get === 'function') {
    try { const c = ctx.get('connection'); if (c) return c; } catch { /* ignore */ }
  }
  const ws = safeGet(ctx, 'webServer');
  if (ws && ws.connection) return ws.connection;
  return undefined;
}

function findAgents(ctx) {
  const direct = safeGet(ctx, 'agents');
  if (direct) return direct;
  if (ctx && typeof ctx.get === 'function') {
    try { return ctx.get('agents'); } catch { return undefined; }
  }
  return undefined;
}

// 活跃 agent 会话集合（best-effort）——agents.list() 运行态探测。
// DSH 各版本 agent 状态字段不一（state/running/status），防御性取存在者；探不到运行态
// 返回空集 → tree-thinking 回落日志启发式（session-log-store 缓存化后代价已低）。
function collectActiveSessionIds(ctx) {
  const out = new Set();
  try {
    const agents = findAgents(ctx);
    if (!agents || typeof agents.list !== 'function') return out;
    for (const agent of agents.list() || []) {
      if (!agent || typeof agent !== 'object') continue;
      const sess = agent.session ?? agent;
      const sid = sess && (sess.id ?? agent.id);
      const st = agent.state ?? agent.running ?? agent.status ?? (sess && sess.state);
      const active = st === 'running' || st === 'active' || st === true
        || (typeof st === 'string' && /run|active|stream/i.test(st));
      if (active && typeof sid === 'string' && sid) out.add(sid);
    }
  } catch { /* 探测失败 → 空集，启发式兜底 */ }
  return out;
}

// 默认模型选择（host agentDefaultModel 服务）。物化子会话时传 agentOptions，
// 否则子 agent 无 provider/model，发消息即运行失败。
function defaultModelSelection(ctx) {
  try {
    let dm = safeGet(ctx, 'agentDefaultModel');
    if (!dm && ctx && typeof ctx.get === 'function') {
      try { dm = ctx.get('agentDefaultModel'); } catch { dm = undefined; }
    }
    return dm && typeof dm.currentSelection === 'function' ? dm.currentSelection() : null;
  } catch { return null; }
}

// llm 服务解析（与 index.js resolveService(ctx,'llm') 同语义）：run-digest 端点用。
function resolveLlm(ctx) {
  try {
    const s = safeGet(ctx, 'llm');
    if (s) return s;
  } catch { /* ignore */ }
  try { return ctx && typeof ctx.get === 'function' ? ctx.get('llm') : undefined; } catch { return undefined; }
}

function rpcError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// 分支点惰性重写（读时）：数据面入口各跑一次（幂等、低频）。
// 失败只 warn 不阻塞数据面（rewriteStaleRefs 内部已有兜底，此处双保险）。
function runBranchRewrite(store, workspace, treeId, logger) {
  try {
    const rw = rewriteStaleRefs(store, workspace, treeId);
    if (rw.changed > 0 && logger && typeof logger.info === 'function') {
      const detail = rw.rewrites.map((r) => `${r.nodeId}.${r.field}: ${r.from} → ${r.to === null ? 'null' : r.to}`).join('; ');
      logger.info(`[dsh-tree-session] 分支点惰性重写（${treeId}）：${rw.changed} 节点——${detail}`);
    }
    return rw;
  } catch (e) {
    if (logger && typeof logger.warn === 'function') {
      logger.warn(`[dsh-tree-session] 分支点惰性重写失败（已忽略，不阻塞数据面）：${(e && e.message) || e}`);
    }
    return { changed: 0, rewrites: [] };
  }
}

function needStrings(payload, fields) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const out = {};
  for (const f of fields) {
    const v = p[f];
    if (typeof v !== 'string' || !v) throw rpcError('invalid_input', `${f} 必填（字符串）`);
    // 入口白名单校验——防 ../ 穿越（treeId='../../x' 可让 removeTree 递归删
    // .dsh-trees 之外目录）与畸形 id。store.treeDir 另有解析后穿越断言（双保险）。校验函数为 store.js 导出的纯函数（模块级直接导入）。
    if (f === 'treeId' && !isValidTreeId(v)) throw rpcError('invalid_input', `treeId 形态非法：${v}`);
    if (f === 'nodeId' && !isValidNodeId(v)) throw rpcError('invalid_input', `nodeId 形态非法：${v}`);
    if (f === 'sessionId' && !isValidSessionId(v)) throw rpcError('invalid_input', `sessionId 形态非法：${v}`);
    out[f] = v;
  }
  return out;
}

// 工作区清单：workspaceRegistry 优先，config.workspaceRoots 兜底。
// registry 解析必须带 ctx.get 兜底：本插件只硬 inject tools，workspaceRegistry 未注入时
// 属性访问抛错（cordis 上下文代理），safeGet 吞掉后 registry=undefined → 树清单恒空。
function resolveRegistry(ctx) {
  const direct = safeGet(ctx, 'workspaceRegistry');
  if (direct) return direct;
  if (ctx && typeof ctx.get === 'function') {
    try { return ctx.get('workspaceRegistry'); } catch { return undefined; }
  }
  return undefined;
}

export function resolveWorkspaces(ctx, config) {
  const out = [];
  const seen = new Set();
  const registry = resolveRegistry(ctx);
  const registryFound = !!(registry && typeof registry.list === 'function');
  try {
    if (registryFound) {
      for (const ws of registry.list() || []) {
        if (ws && typeof ws.path === 'string' && ws.path && !seen.has(ws.path)) {
          seen.add(ws.path);
          out.push({ workspace: ws.path, workspaceTitle: typeof ws.title === 'string' && ws.title ? ws.title : ws.path });
        }
      }
    }
  } catch { /* ignore */ }
  if (Array.isArray(config.workspaceRoots)) {
    for (const p of config.workspaceRoots) {
      if (typeof p === 'string' && p && !seen.has(p)) {
        seen.add(p);
        out.push({ workspace: p, workspaceTitle: p });
      }
    }
  }
  return { workspaces: out, registryFound };
}

// 会话消息读取抽到 lib/message-io.js（带 id，供分支继承 transcript 注入复用）。
import { readSessionMessages, readSessionMessageEvents, readSessionTurnEnded, readSessionThinking } from './message-io.js';
import { syncSessionTitle } from './session-title-sync.js';
import { resolveVersionBranch } from './branch-version.js';
import { readLatestDigest, DIGEST_PERIODS, resolveDigestPeriod } from './digest.js';
// 卡片标题 AI 生成：card-title.js 编排（gen-card-title 手动按钮端点用）。
// shouldAutoTitle 判据的 open-node 自动触发块已移除——卡片标题只由 auto-context 回合流水线触发。
import { generateCardTitle } from './card-title.js';
// 分支点/源回合消息删除重写（读时惰性）：get-tree / tree-state 入口各跑一次。
import { rewriteStaleRefs } from './branch-rewrite.js';
// run-digest 经树级作业队列（与 auto-context 共享，per-tree 串行 + 并发上限 + signal）。
import { runDistillationQueued } from './distill.js';
// 工作区治理（prune.js）：登记注销/空白 side 清扫（sweep-blank-card-sessions/release-card-session 用）。
// pruneStale/scanOrphans/cleanupOrphans 不经 api 暴露（index.js apply 时直接调 prune.js 函数本体治理）。
import {
  detachSessionFromRegistry,
  sweepBlankSideOrphans,
} from './prune.js';
// 统一删除前会话处置——cancel→wait→unindex→detach→deleteArtifacts→unregister。
// 所有删除入口（delete-node/delete-tree）改调它；取消失败记入返回结果不吞。
import { disposeSessions } from './session-disposer.js';

// 会话是否在盘上真实存在。统一走 session-log-store
//（DSH_HOME 优先、sid→path 索引）。
// 空目录（跨机迁移未导入会话文件）视同不存在——locateSession 只认 session.v4.jsonl.zstd。
import { sessionFileExists as sessionFileExistsOnDisk } from './session-log-store.js';
function sessionExistsOnDisk(sessionId) {
  return sessionFileExistsOnDisk(sessionId);
}

// agents.create 出来的会话不自动进 workspace 账户登记（侧栏不可见、openSession 解析不到落 hero）。
// 登记面随 DSH 版本漂移（rc.4 实证）：attachSession/insertSessionBefore/unarchiveSession
// 均为 workspace 实体方法（insertSessionBefore 位置参数 (sessionId, beforeSessionId)）；
// controller 对象参数形态 {workspaceId, sessionId} 不在实体面提供。
// 实体解析弃精确 path 匹配（本环境不可见字符漂移致 ===/resolveByPath 漏配，实证 no-ws-match），
// 改 registry.list()/controller.list() 宽松路径匹配。机制顺序：entity.attachSession →
// entity.insertSessionBefore(sid, null) → controller 参数形态 → unarchiveSession+attach 兜底。
// 幂等容错：已登记/失败只 warn；失败原因全进 reason（诊断纪律留痕）。
async function attachSessionToWorkspace(ctx, workspace, sessionId, logger) {
  const registry = resolveRegistry(ctx);
  let controller;
  try { controller = ctx.get('workspaceController'); } catch { controller = undefined; }
  const attempts = [];
  const norm = (s) => String(s || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const target = norm(workspace);
  const entities = [];
  try {
    if (registry && typeof registry.list === 'function') {
      const list = await registry.list();
      for (const w of list || []) if (w && typeof w === 'object') entities.push(w);
    }
  } catch (e) { attempts.push('registry.list threw: ' + String((e && e.message) || e)); }
  if (!entities.length && controller && typeof controller.list === 'function') {
    try {
      for (const w of (await controller.list()) || []) if (w && typeof w === 'object') entities.push(w);
    } catch (e) { attempts.push('controller.list threw: ' + String((e && e.message) || e)); }
  }
  // 宽松路径匹配：双向 includes（大小写/分隔符/尾斜杠归一后），抗不可见字符漂移。
  const ws = entities.find((w) => {
    const p = norm(w && w.path);
    if (!p || !target) return false;
    return p === target || p.includes(target) || target.includes(p);
  });
  if (!ws) {
    const reason = 'no-ws-match:' + attempts.join(';') + ':entities=' + entities.length;
    if (logger && typeof logger.warn === 'function') logger.warn(`[dsh-tree-session] 卡片会话 ${sessionId} 挂载工作区失败：${reason}`);
    return { ok: false, reason };
  }
  // 机制1：entity.attachSession（session controller 自身登记路径用同方法）。
  if (typeof ws.attachSession === 'function') {
    try {
      await ws.attachSession(sessionId);
      return { ok: true, via: 'ws.attachSession', attempts };
    } catch (e) { attempts.push('ws.attachSession threw: ' + String((e && e.message) || e)); }
  } else attempts.push('ws.attachSession missing');
  // 机制2：entity.insertSessionBefore(sessionId, beforeSessionId)（rc.4 位置参数形态）。
  if (typeof ws.insertSessionBefore === 'function') {
    try {
      await ws.insertSessionBefore(sessionId, null);
      return { ok: true, via: 'entity.insertSessionBefore', attempts };
    } catch (e) { attempts.push('entity.insertSessionBefore threw: ' + String((e && e.message) || e)); }
  } else attempts.push('entity.insertSessionBefore missing');
  // 机制3：controller.insertSessionBefore({workspaceId, sessionId}) 对象参数形态（兼容保留）。
  if (controller && typeof controller.insertSessionBefore === 'function' && ws.id) {
    try {
      await controller.insertSessionBefore({ workspaceId: ws.id, sessionId });
      return { ok: true, via: 'controller.insertSessionBefore', attempts };
    } catch (e) { attempts.push('controller.insertSessionBefore threw: ' + String((e && e.message) || e)); }
  } else attempts.push('controller.insertSessionBefore missing');
  // 机制4：unarchive 兜底（若该会话曾被归档，先解档再 attach）。
  if (typeof ws.unarchiveSession === 'function') {
    try { await ws.unarchiveSession(sessionId); attempts.push('unarchive ok'); } catch (e) { attempts.push('unarchive threw: ' + String((e && e.message) || e)); }
    if (typeof ws.attachSession === 'function') {
      try {
        await ws.attachSession(sessionId);
        return { ok: true, via: 'ws.unarchive+attach', attempts };
      } catch (e) { attempts.push('unarchive+attach threw: ' + String((e && e.message) || e)); }
    }
  } else attempts.push('ws.unarchiveSession missing');
  const reason = 'attach-failed:' + attempts.join(';');
  if (logger && typeof logger.warn === 'function') logger.warn(`[dsh-tree-session] 卡片会话 ${sessionId} 挂载工作区失败：${reason}`);
  return { ok: false, reason };
}

// 物化+挂载单一通路——materialize 端点与 open-node 共用
//（agents.create→selectPreset→attach→syncSessionTitle 一条路）。attach 统一走
// attachSessionToWorkspace（insertSessionBefore 优先、ws.attachSession 兜底）。
// selectPreset 失败由 materializeNodeSession 打 stackNeedsHeal 标记，heal 任务修。
async function materializeAndAttach({ ctx, store, config, logger, workspace, treeId, nodeId, nodeTitle }) {
  const agents = findAgents(ctx);
  const sessionId = await materializeNodeSession({
    store, agents, workspace, treeId, nodeId,
    agentPreset: typeof config.cardAgentPreset === 'string' ? config.cardAgentPreset : 'tree',
    modelSelection: defaultModelSelection(ctx),
    logger,
    selectPreset: makeSelectPresetCallback(ctx),
  });
  // 物化后会话名同步节点标题。
  void syncSessionTitle(ctx, sessionId, nodeTitle);
  // attach 统一走 attachSessionToWorkspace。
  const attach = await attachSessionToWorkspace(ctx, workspace, sessionId, logger);
  return { sessionId, attach };
}

// 会话文件 header cwd 解析 workspace（host 未 inject sessions 服务时的兜底；扫 ~/.dsh/sessions/<slug>/<sid>/）。
// new-tree 端点移除（禁新建树决定）后本函数失去唯一调用方，随之移除。

export function registerTreeApi(ctx, { store, config = {}, logger, jobs = null, configManager = null } = {}) {
  const connection = findConnection(ctx);
  if (!connection || !connection.fetch || typeof connection.fetch.register !== 'function') {
    if (logger && typeof logger.warn === 'function') {
      logger.warn('[dsh-tree-session] connection.fetch 不可用，树面板数据 API 未注册（客户端画布将显示错误提示）');
    }
    // 兜底：connection 稍后挂载时用 inject 回调补注册。
    const inject = ctx && ctx.inject;
    if (typeof inject === 'function') {
      try {
        inject(['connection'], (late) => {
          registerRoutes(safeGet(late, 'connection') || findConnection(ctx), store, config, logger, ctx, jobs, configManager);
        });
      } catch { /* ignore */ }
    }
    return () => {};
  }
  return registerRoutes(connection, store, config, logger, ctx, jobs, configManager);
}

function registerRoutes(connection, store, config, logger, ctx, jobs = null, configManager = null) {
  if (!connection || !connection.fetch || typeof connection.fetch.register !== 'function') return () => {};
  const disposers = [];

  // 旁问 live 中继：host 订阅 agent/assistant-stream
  // 折 delta 进内存缓冲；sideask-live 端点供小窗 350ms 轮询拼 token 级流式（源边界）。
  const liveRelay = createLiveRelay(logger);
  liveRelay.subscribe(ctx);
  disposers.push(() => liveRelay.dispose());

  // 配置单源——configManager.getConfig()（volatile 视图优先 + live 源
  // 补缺）；回退路径（单测直传 config）：apply config 快照。handler 一律调用时读取
  //（保存后恒新鲜；settings-save 成功 → root 入口 invalidateLive）。
  const readConfig = () => {
    if (configManager && typeof configManager.getConfig === 'function') {
      try { return configManager.getConfig(); } catch { /* 回落 apply config */ }
    }
    return config;
  };

  // 旁问管线：端点工厂，
  // api.js 作用域 helper 注入避免循环 import（sideask.js 不反向依赖 api.js）。
  // configManager 透传——sideask 的 sideAskEffort/cardAgentPreset/workspaceRoots
  // 经统一 getConfig() 调用时读取。
  const sideAskHandlers = makeSideAskHandlers({
    store, ctx, config, logger, live: liveRelay, configManager,
    helpers: {
      findAgents, defaultModelSelection, resolveWorkspaces,
      attachSessionToWorkspace, rpcError, needStrings, supportedEffortSlots,
    },
  });

  const endpoints = {
    // 树清单（跨工作区扫描 .dsh-trees/）
    'list-trees': async () => {
      const trees = [];
      const debug = { registryFound: false, workspaces: [], scanErrors: [] };
      const resolved = resolveWorkspaces(ctx, config);
      debug.registryFound = resolved.registryFound;
      for (const w of resolved.workspaces) {
        debug.workspaces.push(w.workspace);
        try {
          for (const t of store.listTreesInWorkspace(w.workspace)) {
            trees.push({ ...t, workspace: w.workspace, workspaceTitle: w.workspaceTitle });
          }
        } catch (e) {
          debug.scanErrors.push({ workspace: w.workspace, error: String((e && e.message) || e) });
          if (logger && typeof logger.warn === 'function') {
            logger.warn(`[dsh-tree-session] 扫描工作区失败（${w.workspace}）：${(e && e.message) || e}`);
          }
        }
      }
      return { trees, debug };
    },

    // 整棵树（归一化后节点全字段 + 产物清单 + 全局提炼数）
    'get-tree': async (payload) => {
      const { workspace, treeId } = needStrings(payload, ['workspace', 'treeId']);
      if (!store.treeExists(workspace, treeId)) throw rpcError('tree_not_found', `树不存在：${treeId}`);
      // 分支点惰性重写（读时）：入口跑一次（幂等、低频），返回的结构带重写后字段。
      runBranchRewrite(store, workspace, treeId, logger);
      const structure = store.treeStructure(workspace, treeId);
      let artifacts = [];
      try { artifacts = store.listArtifacts(workspace, treeId); } catch { /* ignore */ }
      let globalCount = 0;
      try { globalCount = (store.listGlobal(workspace) ?? []).length; } catch { /* ignore */ }
      return { structure, artifacts, globalCount };
    },

    // 节点元数据更新（title/summary/position/brightness/isFavorite/isUnread/sessionId/kind）
    'update-node': async (payload) => {
      const { workspace, treeId, nodeId } = needStrings(payload, ['workspace', 'treeId', 'nodeId']);
      // 树存在前置检查（与 delete-node/delete-tree 同口径）——
      // 无前置时 mutateTree 缺省 create=true 会对已删树重命名/收藏先建游离空树再抛
      // 「节点不存在」，空树永久落盘（根会话在盘 → 级联扫永不收走）。
      if (!store.loadTree(workspace, treeId)) throw rpcError('tree_not_found', `树不存在：${treeId}`);
      const patch = payload && typeof payload.patch === 'object' && payload.patch ? payload.patch : {};
      const node = store.updateNode(workspace, treeId, nodeId, patch);
      // 节点标题同步：重命名节点时绑定会话名同步。
      if (patch && typeof patch.title === 'string' && node && node.sessionId) {
        void syncSessionTitle(ctx, node.sessionId, patch.title);
      }
      return { node };
    },

    // 手动 links：link-card / unlink-card。
    // 存在性校验（两端节点必须存在）+ 对称幂等（重复 link/unlink no-op 不写盘）。
    // links 不是关系边：不参与删除级联闭包——delete-node 只清 links 引用（store.deleteNode 实现）。
    // UI 入口：树面板节点右键菜单「关联卡片…」/「取消关联」（client/src/components/tree-panel.js linkCard）；agent 侧写面工具未提供。
    'link-card': async (payload) => {
      const { workspace, treeId, nodeId, targetId } = needStrings(payload, ['workspace', 'treeId', 'nodeId', 'targetId']);
      if (!store.treeExists(workspace, treeId)) throw rpcError('tree_not_found', `树不存在：${treeId}`);
      const tree = store.loadTree(workspace, treeId);
      if (!tree.nodes[nodeId]) throw rpcError('node_not_found', `节点不存在：${nodeId}`);
      if (!tree.nodes[targetId]) throw rpcError('node_not_found', `节点不存在：${targetId}`);
      if (nodeId === targetId) throw rpcError('invalid_input', '不能自链接');
      return store.linkNodes(workspace, treeId, nodeId, targetId);
    },
    'unlink-card': async (payload) => {
      const { workspace, treeId, nodeId, targetId } = needStrings(payload, ['workspace', 'treeId', 'nodeId', 'targetId']);
      if (!store.treeExists(workspace, treeId)) throw rpcError('tree_not_found', `树不存在：${treeId}`);
      const tree = store.loadTree(workspace, treeId);
      if (!tree.nodes[nodeId]) throw rpcError('node_not_found', `节点不存在：${nodeId}`);
      if (!tree.nodes[targetId]) throw rpcError('node_not_found', `节点不存在：${targetId}`);
      if (nodeId === targetId) throw rpcError('invalid_input', '不能自链接');
      return store.unlinkNodes(workspace, treeId, nodeId, targetId);
    },

    // set-positions / materialize 端点未提供——client 零调用方（物化走 open-node 的 materializeAndAttach 路径）。
    // prune.js 治理函数本体保留（apply 时自动跑）。

    // 侧栏树操作面：
    // child=parentId+depth+1；parallel(divergent)=同源同 depth+parallelSourceId；
    // branching=同源同 depth+branchingSourceId(+MessageId； 对齐：START=首条前分叉不继承，
    // 默认分支点=源卡末条消息，null=未解析默认物化时解析)；summary=每卡至多一个。
    // 会话绑定：payload.sessionId（client fork 结果，branching 继承历史）即时绑定；
    // 缺省懒绑定——首次 open-node 前不物化不登记。
    // summary/sourceInfo 去重检查与 addNode 收进同一 mutateTree 写窗口
    //（loadTree→检查→addNode 检查与写之间若有窗口，并发 create-node 可产生重复总结卡）。
    'create-node': async (payload) => {
      const { workspace, treeId, nodeId } = needStrings(payload, ['workspace', 'treeId', 'nodeId']);
      const kind = ['child', 'parallel', 'branching', 'summary'].includes(payload && payload.kind) ? payload.kind : 'child';
      if (!store.treeExists(workspace, treeId)) throw rpcError('tree_not_found', `树不存在：${treeId}`);
      const created = store.mutateTree(workspace, treeId, (tree) => {
        const parent = tree.nodes[nodeId];
        if (!parent) throw rpcError('node_not_found', `父节点不存在：${nodeId}`);
        if (parent.summarySourceId) throw rpcError('summary_leaf', '总结卡不可再派生（总结卡是收拢容器，不再派生）');
        if (kind === 'summary') {
          const existing = Object.values(tree.nodes).find((n) => n && n.summarySourceId === nodeId);
          if (existing) return { existing };
        }
        // 选区去重跳卡：child 创建带
        // payload.sourceInfo → 先本树内查去重；同选区 child 卡已存在 → 返回既有节点
        // （existed:true，client 按 summary existed 语义跳转该卡）；未命中 → 带 sourceInfo 创建。
        if (kind === 'child' && payload.sourceInfo && typeof payload.sourceInfo === 'object') {
          const hit = Object.values(tree.nodes).find((n) => n && n.sourceInfo && store.sourceInfoMatch(n.sourceInfo, payload.sourceInfo));
          if (hit) return { existing: hit };
        }
        const opts = { parentId: nodeId };
        if (typeof payload.title === 'string' && payload.title.trim()) opts.title = payload.title.trim();
        // sourceInfo 透传（仅 kind=child 有选区语义；发散/分支的选区面是 sourceFocus）。
        if (kind === 'child' && payload.sourceInfo && typeof payload.sourceInfo === 'object') opts.sourceInfo = payload.sourceInfo;
        if (kind === 'parallel') {
          opts.parentId = null; // 发散=同源同层，不挂父子层级
          opts.depth = parent.depth;
          opts.parallelSourceId = nodeId;
          if (typeof payload.sourceMessageId === 'string' && payload.sourceMessageId) opts.parallelSourceMessageId = payload.sourceMessageId;
          if (payload.sourceFocus && typeof payload.sourceFocus === 'object') opts.sourceFocus = payload.sourceFocus;
        } else if (kind === 'branching') {
          opts.parentId = null; // 分支=同源同层+继承历史到分支点
          opts.depth = parent.depth;
          opts.branchingSourceId = nodeId;
          // 默认分支点：显式 sourceMessageId（含 'START'=首条前分叉不继承）原样透传；
          // 未指定 → 解析源卡末条消息 id（通用形态默认=末条消息）；
          // 源卡未物化/无消息 → null（未解析默认：sessions.js 物化时解析「继承到最新」）。
          if (typeof payload.sourceMessageId === 'string' && payload.sourceMessageId) {
            opts.branchingSourceMessageId = payload.sourceMessageId;
          } else {
            let lastId = null;
            if (parent.sessionId) {
              const srcMsgs = readSessionMessages(parent.sessionId);
              if (Array.isArray(srcMsgs)) {
                for (let i = srcMsgs.length - 1; i >= 0; i--) {
                  const id = srcMsgs[i] && srcMsgs[i].id;
                  if (typeof id === 'string' && id) { lastId = id; break; }
                }
              }
            }
            opts.branchingSourceMessageId = lastId;
          }
          // 版本分叉：payload {turnIndex, versionIndex} → 源会话消息解析回合/版本，
          // cutId 覆盖 branchingSourceMessageId + 版本字段落节点（物化时 sessions.js 版本路径）。
          if (Number.isFinite(payload.turnIndex) && Number.isFinite(payload.versionIndex)) {
            if (!parent.sessionId) throw rpcError('invalid_input', '版本分叉需源会话已物化（父节点未绑定会话）');
            const msgEvents = readSessionMessageEvents(parent.sessionId) || [];
            const rv = resolveVersionBranch(msgEvents, payload.turnIndex, payload.versionIndex);
            if (!rv.ok) throw rpcError('invalid_input', rv.message);
            opts.branchingSourceMessageId = rv.cutId;
            opts.branchingTurnIndex = payload.turnIndex;
            opts.branchingVersionIndex = payload.versionIndex;
          }
          if (payload.sourceFocus && typeof payload.sourceFocus === 'object') opts.sourceFocus = payload.sourceFocus;
        } else if (kind === 'summary') {
          opts.parentId = null; // 总结=同源同层
          opts.depth = parent.depth;
          opts.summarySourceId = nodeId;
        }
        const node = store.addNodeToTree(tree, opts);
        return { node };
      }, { create: false });
      if (created.existing) {
        return { node: created.existing, sessionId: created.existing.sessionId ?? null, existed: true };
      }
      // 节点正文文件（与 addNode 同纪律：tree.json 保存后落空 md）。
      store.writeNodeFile(workspace, treeId, created.node.id, '');
      // 懒绑定：空节点会话若立即物化+登记 workspace.sessionIds，
      // 会被「新对话」复用——startSession→createInWorkspace 的 blank 复用条件=blank+已登记+未归档
      // （navigation.ts，无 origin 过滤）→ 新对话直接跳进空节点（面包屑回指树根=「挂靠根节点」观感）。
      // 缺省路径不再物化：node.sessionId=null 直到首次 open-node（点卡）——open-node 的未绑定
      // 物化+attach 路径自愈，跳转不落 hero；空白卡片会话从不进 workspace 登记 → 永不被复用。
      // payload.sessionId（client fork 等外部来源）仍即时绑定+登记（幂等）。
      let sessionId = typeof payload.sessionId === 'string' && payload.sessionId ? payload.sessionId : null;
      let attachCreate = null;
      if (sessionId) {
        store.setNodeSession(workspace, treeId, created.node.id, sessionId);
        attachCreate = await attachSessionToWorkspace(ctx, workspace, sessionId, logger);
      }
      return { node: store.getNode(workspace, treeId, created.node.id), sessionId, kind, needsSession: !sessionId, attach: attachCreate };
    },

    // 蒸馏（三产物编排，共享 lib/distill.js runDistillation——tree_digest 工具同款编排）。
    // 触发面：agent 工具 tree_digest + 用户自排自动化任务（面板手动按钮未提供、周期 schedule 不做）。
    // 本端点保留作 RPC 兼容面（无 treeId=仅 digest）。
    'run-digest': async (payload) => {
      const p = payload && typeof payload === 'object' ? payload : {};
      const workspace = typeof p.workspace === 'string' ? p.workspace : null;
      if (!workspace) throw rpcError('invalid_input', 'workspace 必填');
      const treeId = typeof p.treeId === 'string' && p.treeId ? p.treeId : null;
      const period = DIGEST_PERIODS.includes(p.period) ? p.period : resolveDigestPeriod(readConfig());
      const llm = resolveLlm(ctx);
      if (!llm || typeof llm.stream !== 'function') throw rpcError('llm_unavailable', 'llm 服务不可用，无法蒸馏');
      // 统一 getConfig() 读（保存后恒新鲜）；复制防污染共享配置。
      const cfg = Object.assign({}, readConfig(), { digestPeriod: period });
      const sel = defaultModelSelection(ctx);
      if (sel && sel.provider && sel.model) { cfg.consultProvider = sel.provider; cfg.consultModel = sel.model; }
      // 经树级作业队列执行（与 auto-context 共享队列；无队列时内联）。
      return await runDistillationQueued({ jobs, llm, config: cfg, workspace, treeId });
    },
    'latest-digest': async (payload) => {
      const p = payload && typeof payload === 'object' ? payload : {};
      const workspace = typeof p.workspace === 'string' ? p.workspace : null;
      if (!workspace) throw rpcError('invalid_input', 'workspace 必填');
      const period = DIGEST_PERIODS.includes(p.period) ? p.period : resolveDigestPeriod(readConfig());
      const d = readLatestDigest(workspace, period);
      return d ? { name: d.name, period: d.period, createdAt: d.createdAt, title: d.title } : null;
    },

    // diag：
    // client 诊断不再进面板 UI——dbgLog → rpc('diag') → 追加 ~/.dsh/tree-diag.log（一行一条，截 300 字）。
    // host ctx.logger 无落盘 sink（APPDATA logs 仅 crash-*），此文件=agent 可 grep 的后端通道。
    'diag': async (payload) => {
      try {
        const text = String((payload && payload.text) || '').slice(0, 300);
        if (text) {
          // 路径走 diag.js diagLogPath()（DSH_HOME 优先）。
          fs.appendFileSync(diagLogPath(), `[${new Date().toISOString()}] ${text}\n`);
        }
      } catch { /* 诊断通道不得抛错 */ }
      return { ok: true };
    },

    // 卡片标题 AI 生成。
    // 卡片标题：手动按钮 force:true（显式点击=意图，可覆盖手动命名）；
    // titleManual 门只挡自动路径（open-node cardTitleAuto，判据 shouldAutoTitle）。
    // LLM 不可用/无产出 → 兜底末条消息首 15 字（同纪律）；root 不走 AI 标题。
    'gen-card-title': async (payload) => {
      const { workspace, treeId, nodeId } = needStrings(payload, ['workspace', 'treeId', 'nodeId']);
      const llm = resolveLlm(ctx);
      // 统一 getConfig() 读（复制防污染共享配置）。
      const cfg = Object.assign({}, readConfig());
      const sel = defaultModelSelection(ctx);
      if (sel && sel.provider && sel.model) { cfg.consultProvider = sel.provider; cfg.consultModel = sel.model; }
      const r = await generateCardTitle({ store, llm, config: cfg, workspace, treeId, nodeId, force: !!(payload && payload.force) });
      // AI 标题成功 → 绑定会话名同步（=新节点标题）。
      if (r && r.ok) {
        const n = store.getNode(workspace, treeId, nodeId);
        if (n && n.sessionId) void syncSessionTitle(ctx, n.sessionId, r.title);
      }
      return r;
    },

    // 点卡跳转：返回应打开的会话 id；未绑定/陈旧绑定（盘上不存在）自愈重物化；顺带设活跃。
    // 写窗口收口——清未读/陈旧解绑/设活跃全在一次 mutateTree 同步完成
    //（updateNode→await materialize→setActiveNode 若把 await 夹在两次 store 调用之间，
    // 并发打开同一节点会互相覆盖）。物化/attach 等异步操作移到写窗口之后（其内部 store 调用各自原子）。
    // 未绑定路径走 materializeAndAttach 单一路径（与 materialize 端点共用）。
    // 自动标题触发块移除——卡片标题只由 auto-context 回合流水线（或手动 force）触发。
    'open-node': async (payload) => {
      const { workspace, treeId, nodeId } = needStrings(payload, ['workspace', 'treeId', 'nodeId']);
      // 树存在前置检查（与 delete-node/delete-tree 同口径）——另一标签页 delete-tree 后
      // 本面板 sel 仍指向旧 treeId，点卡必须报 tree_not_found，而非 mutateTree 缺省 create=true
      // 重建游离空树。store.mutateTree 缺省 create:false 为第二道防线。
      if (!store.loadTree(workspace, treeId)) throw rpcError('tree_not_found', `树不存在：${treeId}`);
      // 当前活跃会话的绑定永不自动解绑（活会话盘上可能尚无文件；解绑会破坏 index 路由）。
      const currentSid = typeof payload.currentSessionId === 'string' ? payload.currentSessionId : null;
      const pre = store.mutateTree(workspace, treeId, (tree) => {
        const node = tree.nodes[nodeId];
        if (!node) throw rpcError('node_not_found', `节点不存在：${nodeId}`);
        let sessionId = node.sessionId ?? null;
        let selfHealed = false;
        // 打开卡片=已读——isUnread 清零（通用形态 open=消费 new；无清零机制则 isUnread 只升不降，new 计数失真）
        if (node.isUnread) node.isUnread = false;
        const sameAsCurrent = !!(sessionId && currentSid && sessionId === currentSid);
        if (sessionId && !sameAsCurrent && !sessionExistsOnDisk(sessionId)) {
          // 陈旧绑定自愈：解绑（索引同步注销，与 updateNode 同序——index.json 先于 tree.json）。
          store.unindexSession(workspace, sessionId);
          node.sessionId = null;
          sessionId = null;
          selfHealed = true;
        }
        tree.activeNodeId = nodeId;
        return { sessionId, selfHealed, title: node.title };
      });
      const sessionId = pre.sessionId;
      if (!sessionId) {
        // 未绑定：host 物化卡片会话（materializeAndAttach 单一路径=物化+同步标题+attach）。
        // cardAgentPreset 等经统一 getConfig() 读。
        const m = await materializeAndAttach({ ctx, store, config: readConfig(), logger, workspace, treeId, nodeId, nodeTitle: pre.title });
        return { sessionId: m.sessionId, selfHealed: true, attach: m.attach };
      }
      // 已绑定：活组成治愈（补选成功清 stackNeedsHeal 标记）+ 登记进工作区账户
      //（不登记则 openSession 解析不到、主视图落「新会话 hero」；attach 幂等容错）。
      healAgentStackDelayed(ctx, sessionId, 10, { store, workspace, treeId, nodeId });
      const attachMain = await attachSessionToWorkspace(ctx, workspace, sessionId, logger);
      return { sessionId, selfHealed: pre.selfHealed, attach: attachMain };
    },
    // 空白复用保护·离开时注销：
    // 面板在会话切换时调本端点注销「刚离开」的卡片会话——注销发生在视图已不在该会话时，
    // 不破坏打开中的视图（延迟注销变体已实证否决：登记态注销会把停留视图打成空工作区 hero）。
    // 复查保守路：仅 blank（readSessionMessages===[]）才注销；有消息/文件缺失/读取失败/未登记
    // 一律跳过（非空白本就不可复用；detachSession 幂等）。复用池条件=blank+登记+未归档
    // （navigation.ts createInWorkspace），注销登记即退出池 → 之后再点「新对话」不会复用本卡。
    // 空白复用保护·面板挂载清扫：离开时注销只管理「触发器加载期间被离开」的会话；
    // 触发器加载前遗留/面板未挂载期间遗留的空白卡片会话仍登记在复用池（实证：demo 树两子节点
    // 23:49-23:52 遗留→新对话命中 d2e447ca）。面板挂载时调本端点一次性清扫：工作区全部树的
    // 非根节点会话，≠当前会话 && 仍空白 → detachSession 注销登记。当前会话跳过（视图在里头）。
    'sweep-blank-card-sessions': async (payload) => {
      const p = payload && typeof payload === 'object' ? payload : {};
      const workspace = typeof p.workspace === 'string' ? p.workspace : null;
      if (!workspace) throw rpcError('invalid_input', 'workspace 必填');
      const currentSid = typeof p.currentSessionId === 'string' ? p.currentSessionId : null;
      const released = [];
      //  绑定集收集：节点循环顺手收全部节点 sessionId（含根），供孤儿清扫做「未绑定」判定。
      const boundSet = new Set();
      for (const t of store.listTreesInWorkspace(workspace) ?? []) {
        const tree = store.loadTree(workspace, t && t.treeId);
        if (!tree) continue;
        for (const n of Object.values(tree.nodes || {})) {
          if (n && n.sessionId) boundSet.add(n.sessionId);
          if (!n || !n.sessionId || n.id === tree.root) continue;
          if (n.sessionId === currentSid) continue; // 当前视图会话不注销（防 hero 打断）
          const msgs = readSessionMessages(n.sessionId);
          if (!Array.isArray(msgs) || msgs.length > 0) continue; // 有消息/读取失败保守跳过
          const r = await detachSessionFromRegistry(ctx, workspace, n.sessionId, logger);
          if (r.ok) released.push(n.sessionId);
        }
      }
      // 孤儿 side 会话清扫：登记但未绑定任何节点 +
      // origin=side + blank → 注销。既有两段保护（离开时注销/面板清扫）只覆盖「仍绑定节点」
      // 的会话；节点已删/丢失的孤儿登记会话对两者不可见，会被「新对话」复用池命中。
      // 大文件护栏在 helper 内（≤2MB 才读头；side/卡片会话都是小文件）。
      const orphanRes = await sweepBlankSideOrphans(ctx, logger, {
        workspace, currentSessionId: currentSid, boundSessionIds: boundSet, store,
      });
      if (released.length && logger && typeof logger.info === 'function') {
        logger.info(`[dsh-tree-session] 面板挂载清扫：注销空白卡片会话 ${released.length} 个（复用保护）`);
      }
      return { released, orphansDetached: orphanRes.detached };
    },
    'release-card-session': async (payload) => {
      const p = payload && typeof payload === 'object' ? payload : {};
      const workspace = typeof p.workspace === 'string' ? p.workspace : null;
      const sessionId = typeof p.sessionId === 'string' ? p.sessionId : null;
      if (!workspace || !sessionId) throw rpcError('invalid_input', 'workspace 与 sessionId 必填');
      // 仅树卡片会话可注销：扫工作区全部树，非根节点 sessionId 命中才继续。
      // 普通空白会话（用户弃用的新对话草稿）不受本保护影响——DSH「回未发送草稿」语义保留。
      let isCard = false;
      for (const t of store.listTreesInWorkspace(workspace) ?? []) {
        const tree = store.loadTree(workspace, t && t.treeId);
        if (!tree) continue;
        for (const n of Object.values(tree.nodes || {})) {
          if (n && n.id !== tree.root && n.sessionId === sessionId) { isCard = true; break; }
        }
        if (isCard) break;
      }
      if (!isCard) return { released: false, reason: 'not-card' };
      const msgs = readSessionMessages(sessionId);
      if (!Array.isArray(msgs) || msgs.length > 0) {
        return { released: false, reason: !Array.isArray(msgs) ? 'unreadable' : 'non-blank' };
      }
      const r = await detachSessionFromRegistry(ctx, workspace, sessionId, logger);
      if (logger && typeof logger.info === 'function') {
        logger.info(`[dsh-tree-session] 离开时注销空白卡片会话（复用保护）：${sessionId.slice(8, 16)} via=${r.via || r.reason || '?'}`);
      }
      return { released: !!r.ok, via: r.via || null, reason: r.reason || null };
    },

    // 会话绑定走 create-node 的 payload.sessionId 即时绑定 + open-node 自愈物化路径（bind-session 端点未提供）。

    // 删除整棵树：树数据 + 非根绑定会话（删节点=删对话语义：统一处置序列
    // cancel→wait→unindex→detach→deleteArtifacts→unregister）。
    // 根会话保留——树根=session tab 入口是真实对话，删树后它成为普通会话（用户可在 DSH 原生处理）。
    'delete-tree': async (payload) => {
      const { workspace, treeId } = needStrings(payload, ['workspace', 'treeId']);
      const tree = store.loadTree(workspace, treeId);
      if (!tree) throw rpcError('tree_not_found', `树不存在：${treeId}`);
      const sids = [];
      for (const n of Object.values(tree.nodes || {})) {
        if (!n || !n.sessionId || n.id === tree.root) continue; // 根会话保留
        sids.push(n.sessionId);
      }
      // 统一处置序列（先 cancel 在途回合再删文件；取消失败记入 cancelFailures 不吞）。
      const dispose = await disposeSessions(ctx, { workspace, sids, logger, store });
      // 根会话索引兜底清理（initTree 正常不索引根；防陈旧残留映射）。
      const rootSid = tree.nodes[tree.root] && tree.nodes[tree.root].sessionId;
      if (typeof rootSid === 'string' && rootSid) store.unindexSession(workspace, rootSid);
      store.removeTree(workspace, treeId);
      if (logger && typeof logger.info === 'function') {
        logger.info(`[dsh-tree-session] 删整树：${treeId}（删除绑定会话 ${sids.length}，根会话 ${rootSid ?? '无'} 保留）`);
      }
      return { removedSessions: sids, keptRootSessionId: rootSid ?? null, cancelFailures: dispose.cancelFailures };
    },

    // prune-stale / orphans / cleanup-orphans / ws-ids 端点未提供——client 零调用方。
    // prune.js 的 pruneStale/scanOrphans/cleanupOrphans 函数本体保留
    //（index.js apply 时自动跑治理）；ws-ids 的 registry 反查由 attachSessionToWorkspace 内部承担。

    // 会话 → 树/节点 反查（侧栏「当前会话所在节点」定位用）
    'node-of-session': async (payload) => {
      const { workspace, sessionId } = needStrings(payload, ['workspace', 'sessionId']);
      const rc = resolveTreeContext(store, workspace, sessionId);
      return rc ? { treeId: rc.treeId, nodeId: rc.cardNodeId, isRoot: rc.isRoot } : null;
    },

    // 会话 → 所属树反查（workspace 无关扫描）：根命中或成员命中。
    //  ——
    // 面板 sel 派生用：成员会话也解析到所属树（整树渲染），非成员才显示非成员态。
    'tree-of-session': async (payload) => {
      const { sessionId } = needStrings(payload, ['sessionId']);
      const resolved = resolveWorkspaces(ctx, config);
      for (const w of resolved.workspaces) {
        try {
          if (store.treeExists(w.workspace, sessionId)) {
            const tree = store.loadTree(w.workspace, sessionId);
            return { treeId: sessionId, workspace: w.workspace, isRoot: true, nodeId: tree ? tree.root : null };
          }
          const treeId = store.resolveTreeForSession(w.workspace, sessionId);
          if (treeId && store.treeExists(w.workspace, treeId)) {
            const tree = store.loadTree(w.workspace, treeId);
            const node = tree ? Object.values(tree.nodes).find((n) => n && n.sessionId === sessionId) : null;
            return { treeId, workspace: w.workspace, isRoot: false, nodeId: node ? node.id : null };
          }
        } catch { /* ignore */ }
      }
      return null;
    },

    // 设置活跃节点（树焦点跟随跳转）
    'set-active': async (payload) => {
      const { workspace, treeId, nodeId } = needStrings(payload, ['workspace', 'treeId', 'nodeId']);
      // 树存在前置检查（与 delete-node/delete-tree 同口径）——防对已删树 set-active 重建游离空树。
      if (!store.loadTree(workspace, treeId)) throw rpcError('tree_not_found', `树不存在：${treeId}`);
      return { activeNodeId: store.setActiveNode(workspace, treeId, nodeId) };
    },

    //  旁问强度档位 live 面：设置面 slider 按当前模型支持的档位渲染。
    'sideask-effort-slots': async () => supportedEffortSlots(ctx),

    // 删除节点（级联后代）；删节点=删同节点对话。
    // 删除前统一处置序列——先对将删会话 cancel 在途回合+wait 安静，
    // 再 unindex/detach/删文件/live 注销（disposeSessions），最后树手术（deleteNode）。
    // 三处同清：① detachSession 注销工作区登记
    // ② 删会话文件 ③ 删 projcache。索引清理在 store.deleteNode 内完成（disposeSessions 已先行注销，幂等）。
    'delete-node': async (payload) => {
      const { workspace, treeId, nodeId } = needStrings(payload, ['workspace', 'treeId', 'nodeId']);
      // 根守卫前置（deleteNode 语义）：根节点不可删——处置序列之前拦住，避免误删根会话产物。
      const t0 = store.loadTree(workspace, treeId);
      if (!t0) throw rpcError('tree_not_found', `树不存在：${treeId}`);
      if (!t0.nodes[nodeId]) throw rpcError('node_not_found', `节点不存在：${nodeId}`);
      if (nodeId === t0.root) throw rpcError('invalid_input', '根节点不可删除');
      const scope = store.collectDeleteScope(workspace, treeId, nodeId);
      const dispose = await disposeSessions(ctx, { workspace, sids: scope.sessionIds, logger, live: liveRelay, store });
      const res = store.deleteNode(workspace, treeId, nodeId);
      return { ...res, detach: dispose.detachResults, cancelFailures: dispose.cancelFailures };
    },

    // 树状态摘要由 /tree 命令承担（commands.js 走 renderTreeStatusText 轻量人读版；tree-state 端点未提供）。

    // (a) 卡片会话消息读取（绕开 client eventSource 串线）
    'get-session-messages': async (payload) => {
      const { sessionId } = needStrings(payload, ['sessionId']);
      // turnEnded 随消息下发——小窗确定性收口信号（日志 turn/end）。
      return { messages: readSessionMessages(sessionId) || [], turnEnded: readSessionTurnEnded(sessionId) };
    },

    // 行级思考映射：树任一成员思考中 → treeId 列表；client 侧栏根行呼吸图标
    // 数据源（2s 轮询）。优先活跃 agent 运行态（agents.list），日志启发式仅兜底
    //（readSessionThinking 经 session-log-store 缓存化——重复轮询不再重解压）。
    'tree-thinking': async () => {
      const thinking = [];
      const activeSids = collectActiveSessionIds(ctx);
      const resolved = resolveWorkspaces(ctx, config);
      for (const w of resolved.workspaces) {
        for (const t of store.listTreesInWorkspace(w.workspace)) {
          const tree = store.loadTree(w.workspace, t.treeId);
          if (!tree) continue;
          const sids = Object.values(tree.nodes || {}).filter((n) => n && n.sessionId).map((n) => n.sessionId);
          if (sids.some((sid) => activeSids.has(sid) || readSessionThinking(sid))) thinking.push(t.treeId);
        }
      }
      return { thinking };
    },

    // 旁问：临时卡起旁问 / 升格 / 关窗即删。
    ...sideAskHandlers,

    // 旁问 live 缓冲读取（小窗 350ms 轮询与 get-session-messages 同通道）。
    'sideask-live': async (payload) => {
      const { sessionId } = needStrings(payload, ['sessionId']);
      return liveRelay.read(sessionId) || { reasoning: '', text: '', rev: 0 };
    },
  };

  for (const [name, handler] of Object.entries(endpoints)) {
    const method = `${PREFIX}${name}`;
    try {
      const dispose = connection.fetch.register({
        path: `${CHANNEL}/${method}`,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
          const ct = request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
          if (ct !== 'application/json') return new Response('expected application/json', { status: 415 });
          let envelope;
          try {
            envelope = await request.json();
          } catch {
            return new Response('invalid JSON', { status: 400 });
          }
          if (!envelope || envelope.type !== 'client-request' || typeof envelope.rpcId !== 'string' || envelope.method !== method) {
            return new Response('invalid RPC envelope', { status: 400 });
          }
          let reply;
          try {
            if (typeof request.signal?.throwIfAborted === 'function') request.signal.throwIfAborted();
            reply = { ok: true, value: await handler(envelope.payload) };
          } catch (error) {
            const detail = error instanceof Error ? error : new Error(String(error));
            const code = error && typeof error === 'object' && typeof error.code === 'string' ? error.code : 'io_error';
            if (logger && typeof logger.warn === 'function') {
              logger.warn(`[dsh-tree-session] API ${name} 失败：${detail.message}`);
            }
            reply = { ok: false, error: detail.message, code };
          }
          return Response.json({ type: 'server-response', rpcId: envelope.rpcId, result: { ok: true, value: reply } });
        },
      });
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch (e) {
      if (logger && typeof logger.warn === 'function') {
        logger.warn(`[dsh-tree-session] API 路由 ${method} 注册失败：${(e && e.message) || e}`);
      }
    }
  }
  if (logger && typeof logger.info === 'function') {
    logger.info(`[dsh-tree-session] 树面板数据 API 已注册：${CHANNEL}/${PREFIX}*（${Object.keys(endpoints).length} 个端点）`);
  }
  return () => {
    for (const d of disposers) {
      try { d(); } catch { /* ignore */ }
    }
  };
}
