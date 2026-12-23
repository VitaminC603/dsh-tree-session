// dsh-tree-session · 统一删除前会话处置

// 背景：删除路径不先取消运行中的 LLM 回合——用户删一张正在回答的卡 → 回合继续跑，
// 文件被删后 agent 继续写日志/事件、或宿主重建目录；token 照烧；「卡已删但仍活」幽灵会话。

// 本模块收口唯一处置序列（所有删除入口共用）：
//   cancel(controller.cancel 终止在途回合) → wait(≤1500ms 等安静) → unindex(索引注销)
//   → detachSessionFromRegistry(工作区登记注销) → deleteSessionArtifacts(文件/projcache 删除)
//   → live.unregister(live 中继注销)

// 纪律：取消是删除的前置条件；取消失败**记入返回结果**（cancelFailures），不吞、不阻塞删除
// （删除照做——会话文件都要删，取消失败只留诊断证据）。
import { detachSessionFromRegistry, deleteSessionArtifacts } from './prune.js';
import { diagLog } from './diag.js';

// sessionController 解析（与 sideask.js resolveService 同语义：ctx.get 优先、属性兜底）。
function resolveController(ctx) {
  if (!ctx) return null;
  try {
    if (typeof ctx.get === 'function') {
      const c = ctx.get('sessionController');
      if (c) return c;
    }
  } catch { /* ignore */ }
  try { return ctx.sessionController ?? null; } catch { return null; }
}

/**
 * 统一会话处置（删除前置序列）。
 * @param opts.workspace - 工作区路径（detach/unindex 用；null 时跳过 unindex）。
 * @param opts.sids - 要处置的会话 id 数组。
 * @param opts.cancel - false 时跳过 cancel/wait（明确无需取消的场景；缺省 true）。
 * @param opts.store - store 模块引用（提供 unindexSession；缺省跳过索引注销）。
 * @param opts.live - live 中继（{unregister}；缺省跳过）。
 * @param opts.paths - prune 路径覆盖（测试注入）。
 * @returns {results, detachResults, cancelFailures, detached}
 *   results: 逐阶段明细 [{sessionId, stage, ok, ...}]；
 *   detachResults: [{sessionId, detach:{ok,via/reason}}]（delete-node 旧响应形状兼容）；
 *   cancelFailures: cancel/wait 失败明细（不吞）；
 *   detached: 成功注销登记的 sid。
 */
export async function disposeSessions(ctx, opts = {}) {
  const { workspace = null, sids = [], cancel = true, logger, live, store = null, paths = undefined } = opts;
  const list = (Array.isArray(sids) ? sids : []).filter((s) => typeof s === 'string' && s);
  const results = [];
  const cancelFailures = [];
  const detachResults = [];
  const detached = [];
  if (!list.length) return { results, detachResults, cancelFailures, detached };

  // 1) cancel：终止在途 agent 回合（官方契约：取消该会话的活动回合，不丢 pending inbox）。
  if (cancel) {
    const controller = resolveController(ctx);
    if (controller && typeof controller.cancel === 'function') {
      for (const sid of list) {
        try {
          const r = await controller.cancel({ sessionId: sid });
          results.push({ sessionId: sid, stage: 'cancel', ok: true, accepted: !!(r && r.accepted) });
        } catch (e) {
          const msg = String((e && e.message) || e);
          results.push({ sessionId: sid, stage: 'cancel', ok: false, error: msg });
          cancelFailures.push({ sessionId: sid, stage: 'cancel', error: msg });
        }
      }
      // 2) wait：等回合安静（≤1500ms）——避免流仍在写时删盘造成竞态/残余写入。
      if (typeof controller.wait === 'function') {
        for (const sid of list) {
          try {
            const w = await controller.wait({ sessionId: sid, timeoutMs: 1500 }, new AbortController().signal);
            results.push({ sessionId: sid, stage: 'wait', ok: true, reason: (w && w.reason) || null });
          } catch (e) {
            const msg = String((e && e.message) || e);
            results.push({ sessionId: sid, stage: 'wait', ok: false, error: msg });
            cancelFailures.push({ sessionId: sid, stage: 'wait', error: msg });
          }
        }
      }
    } else {
      // 服务不可用=取消没发生——记入结果（不吞），删除照做。
      const msg = 'sessionController.cancel 不可用';
      for (const sid of list) {
        results.push({ sessionId: sid, stage: 'cancel', ok: false, error: msg });
        cancelFailures.push({ sessionId: sid, stage: 'cancel', error: msg });
      }
      diagLog('dispose', `cancel skipped: sessionController 不可用（${list.length} 个会话）`);
    }
  }

  // 3) unindex → 4) detach → 5) deleteArtifacts → 6) live.unregister
  for (const sid of list) {
    if (store && workspace && typeof store.unindexSession === 'function') {
      try { store.unindexSession(workspace, sid); } catch { /* 索引清理失败不阻塞 */ }
    }
    let detach = null;
    try {
      detach = await detachSessionFromRegistry(ctx, workspace, sid, logger);
    } catch (e) {
      detach = { ok: false, reason: String((e && e.message) || e) };
    }
    detachResults.push({ sessionId: sid, detach: detach || { ok: false, reason: 'unknown' } });
    if (detach && detach.ok) detached.push(sid);
    try { deleteSessionArtifacts(sid, logger, paths); } catch { /* 文件残留由 orphans 治理兜底 */ }
    if (live && typeof live.unregister === 'function') {
      try { live.unregister(sid); } catch { /* ignore */ }
    }
  }
  return { results, detachResults, cancelFailures, detached };
}