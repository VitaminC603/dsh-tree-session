// dsh-tree-session · 真实回合模型

// 为什么需要：DSH session.v4 日志里 user/message 混着大量合成消息（其它插件注入：
// meow-memory snapshot/notice/reflect、runtime/time/skill/agent-instructions、goal、
// schedule、cua-activity、fast-mode、user-approval、compact-checkpoint…），
// 且 assistant/message 一次 turn 内可能有多条（工具循环中的过程发言 + 最终回答）。
// 「回合」= 用户消息（users[]）+ 一条 AI 回答（通用形态语义）；我们把它映射成：
//   - 结构边界用 DSH 的 turn/start … turn/end（assistant/tool 事件带 data.turn/step）；
//   - 一个 DSH turn 里至少有一条真实用户消息（source.kind === 'user'）才算一个真实回合；
//   - 回合内多条真实用户消息合并（steering）；AI 回答取本回合最后一条有正文的
//     assistant/message；全合成轮（如 meow-memory 记忆轮）不算回合；
//   - 回合号 #n = 真实回合序号 1..N（不是 DSH 原始 turn 号，后者含自动记忆轮）。
// 兼容：没有 turn/start 的旧日志/单测夹具走回退分组（真实 user 消息起新回合，后续
// assistant/tool 归入当前回合）。

// 消费方（全部走这一套，禁止再各自 sanitize）：
//   tree_read transcript/outline/search、标题素材/兜底、回合标题、项目记忆增量输入、
//   Latest exchanges、summary_scope 回合数/行、根节点命名。

import { readSessionRawEvents, readSessionMessages, stripMemoryInjection, extractTextContent } from './message-io.js';

