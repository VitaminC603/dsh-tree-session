// dsh-tree-session · 工作区治理：陈旧登记注销 + 孤儿 side 会话/树目录治理

// 机制依据：
// - blank-reuse（dsh-client-ui-workspace navigation.ts createInWorkspace）：startSession「复用工作区
//   第一个空白成员」= workspace.sessionIds 命中 + summary.blank + 非 archived。sessionIds 留陈旧 id
//   → 新对话打开已删文件 ENOENT。
// - detachSession（Workspace 公开接口，entity.ts）：从 sessionIds 核算移除，幂等、table.update 持久化、
//   不读会话文件（无 sessionKnown 门槛）→ 注销主手段。
// - archiveSession（WorkspaceRegistry）：只把 id 加进全局 archivedSessionIds（sessionIds 槽保留，
//   设计为可 unarchive 复位）；对「文件已删且不在 header 索引」的会话抛 WorkspaceUnknownSessionError
//   ——恰是陈旧场景（重启后 header 索引重建即不含已删文件）→ 只作 fallback。
// - 注销必须走 host API：host 运行期以内存注册表为准，直接编辑 workspace.json 会被覆写（事故二实证）。

// 孤儿治理（scanOrphans/cleanupOrphans，双 scope）：
// - side 孤儿 = 会话 header origin='side'（树物化产物）且未绑定任何树节点。空白（零消息）→ 自动清
//   （detach 登记 + 删文件/projcache，零数据丢失）；有内容 → 只报告待人工处理。
// - 树目录：无 tree.json 且 nodes/artifacts 皆空 → 空壳目录自动删；tree.json 在而根会话文件没了 →
//   「不可达树」只报告（树数据可能仍有价值）；index.json 陈旧条目（会话/树没了）→ 自动清（仅索引）。
// - scope='tree'（apply 周期用）：只做树侧/登记侧检查（stat+索引读，毫秒级），不读会话文件——
//   全量会话扫描要解压所有会话文件（本机实测 115 文件/266MB ≈ 秒级），不适合每次插件加载都跑；
//   scope='full'（手动端点）：树侧 + 全量会话目录扫描（异步、逐文件 yield，不阻塞 host 事件循环）。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
// cleanupOrphans 的空白 side 孤儿删除改走统一处置序列
//（与 session-disposer.js 循环依赖安全：双方仅在函数运行期互调，无模块求值期依赖）。
import { disposeSessions } from './session-disposer.js';
// 默认路径收敛到 dshHome()（DSH_HOME 优先、回退 ~/.dsh）。
import { dshHome } from './session-log-store.js';

const TREES_DIR = '.dsh-trees';
const GLOBAL_DIR = '_global';
// 空白 side 孤儿删除的最小文件年龄（<2 分钟视为可能物化中，不删只报告）。
const BLANK_ORPHAN_MIN_AGE_MS = 2 * 60 * 1000;

export function defaultPaths() {
  const home = dshHome();
  return {
    sessionsRoot: path.join(home, 'sessions'),
    workspaceFile: path.join(home, 'storages', 'workspace.json'),
    projcacheSessions: path.join(home, 'storages', 'session_projcache', 'sessions'),
  };
}

function readWorkspaceJson(paths) {
  try { return JSON.parse(fs.readFileSync(paths.workspaceFile, 'utf8')); } catch { return null; }
}

function workspaceRecords(paths) {
  const wj = readWorkspaceJson(paths);
  const tables = wj && wj.tables && wj.tables.workspaces && typeof wj.tables.workspaces === 'object' ? wj.tables.workspaces : {};
  return Object.entries(tables).map(([id, rec]) => ({ id, rec }));
}

export function sessionFileExists(sessionId, paths = defaultPaths()) {
  if (!sessionId) return false;
  try {
    for (const slug of fs.readdirSync(paths.sessionsRoot)) {
      if (fs.existsSync(path.join(paths.sessionsRoot, slug, sessionId, 'session.v4.jsonl.zstd'))) return true;
    }
  } catch { /* ignore */ }
  return false;
}

