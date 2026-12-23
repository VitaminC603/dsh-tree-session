// dsh-tree-session · 旁问 live 中继

// 源边界：主窗思考链=live 事件流（token 级）；持久日志只有 step 结束的
// 完整消息（无流式 delta 行）→ 纯轮询=step 级粒度、长 step 空窗。本模块补 token 级：
// host 订阅 agent/assistant-stream（先例：session-controller 官方 feed 源 / im-activity /
// headless bundle 同范式），按 agent.session.id ∈ 旁问会话集过滤，把 reasoning/text delta
// 折进内存缓冲；client 小窗走既有 350ms 轮询通道拉 sideask-live 端点拼流式预览。
// 不碰 client eventSource。

// 帧语义（core/agent-loop/assistant-stream.ts AssistantStreamFrame）：
//   start{turn,step} / chunk{index,time,chunk:StreamChunk} / end{outcome}；
//   StreamChunk：text-delta{index,text} / reasoning-delta{index,text} / 其余类型忽略。
// 缓冲生命周期：side-ask/start register / side-ask/dispose unregister；turn 变化清空（跨 turn
// 不串流）；host 重启缓冲丢失（日志回落接最终态，小窗收口只信 turnEnded 不受影响）。
// 上限：reasoning/text 各 32KB 尾保留（流式预览只需最近窗口；完整态以日志为准）。

export const LIVE_REASONING_CAP = 32 * 1024;
export const LIVE_TEXT_CAP = 32 * 1024;

function capText(s, cap) {
  return s.length <= cap ? s : s.slice(s.length - cap);
}

export function emptyLiveBuffer() {
  return { turn: null, reasoning: '', text: '', rev: 0 };
}

/**
 * Fold one assistant-stream frame into a live buffer (pure).
 * @param buf - current buffer (emptyLiveBuffer shape) or null.
 * @param frame - AssistantStreamFrame ({type:'start'|'chunk'|'end', ...}).
 * @returns next buffer (new object; input untouched).
 */
export function foldLiveFrame(buf, frame) {
  const cur = buf || emptyLiveBuffer();
  if (!frame || typeof frame !== 'object') return cur;
  if (frame.type === 'start') {
    const turn = typeof frame.turn === 'number' ? frame.turn : cur.turn;
    if (turn !== cur.turn) return { turn, reasoning: '', text: '', rev: cur.rev };
    return { ...cur, turn };
  }
  if (frame.type !== 'chunk') return cur;
  const chunk = frame.chunk;
  if (!chunk || typeof chunk.text !== 'string' || chunk.text === '') return cur;
  if (chunk.type === 'reasoning-delta') {
    return { ...cur, reasoning: capText(cur.reasoning + chunk.text, LIVE_REASONING_CAP), rev: cur.rev + 1 };
  }
  if (chunk.type === 'text-delta') {
    return { ...cur, text: capText(cur.text + chunk.text, LIVE_TEXT_CAP), rev: cur.rev + 1 };
  }
  return cur;
}

/**
 * Create the live relay: buffer registry + agent-stream subscription.
 * @param logger - optional host logger (warn on subscribe failure).
 * @returns {subscribe, register, unregister, read, dispose, buffers}.
 */
export function createLiveRelay(logger) {
  const buffers = new Map();
  let disposer = null;
  return {
    buffers,
    /** Subscribe host agent/assistant-stream (idempotent; failure only warns). */
    subscribe(ctx) {
      if (disposer || !ctx || typeof ctx.on !== 'function') return;
      try {
        disposer = ctx.on('agent/assistant-stream', ({ agent, frame }) => {
          try {
            const sid = agent && agent.session && agent.session.id;
            if (!sid || !buffers.has(sid)) return;
            buffers.set(sid, foldLiveFrame(buffers.get(sid), frame));
          } catch { /* 中继失败不影响主链路 */ }
        });
      } catch (e) {
        disposer = null;
        if (logger && typeof logger.warn === 'function') {
          logger.warn(`[dsh-tree-session] live 中继订阅 agent/assistant-stream 失败：${String((e && e.message) || e)}`);
        }
      }
    },
    /** Register a side-ask session into the relay set (start path). */
    register(sid) {
      if (typeof sid !== 'string' || !sid) return;
      if (!buffers.has(sid)) buffers.set(sid, emptyLiveBuffer());
    },
    /** Drop a session buffer (dispose path). */
    unregister(sid) { buffers.delete(sid); },
    /** Snapshot for the client poll endpoint (null when unregistered). */
    read(sid) {
      const b = buffers.get(sid);
      return b ? { reasoning: b.reasoning, text: b.text, rev: b.rev } : null;
    },
    dispose() {
      if (typeof disposer === 'function') {
        try { disposer(); } catch { /* ignore */ }
      }
      disposer = null;
      buffers.clear();
    },
  };
}