const REMINDER_INLINE_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
const LEGACY_SYNTHETIC_RE = /^\s*(?:【meow-memory|\[meow-memory|\[SCHEDULE|\[goal|<goal_round>|\[subagent|\[background job|\[tool-goal)/i;

function sourceKind(ev) {
  const k = ev && ev.data && ev.data.source && ev.data.source.kind;
  return typeof k === 'string' ? k : '';
}

// 真实用户侧来源：DSH 原生用户输入 'user' + 用户意图的跨会话转述 'agent-message/relay'
// 。
// 其它 plugin:* / runtime-context / time-context / goal / schedule / user-approval … 不算。
const REAL_USER_KINDS = new Set(['user', 'agent-message']);

// 合成 user 消息判定：有 source.kind → 只认 'user'；没有 source 的旧日志才回退内容判断。
export function isRealUserEvent(ev) {
  if (!ev || ev.type !== 'user/message') return false;
  if (ev.surfaceOp && ev.surfaceOp !== 'append') return false; // compaction 替换遮蔽
  const k = sourceKind(ev);
  if (k) return REAL_USER_KINDS.has(k);
  const raw = extractTextContent(ev.data && ev.data.content);
  const clean = extractRealUserText(ev);
  if (!clean) return false;
  if (/^\s*<system-reminder>/i.test(raw)) return false;
  if (LEGACY_SYNTHETIC_RE.test(clean)) return false;
  return true;
}

// 真实用户消息正文：text 块 → 去内嵌 system-reminder → 剥 meow-memory 长期记忆注入块。
export function extractRealUserText(ev) {
  const d = (ev && ev.data) || {};
  let t = extractTextContent(d.content);
  t = t.replace(REMINDER_INLINE_RE, '');
  t = stripMemoryInjection(t);
  return t.replace(/\u0000/g, '').trim();
}

export function extractAssistantText(ev) {
  if (!ev || ev.type !== 'assistant/message') return '';
  const d = ev.data || {};
  const m = d.message || d;
  return extractTextContent(m && m.content).trim();
}

function assistantMessageId(ev) {
  const d = (ev && ev.data) || {};
  const m = d.message || d;
  return (m && m.id) ?? d.id ?? null;
}

function userMessageId(ev) {
  return (ev && ev.data && ev.data.id) ?? null;
}

// 稳定内容 hash（回合标题缓存失效判据；不强求密码学强度）。
export function hashTurn(turn) {
  const s = String((turn && turn.userText) || '') + '\u0001' + String((turn && turn.aiText) || '');
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

function finalizeTurn(cur, hasTurnEvents, out) {
  const users = [];
  const assistants = [];
  const userMessageIds = [];
  const msgIds = [];
  for (const ev of cur.events) {
    if (!ev) continue;
    if (ev.type === 'user/message') {
      if (!isRealUserEvent(ev)) continue;
      const t = extractRealUserText(ev);
      if (!t) continue;
      users.push(t);
      const id = userMessageId(ev);
      if (id) { userMessageIds.push(id); msgIds.push(id); }
    } else if (ev.type === 'assistant/message') {
      const id = assistantMessageId(ev);
      if (id) msgIds.push(id);
      const t = extractAssistantText(ev);
      if (t) assistants.push({ text: t, time: Number.isFinite(ev.time) ? ev.time : null, step: ev.data && ev.data.step != null ? ev.data.step : null });
    }
  }
  if (!users.length) return; // 全合成轮（自动记忆轮等）→ 不是真实回合
  const finalAi = assistants.length ? assistants[assistants.length - 1] : null;
  const firstUserEvent = cur.events.find((e) => e && e.type === 'user/message' && isRealUserEvent(e));
  const time = Number.isFinite(firstUserEvent && firstUserEvent.time)
    ? firstUserEvent.time
    : (Number.isFinite(cur.startedAt) ? cur.startedAt : null);
  const lastEventTime = [...cur.events].reverse().find((e) => e && Number.isFinite(e.time))?.time ?? time;
  const completedAt = Number.isFinite(cur.endedAt) ? cur.endedAt : (finalAi && Number.isFinite(finalAi.time) ? finalAi.time : lastEventTime);
  const turn = {
    n: out.length + 1,
    rawTurn: cur.rawTurn,
    userText: users.join('\n'),
    users,
    userMessageIds,
    aiText: finalAi ? finalAi.text : '',
    assistantTexts: assistants.map((a) => a.text),
    msgIds,
    time,
    startedAt: Number.isFinite(cur.startedAt) ? cur.startedAt : time,
    endedAt: Number.isFinite(cur.endedAt) ? cur.endedAt : null,
    completedAt,
    completed: hasTurnEvents ? !!cur.ended : !!finalAi,
    endReason: cur.endReason ?? null,
    events: cur.events,
  };
  turn.hash = hashTurn(turn);
  out.push(turn);
}

// 纯函数：从原始事件流切真实回合（不读盘，单测友好）。
export function collectTurns(events) {
  if (!Array.isArray(events)) return [];
  const hasTurnEvents = events.some((e) => e && e.type === 'turn/start');
  const out = [];
  let cur = null;
  const flush = () => {
    if (cur) finalizeTurn(cur, hasTurnEvents, out);
    cur = null;
  };
  for (const ev of events) {
    if (!ev || typeof ev.type !== 'string') continue;
    if (hasTurnEvents) {
      if (ev.type === 'turn/start') {
        flush();
        cur = { rawTurn: ev.data && ev.data.turn != null ? ev.data.turn : null, events: [], startedAt: Number.isFinite(ev.time) ? ev.time : null, endedAt: null, ended: false, endReason: null };
        continue;
      }
      if (ev.type === 'turn/end') {
        if (cur) {
          cur.ended = true;
          cur.endedAt = Number.isFinite(ev.time) ? ev.time : null;
          cur.endReason = (ev.data && ev.data.reason && ev.data.reason.kind) || (ev.data && ev.data.reason) || null;
        }
        continue;
      }
      if (!cur) continue;
      if (ev.type === 'user/message') {
        if (ev.surfaceOp && ev.surfaceOp !== 'append') continue;
        if (isRealUserEvent(ev)) cur.events.push(ev);
      } else if (ev.type === 'assistant/message') {
        if (ev.surfaceOp && ev.surfaceOp !== 'append') continue;
        cur.events.push(ev);
      } else if (ev.type === 'tool/call') {
        cur.events.push(ev);
      }
      continue;
    }
    // 回退分组（旧日志/测试夹具无 turn/start）
    if (ev.type === 'user/message') {
      if (!isRealUserEvent(ev)) continue;
      flush();
      cur = { rawTurn: null, events: [ev], startedAt: Number.isFinite(ev.time) ? ev.time : null, endedAt: null, ended: false, endReason: null };
    } else if (ev.type === 'assistant/message') {
      if (!cur) continue;
      if (ev.surfaceOp && ev.surfaceOp !== 'append') continue;
      cur.events.push(ev);
      cur.endedAt = Number.isFinite(ev.time) ? ev.time : cur.endedAt;
    } else if (ev.type === 'tool/call') {
      if (cur) cur.events.push(ev);
    }
  }
  flush();
  return out;
}

// 读一个会话的真实回合（turnNo 1..N）。inheritSeed 节点按 createdAt 滤掉继承段。
export function collectRealTurns(sessionId, { readEvents = readSessionRawEvents, inheritSeed = false, createdAt = null } = {}) {
  if (!sessionId) return [];
  let events = null;
  try { events = readEvents(sessionId); } catch { events = null; }
  if (!Array.isArray(events) || !events.length) return [];
  if (inheritSeed && createdAt) {
    const ms = new Date(createdAt).getTime();
    if (Number.isFinite(ms)) events = events.filter((e) => !Number.isFinite(e && e.time) || e.time >= ms);
  }
  return collectTurns(events);
}

// 真实用户消息文本（根命名等只需要“首条真实用户消息”的场景）：deriveMessages 形态的消息。
export function extractFirstRealUserText(messages) {
  if (!Array.isArray(messages)) return '';
  for (const m of messages) {
    if (!m || m.role !== 'user') continue;
    const k = m.source && typeof m.source === 'object' ? m.source.kind : '';
    if (typeof k === 'string' && k && !REAL_USER_KINDS.has(k)) continue;
    const blocks = Array.isArray(m.content) ? m.content : [];
    let text = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join(' ');
    if (!text) text = typeof m.content === 'string' ? m.content : '';
    text = text.replace(REMINDER_INLINE_RE, '');
    text = stripMemoryInjection(text);
    const clean = String(text).replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    if (/^\s*<system-reminder>/i.test(clean)) continue;
    if (LEGACY_SYNTHETIC_RE.test(clean)) continue;
    return clean;
  }
  return '';
}