// 定位会话文件路径（找不到返回 null）。sweepBlankSideOrphans 大文件护栏用（stat 体积判）。
export function locateSessionFile(sessionId, paths = defaultPaths()) {
  if (!sessionId) return null;
  try {
    for (const slug of fs.readdirSync(paths.sessionsRoot)) {
      const f = path.join(paths.sessionsRoot, slug, sessionId, 'session.v4.jsonl.zstd');
      if (fs.existsSync(f)) return f;
    }
  } catch { /* ignore */ }
  return null;
}

// 读 workspace.json 登记里「文件已不存在」的 id（扁平列表，兼容旧接口）。
export function staleSessionIds(paths = defaultPaths()) {
  const out = [];
  for (const { rec } of workspaceRecords(paths)) {
    if (!rec || !Array.isArray(rec.sessionIds)) continue;
    for (const sid of rec.sessionIds) {
      if (typeof sid === 'string' && !sessionFileExists(sid, paths)) out.push(sid);
    }
  }
  return [...new Set(out)];
}

// 带归属的陈旧登记：[{workspaceId, path, sessionId}]——detach 需要知道挂在哪个工作区实体。
export function staleRegistrations(paths = defaultPaths()) {
  const out = [];
  for (const { id, rec } of workspaceRecords(paths)) {
    if (!rec || !Array.isArray(rec.sessionIds)) continue;
    for (const sid of rec.sessionIds) {
      if (typeof sid === 'string' && sid && !sessionFileExists(sid, paths)) {
        out.push({ workspaceId: id, path: typeof rec.path === 'string' ? rec.path : null, sessionId: sid });
      }
    }
  }
  return out;
}

// 按 sessionId 反查登记它的工作区记录（new-tree 空白会话兜底用：新建会话创建即登记进当前工作区）。
export function findWorkspaceBySession(sessionId, paths = defaultPaths()) {
  if (!sessionId) return null;
  for (const { id, rec } of workspaceRecords(paths)) {
    if (rec && Array.isArray(rec.sessionIds) && rec.sessionIds.includes(sessionId)) {
      return { workspaceId: id, path: typeof rec.path === 'string' ? rec.path : null };
    }
  }
  return null;
}

// 读会话文件 header（首行 type='session'）+ blank 判据。文件缺失/损坏返回 null。
// blank = 零 user/message + assistant/message 记录（header/系统记录不算消息）。
// 早退：找到第一条消息即停（只需知道 blank 与否，不数全量——大会话文件省解析）。
export function readSessionMeta(sessionId, paths = defaultPaths()) {
  if (!sessionId) return null;
  try {
    for (const slug of fs.readdirSync(paths.sessionsRoot)) {
      const f = path.join(paths.sessionsRoot, slug, sessionId, 'session.v4.jsonl.zstd');
      if (!fs.existsSync(f)) continue;
      const txt = zlib.zstdDecompressSync(fs.readFileSync(f)).toString('utf8');
      let header = null;
      let blank = true;
      for (const line of txt.split('\n')) {
        if (!line) continue;
        let o = null;
        try { o = JSON.parse(line); } catch { continue; }
        if (!o) continue;
        if (o.type === 'session' && !header) { header = o; continue; }
        if (o.type === 'user/message' || o.type === 'assistant/message') { blank = false; break; }
      }
      if (header) return { file: f, header, blank };
    }
  } catch { /* ignore */ }
  return null;
}

// 删会话文件 + projcache（三处同清之二；第三处登记由 detach/prune 处理）。
export function deleteSessionArtifacts(sid, logger, paths = defaultPaths()) {
  if (!sid) return;
  try {
    for (const slug of fs.readdirSync(paths.sessionsRoot)) {
      const d = path.join(paths.sessionsRoot, slug, sid);
      if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
    }
    const pc = path.join(paths.projcacheSessions, `${sid}.json`);
    if (fs.existsSync(pc)) fs.rmSync(pc, { force: true });
  } catch (e) {
    if (logger && typeof logger.warn === 'function') logger.warn(`[dsh-tree-session] 清理会话产物 ${sid} 失败：${String((e && e.message) || e)}`);
  }
}

