// dsh-tree-session · 子会话名与节点标题同步——side 子会话无命名时面包屑 crumb 回落统一 fallback
// 名；同步节点标题进 session title（sessionController.rename → session/title 事件=displayTitle 源），
// 面包屑/侧栏 crumb 即显示子节点标题（AI 标题生成/重命名联动）。
// boot 竞态重试：boot 窗口期 materialize 早于 sessionController 服务就绪 → 退避重试
// （直接 skip 会丢失同步）。
// 改退避重试至服务就绪或上限；per-sid 去重（同会话只有一条重试链，重复调用 reschedule 不叠链）。
import { diagLog, diagLogSampled } from './diag.js';

const RETRY_BACKOFFS = [500, 1000, 2000, 4000]; // 总窗口 ~7.5s，覆盖 boot 竞态实测窗口
const retryChains = new Map(); // sid → { timer }

// 插件 dispose 时清挂起的重试链（模块级 Map 不随 dispose 清，重载后残留 timer 仍会触发
// rename）。index.js dispose 链调用本函数。
export function clearRetryChains() {
  for (const { timer } of retryChains.values()) { try { clearTimeout(timer); } catch { /* ignore */ } }
  retryChains.clear();
}

function resolveRename(ctx) {
  const svc = ctx && typeof ctx.get === 'function' ? ctx.get('sessionController') : undefined;
  return svc && typeof svc.rename === 'function' ? svc.rename.bind(svc) : null;
}

function scheduleRetry(sid, ctx, title, backoffs, attempt) {
  if (attempt >= backoffs.length) {
    retryChains.delete(sid);
    diagLog('title-sync', `give-up ${sid.slice(8, 16)} after ${attempt} retries`);
    return;
  }
  const prev = retryChains.get(sid);
  if (prev) clearTimeout(prev.timer); // reschedule：title 可能被更新，只保留最新一条
  const timer = setTimeout(() => {
    retryChains.delete(sid);
    (async () => {
      try {
        const rename = resolveRename(ctx);
        if (!rename) { scheduleRetry(sid, ctx, title, backoffs, attempt + 1); return; }
        await rename({ sessionId: sid, title });
        // 降噪：ok 高频 → 降采样（1/5）；err/give-up 保留（排障依赖）。
        diagLogSampled('title-sync-ok-retry', 5, 'title-sync', `ok retry#${attempt + 1} ${sid.slice(8, 16)} → ${title.slice(0, 24)}`);
      } catch (e) {
        diagLog('title-sync', `err retry#${attempt + 1} ${sid.slice(8, 16)}: ${String((e && e.message) || e)}`);
      }
    })();
  }, backoffs[attempt]);
  retryChains.set(sid, { timer });
}

/**
 * Sync a session's display title to the given node title (fire-and-forget safe).
 * 服务未就绪（boot 竞态）→ 退避重试；opts.backoffs 可注入（测试用短档）。
 * @param ctx - host context (sessionController service resolution).
 * @param sessionId - target session id.
 * @param title - node title (trimmed; empty skipped).
 * @param opts - { backoffs?: number[] } 重试退避档（默认 RETRY_BACKOFFS）。
 */
export async function syncSessionTitle(ctx, sessionId, title, opts = {}) {
  const sid = typeof sessionId === 'string' && sessionId ? sessionId : null;
  const t = typeof title === 'string' ? title.trim() : '';
  if (!sid || !t) return;
  const backoffs = Array.isArray(opts.backoffs) && opts.backoffs.length ? opts.backoffs : RETRY_BACKOFFS;
  try {
    const rename = resolveRename(ctx);
    if (!rename) {
      diagLog('title-sync', `service not ready, retry scheduled（${sid.slice(8, 16)}）`);
      scheduleRetry(sid, ctx, t, backoffs, 0);
      return;
    }
    await rename({ sessionId: sid, title: t });
    // 降噪：ok 高频 → 降采样（1/5）；err/give-up 保留（排障依赖）。
    diagLogSampled('title-sync-ok', 5, 'title-sync', `ok ${sid.slice(8, 16)} → ${t.slice(0, 24)}`);
  } catch (e) {
    // rename 调用失败区分可重试错误——退避重试（bounded by backoffs，非无限）。
    // catch 只记日志不重试会令 boot 竞态外的瞬时失败丢失同步。
    diagLog('title-sync', `err ${sid.slice(8, 16)}: ${String((e && e.message) || e)}（retry scheduled）`);
    scheduleRetry(sid, ctx, t, backoffs, 0);
  }
}