function resolveRegistry(ctx) {
  if (!ctx) return undefined;
  try { if (ctx.workspaceRegistry) return ctx.workspaceRegistry; } catch { /* not injected */ }
  if (typeof ctx.get === 'function') {
    try { return ctx.get('workspaceRegistry'); } catch { return undefined; }
  }
  return undefined;
}

// 从工作区核算注销一个会话（detachSession：幂等、持久化、不读会话文件）。
export async function detachSessionFromRegistry(ctx, workspacePath, sessionId, logger) {
  if (!sessionId) return { ok: false, reason: 'no-session-id' };
  const registry = resolveRegistry(ctx);
  try {
    const ws = registry && typeof registry.resolveByPath === 'function' && workspacePath
      ? await registry.resolveByPath(workspacePath)
      : undefined;
    if (ws && typeof ws.detachSession === 'function') {
      await ws.detachSession(sessionId);
      return { ok: true, via: 'detachSession' };
    }
  } catch (e) {
    if (logger && typeof logger.warn === 'function') {
      logger.warn(`[dsh-tree-session] detachSession 失败（${sessionId}）：${String((e && e.message) || e)}`);
    }
  }
  return { ok: false, reason: !registry ? 'no-registry' : (!workspacePath ? 'no-workspace-path' : 'no-detach-method') };
}

// ===== 孤儿 side 会话清扫=====
// 登记会话 ∧ 未绑定任何树节点 ∧ header origin='side' ∧ blank → detachSession 注销（退出
// 「新对话」复用池）。背景：树卡片/旁问会话的节点被删/丢失后会话仍登记在 workspace（旁问
// 开发期测试孤儿实证：2ab4afb6/860624e0 被「新对话」命中——DSH createInWorkspace 复用池
// =登记+blank+cwd+未归档，dsh-client-ui-workspace navigation.ts:251-260）。既有
// release-card-session / sweep-blank-card-sessions 只覆盖「仍绑定节点」的会话，孤儿对两者
// 不可见——本函数补上这一层。
// 成本护栏：只读「登记∧未绑定∧非当前∧≤maxBytes」的会话文件头（side/卡片会话都是小文件；
// 大文件=活跃对话不可能 blank，直接跳过计数）。非 side 登记会话（普通对话草稿）一律不动
// （DSH「回未发送草稿」语义保留）。有内容 side 孤儿不注销（复用池天然免疫 non-blank；
// 内容孤儿决定走 cleanupOrphans scope=full 人工面）。
// opts：workspace 缺省=扫全部工作区根（resolveWorkspaceRoots）；currentSessionId 跳过；
// boundSessionIds（Set）调用方提供绑定集，缺省经 store 扫树自建；paths/maxBytes 测试可注入。
export async function sweepBlankSideOrphans(ctx, logger, opts = {}) {
  const paths = opts.paths || defaultPaths();
  const maxBytes = Number.isFinite(opts.maxBytes) ? opts.maxBytes : 2 * 1024 * 1024;
  const currentSid = typeof opts.currentSessionId === 'string' ? opts.currentSessionId : null;
  const workspaces = typeof opts.workspace === 'string' && opts.workspace
    ? [opts.workspace]
    : resolveWorkspaceRoots(ctx, opts.config || {});
  const detached = [];
  let skippedLarge = 0;
  for (const workspace of workspaces) {
    // 绑定集：调用方给 Set 直接用；否则 store 扫树（节点 sessionIds 全收，含根——根非 side
    // 会被 origin 检查滤掉，全收更稳）。store 缺失/扫描失败 → 空集（保守：origin 检查仍兜底）。
    let bound = opts.boundSessionIds;
    if (!(bound instanceof Set) && opts.store && typeof opts.store.listTreesInWorkspace === 'function') {
      bound = new Set();
      try {
        for (const t of opts.store.listTreesInWorkspace(workspace) ?? []) {
          const tree = opts.store.loadTree(workspace, t && t.treeId);
          if (!tree) continue;
          for (const n of Object.values(tree.nodes || {})) if (n && n.sessionId) bound.add(n.sessionId);
        }
      } catch { bound = new Set(); }
    }
    if (!(bound instanceof Set)) bound = new Set();
    // 登记集：registry 实体 sessionIds 主路（host 内存注册表权威）；apply 期实体未就绪回退
    // workspace.json 文件读（检测用途可容忍滞后；注销本身仍走 host API）。
    let registered = [];
    try {
      const registry = resolveRegistry(ctx);
      const ws = registry && typeof registry.resolveByPath === 'function' ? await registry.resolveByPath(workspace) : undefined;
      if (ws && Array.isArray(ws.sessionIds)) registered = ws.sessionIds.filter((x) => typeof x === 'string' && x);
    } catch { /* fallthrough 文件回退 */ }
    if (!registered.length) {
      try {
        const wj = JSON.parse(fs.readFileSync(paths.workspaceFile, 'utf8'));
        const recs = wj && wj.tables && wj.tables.workspaces;
        for (const rec of Object.values(recs || {})) {
          if (rec && rec.path === workspace && Array.isArray(rec.sessionIds)) {
            registered = rec.sessionIds.filter((x) => typeof x === 'string' && x);
            break;
          }
        }
      } catch { /* ignore */ }
    }
    for (const sid of registered) {
      if (bound.has(sid) || sid === currentSid) continue;
      const f = locateSessionFile(sid, paths);
      if (!f) continue; // 文件缺失 → pruneStale 陈旧登记治理管
      try {
        if (fs.statSync(f).size > maxBytes) { skippedLarge++; continue; } // 大文件=活跃对话，blank 不可能
      } catch { continue; }
      const meta = readSessionMeta(sid, paths);
      if (!meta || !meta.header || meta.header.origin !== 'side') continue; // 非 side 登记会话不动
      if (!meta.blank) continue; // 有内容 → 复用池免疫；内容孤儿走 cleanupOrphans 人工面
      const r = await detachSessionFromRegistry(ctx, workspace, sid, logger);
      if (r.ok) detached.push(sid);
    }
  }
  if (detached.length && logger && typeof logger.info === 'function') {
    logger.info(`[dsh-tree-session] 孤儿 side 会话清扫：注销空白登记 ${detached.length} 个（${detached.map((s) => s.slice(8, 16)).join(',')}${skippedLarge ? `；跳过大文件 ${skippedLarge}` : ''}）`);
  }
  return { detached, skippedLarge };
}

// 陈旧登记注销：对每个「登记了但文件没了」的 id 先 detachSession（主手段），registry/detach 不可用
// 时降级 workspaceController.archiveSession（对已删文件会话可能抛 unknown——记录不中断）。
export async function pruneStale(ctx, logger, opts = {}) {
  const paths = opts.paths || defaultPaths();
  const regs = staleRegistrations(paths);
  if (!regs.length) return { stale: 0, detached: [], fallbackArchived: [], failed: [] };
  const registry = resolveRegistry(ctx);
  let controller;
  try { controller = ctx && typeof ctx.get === 'function' ? ctx.get('workspaceController') : undefined; } catch { controller = undefined; }
  const detached = [];
  const fallbackArchived = [];
  const failed = [];
  for (const reg of regs) {
    let done = false;
    // 机制 1：实体 detachSession（按 workspaceId 取实体，兜底按 path 匹配）。
    try {
      const entity = (registry && typeof registry.get === 'function' ? registry.get(reg.workspaceId) : undefined)
        || (registry && typeof registry.list === 'function'
          ? (registry.list() || []).find((w) => w && w.path === reg.path)
          : undefined);
      if (entity && typeof entity.detachSession === 'function') {
        await entity.detachSession(reg.sessionId);
        detached.push(reg.sessionId);
        done = true;
      }
    } catch (e) {
      if (logger && typeof logger.warn === 'function') {
        logger.warn(`[dsh-tree-session] detach 陈旧登记 ${reg.sessionId} 失败：${String((e && e.message) || e)}`);
      }
    }
    // 机制 2 兜底：archiveSession（header 索引仍持有该 id 时可行；已删文件+重启后通常抛 unknown）。
    if (!done) {
      try {
        if (controller && typeof controller.archiveSession === 'function') {
          await controller.archiveSession(reg.sessionId, { stopActivity: true });
          fallbackArchived.push(reg.sessionId);
          done = true;
        }
      } catch (e) {
        if (logger && typeof logger.warn === 'function') {
          logger.warn(`[dsh-tree-session] 注销陈旧会话 ${reg.sessionId} 降级也失败：${String((e && e.message) || e)}`);
        }
      }
    }
    if (!done) failed.push(reg.sessionId);
  }
  if (logger && typeof logger.info === 'function') {
    logger.info(`[dsh-tree-session] 陈旧登记注销：detach ${detached.length} + 降级 archive ${fallbackArchived.length} / 陈旧 ${regs.length}${failed.length ? `（失败 ${failed.length}）` : ''}`);
  }
  return { stale: regs.length, detached, fallbackArchived, failed };
}

// 工作区根清单：registry.list() 优先，config.workspaceRoots 兜底（registry 未启动/不可用时）。
function resolveWorkspaceRoots(ctx, config = {}) {
  const out = [];
  const seen = new Set();
  const registry = resolveRegistry(ctx);
  try {
    if (registry && typeof registry.list === 'function') {
      for (const ws of registry.list() || []) {
        if (ws && typeof ws.path === 'string' && ws.path && !seen.has(ws.path)) {
          seen.add(ws.path);
          out.push(ws.path);
        }
      }
    }
  } catch { /* registry 未启动等 → 只走 config 兜底 */ }
  if (Array.isArray(config.workspaceRoots)) {
    for (const p of config.workspaceRoots) {
      if (typeof p === 'string' && p && !seen.has(p)) {
        seen.add(p);
        out.push(p);
      }
    }
  }
  return out;
}

// 孤儿扫描（只读不删）。opts.scope：
// - 'tree'：树侧/登记侧检查（stat+索引读，毫秒级），不读会话文件——apply 周期治理用。
// - 'full'（默认）：树侧 + 全量会话目录扫描（异步、逐文件 yield，不阻塞 host 事件循环）。
//   全量扫描解压所有会话文件判 blank（本机实测 115 文件/266MB ≈ 秒级）→ 只给手动端点用。
export async function scanOrphans(ctx, opts = {}) {
  const paths = opts.paths || defaultPaths();
  const config = opts.config || {};
  const scope = opts.scope === 'tree' ? 'tree' : 'full';
  const roots = resolveWorkspaceRoots(ctx, config);
  const report = { scope, workspaces: roots, sideStrays: [], staleIndex: [], emptyTreeDirs: [], unreachableTrees: [] };
  // 登记侧：sessionId → 记录 path（blank stray detach 用）。
  const registered = new Set();
  const recordBySession = new Map();
  for (const { rec } of workspaceRecords(paths)) {
    if (!rec || !Array.isArray(rec.sessionIds)) continue;
    for (const sid of rec.sessionIds) {
      if (typeof sid !== 'string' || !sid) continue;
      registered.add(sid);
      recordBySession.set(sid, typeof rec.path === 'string' ? rec.path : null);
    }
  }
  // 树侧：绑定集（节点 sessionId）+ 索引陈旧 + 空壳目录 + 不可达树。
  const bound = new Set();
  for (const root of roots) {
    const treesRootPath = path.join(root, TREES_DIR);
    let idx = null;
    try { idx = JSON.parse(fs.readFileSync(path.join(treesRootPath, 'index.json'), 'utf8')); } catch { idx = null; }
    const bySession = idx && idx.bySession && typeof idx.bySession === 'object' ? idx.bySession : {};
    for (const [sid, hit] of Object.entries(bySession)) {
      const treeId = hit && typeof hit.treeId === 'string' ? hit.treeId : null;
      const fileGone = !sessionFileExists(sid, paths);
      const treeGone = !treeId || !fs.existsSync(path.join(treesRootPath, treeId, 'tree.json'));
      if (fileGone || treeGone) {
        report.staleIndex.push({
          workspace: root, sessionId: sid, treeId,
          reason: fileGone ? 'session-file-missing' : 'tree-missing',
        });
      } else {
        bound.add(sid);
      }
    }
    let names = [];
    try {
      names = fs.readdirSync(treesRootPath, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    } catch { names = []; }
    for (const name of names) {
      if (name === GLOBAL_DIR) continue;
      const tdir = path.join(treesRootPath, name);
      const tj = path.join(tdir, 'tree.json');
      if (!fs.existsSync(tj)) {
        // 无 tree.json：nodes/artifacts 皆空 → 空壳目录（可安全删）；否则部分残留（只报告）。
        let nodesEmpty = true;
        let artEmpty = true;
        try { nodesEmpty = fs.readdirSync(path.join(tdir, 'nodes')).length === 0; } catch { nodesEmpty = true; }
        try { artEmpty = fs.readdirSync(path.join(tdir, 'artifacts')).length === 0; } catch { artEmpty = true; }
        report.emptyTreeDirs.push({ workspace: root, treeId: name, empty: nodesEmpty && artEmpty });
        continue;
      }
      let tree = null;
      try { tree = JSON.parse(fs.readFileSync(tj, 'utf8')); } catch { tree = null; }
      if (!tree || !tree.nodes || typeof tree.nodes !== 'object') {
        report.unreachableTrees.push({ workspace: root, treeId: name, reason: 'tree-json-broken' });
        continue;
      }
      const rootSid = typeof tree.sessionId === 'string' && tree.sessionId ? tree.sessionId : name;
      if (!sessionFileExists(rootSid, paths)) {
        report.unreachableTrees.push({ workspace: root, treeId: name, rootSessionId: rootSid, reason: 'root-session-missing' });
      }
      for (const n of Object.values(tree.nodes)) {
        if (n && typeof n.sessionId === 'string' && n.sessionId) bound.add(n.sessionId);
      }
    }
  }
  if (scope !== 'full') return report;
  // 会话侧（仅 full scope）：扫 ~/.dsh/sessions/<slug>/*/，header origin='side' 且未绑定 → 孤儿候选。
  // 逐文件 yield：大会话解压不长时间占住事件循环。
  try {
    for (const slug of fs.readdirSync(paths.sessionsRoot)) {
      const slugDir = path.join(paths.sessionsRoot, slug);
      let sids = [];
      try {
        sids = fs.readdirSync(slugDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
      } catch { continue; }
      for (const sid of sids) {
        if (bound.has(sid)) continue;
        const meta = readSessionMeta(sid, paths);
        if (meta && meta.header && meta.header.origin === 'side') {
          report.sideStrays.push({
            sessionId: sid,
            cwd: typeof meta.header.cwd === 'string' ? meta.header.cwd : null,
            agentPreset: typeof meta.header.agentPreset === 'string' ? meta.header.agentPreset : null,
            blank: meta.blank,
            registered: registered.has(sid),
            recordWorkspace: recordBySession.get(sid) ?? null,
          });
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
    }
  } catch { /* ignore */ }
  return report;
}

// 孤儿治理：安全项自动清（空白 side 孤儿 / 空壳树目录 / 陈旧索引），危险项只报告
// （有内容孤儿、不可达树、非空残留目录——待人工处理）。scope 同 scanOrphans。
// 返回 {cleaned, skipped, report}。
export async function cleanupOrphans(ctx, logger, opts = {}) {
  const paths = opts.paths || defaultPaths();
  // 空白孤儿删除的最小文件年龄（可注入；测试传 0 禁用守卫）。缺省 2 分钟——
  // 物化中（agents.create 返回前）的卡片会话恰好满足「未绑定+blank+origin=side」，文件过新不删。
  const blankOrphanMinAgeMs = Number.isFinite(opts.blankOrphanMinAgeMs) ? opts.blankOrphanMinAgeMs : BLANK_ORPHAN_MIN_AGE_MS;
  const report = await scanOrphans(ctx, opts);
  const cleaned = { indexEntries: 0, emptyTreeDirs: 0, blankStrays: [] };
  const skipped = { contentStrays: [], unreachableTrees: report.unreachableTrees, partialTreeDirs: [], recentBlankStrays: [] };
  // 1) 陈旧索引条目：按工作区重写 index.json（仅索引，不动数据）。
  const byWorkspace = new Map();
  for (const item of report.staleIndex) {
    if (!byWorkspace.has(item.workspace)) byWorkspace.set(item.workspace, []);
    byWorkspace.get(item.workspace).push(item);
  }
  for (const [root, items] of byWorkspace) {
    try {
      const idxPath = path.join(root, TREES_DIR, 'index.json');
      const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
      let changed = false;
      for (const it of items) {
        if (idx.bySession && Object.prototype.hasOwnProperty.call(idx.bySession, it.sessionId)) {
          delete idx.bySession[it.sessionId];
          changed = true;
        }
      }
      if (changed) {
        idx.updatedAt = new Date().toISOString();
        fs.writeFileSync(idxPath, JSON.stringify(idx, null, 2), 'utf8');
        cleaned.indexEntries += items.length;
      }
    } catch (e) {
      if (logger && typeof logger.warn === 'function') {
        logger.warn(`[dsh-tree-session] 清理陈旧索引失败（${root}）：${String((e && e.message) || e)}`);
      }
    }
  }
  // 2) 空壳树目录（无 tree.json 且 nodes/artifacts 皆空）。
  for (const d of report.emptyTreeDirs) {
    if (!d.empty) { skipped.partialTreeDirs.push(d); continue; }
    try {
      fs.rmSync(path.join(d.workspace, TREES_DIR, d.treeId), { recursive: true, force: true });
      cleaned.emptyTreeDirs += 1;
    } catch (e) {
      if (logger && typeof logger.warn === 'function') {
        logger.warn(`[dsh-tree-session] 删除空壳树目录失败（${d.treeId}）：${String((e && e.message) || e)}`);
      }
    }
  }
  // 3) 空白 side 孤儿：统一处置序列 disposeSessions
  // （cancel→wait→unindex→detach→deleteArtifacts→unregister；空白孤儿一般无在途回合，
  // 但取消纪律统一——有在途回合的边界情形也先 cancel 再删）。有内容 → 只报告。
  // 删除前文件年龄守卫——物化中（agents.create 返回前）的卡片
  // 会话恰好满足「未绑定+blank+origin=side」；文件过新（<2 分钟）视为可能物化中 → 不删只报告。
  for (const s of report.sideStrays) {
    if (!s.blank) { skipped.contentStrays.push(s); continue; }
    const f = locateSessionFile(s.sessionId, paths);
    let ageMs = Infinity;
    try { if (f) ageMs = Date.now() - fs.statSync(f).mtimeMs; } catch { ageMs = Infinity; }
    if (ageMs < blankOrphanMinAgeMs) { skipped.recentBlankStrays.push(s.sessionId); continue; }
    try {
      await disposeSessions(ctx, { workspace: s.recordWorkspace, sids: [s.sessionId], logger, paths });
    } catch { /* 兜底：处置失败不阻断清理循环（孤儿残留由下轮治理） */ }
    cleaned.blankStrays.push(s.sessionId);
  }
  if (logger && typeof logger.info === 'function') {
    logger.info(`[dsh-tree-session] 孤儿治理（scope=${report.scope}）：清理 空白孤儿 ${cleaned.blankStrays.length} / 陈旧索引 ${cleaned.indexEntries} / 空壳目录 ${cleaned.emptyTreeDirs}；待人工处理 有内容孤儿 ${skipped.contentStrays.length} / 不可达树 ${skipped.unreachableTrees.length} / 部分残留 ${skipped.partialTreeDirs.length}`);
  }
  return { cleaned, skipped, report };
}
