// dsh-tree-session · 会话消息读取（session.v4.jsonl.zstd，带 id + time）
// 绕开 client eventSource 串线。
// 消费方：api.js get-session-messages；session.js 分支卡继承历史 transcript 注入；
// sessions.js 物化缺省读函数；branch-rewrite.js 读时惰性重写（time=事件行 epoch ms，
// 作 cut 时间回溯锚点——cut 必先于分支创建选定，取最后一条 time ≤ 节点 createdAt 的消息
// 为最近存活前驱）；seed.js 分支卡数据级继承（readSessionMessageEvents 原始事件，
// 见 lib/seed.js 头注）；card-title.js AI 标题素材；project-memory.js 跨卡片 turn 收集。

// 本模块 5+ 个读函数全部改为 lib/session-log-store.js 的薄封装——
// 路径收敛（DSH_HOME 优先）、sid→path 索引缓存、(mtimeMs,size)+LRU 解析缓存、一次解压共享。
// readSessionTurnEnded 改「最后一个 turn 是否 completed」（turn/start..turn/end 配对）。
import {
  getSessionEvents, locateSession, sessionFileStat, sessionsRootPath, dshHome,
} from './session-log-store.js';

export function extractTextContent(content) {
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

// reasoning parts 透传（小窗实时思考链 best-effort 源；主窗走 live 事件流，
// 小窗走日志轮询——reasoning 落不落日志取决于模型/effort）。
export function extractReasoningContent(content) {
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && (b.type === 'reasoning' || b.type === 'thinking') && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

// 长期记忆注入块剥离（meow-memory 首轮注入拼在首条用户消息前：头「===== 长期记忆」
// 尾「用户本轮的消息在下方」）。凡读 session 消息喂 LLM 的路径（命名/摘要/标题/项目
// 记忆）都要过这道剥离——不剥则 LLM 素材变记忆 blob、产出总结错对象
//（session.js extractFirstUserText 同纪律，此处为可复用共享形态）。
// 唯一实现收口——本函数是唯一文本级实现；seed.js
// 块级变体逐块包本实现（见 seed.js），card-title.js 已改 import 本函数（自有副本删除）。
// 注入标记格式变化时只改这一处（多份独立实现会让格式变化只坏部分提炼路径）。
const MEMORY_HEAD_MARK = '===== 长期记忆';
const MEMORY_TAIL_MARK = '用户本轮的消息在下方';
export function stripMemoryInjection(text) {
  let t = String(text ?? '');
  const i = t.indexOf(MEMORY_TAIL_MARK);
  if (i !== -1) t = t.slice(i + MEMORY_TAIL_MARK.length).replace(/^[。）\s]+/, '');
  else if (t.trimStart().startsWith(MEMORY_HEAD_MARK)) t = '';
  return t.trim();
}

// 读会话消息（user/assistant 文本块 + tool/call 摘要），带 id 供分支点截断、
// 带 time（事件行 epoch ms，缺省 null）供分支点回溯锚定。
// 无文件/异常返回 null（调用方降级）。共享解析缓存（一次解压多读共享）。
export function readSessionMessages(sessionId) {
  const events = getSessionEvents(sessionId);
  if (events === null) return null;
  const out = [];
  for (const o of events) {
    const d = (o && o.data) || o;
    const time = Number.isFinite(o.time) ? o.time : null;
    if (o.type === 'user/message') {
      const t = extractTextContent(d.content);
      if (t) out.push({ id: d.id || o.id || null, role: 'user', text: t, time });
    } else if (o.type === 'assistant/message') {
      const m = d.message || d;
      const t = extractTextContent(m && m.content);
      const r = extractReasoningContent(m && m.content);
      if (t || r) out.push({ id: m.id || d.id || o.id || null, role: 'assistant', text: t, reasoning: r, time });
    } else if (o.type === 'tool/call') {
      out.push({ id: null, role: 'tool', text: '🔧 ' + (d.name || 'tool'), time });
    }
  }
  return out;
}

// 原始会话事件流（含 turn/start、turn/end、step、user/assistant/tool 等全类型，
// 保留 surfaceOp/source/seq/time）——真实回合模型 turn-model.js 的唯一数据源。
// 直接复用 session-log-store 共享解析（不再独立缓存/独立解压）。
export function readSessionRawEvents(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  return getSessionEvents(sessionId);
}

// 行级思考映射数据源：open turn（turn/start 在且其后无 turn/end）且文件 mtime 新鲜
// （<freshMs）= 成员正在思考的启发式（host 无现成 agent running 服务；open turn+新鲜度避免
// 死 turn 残留误报——崩溃会话的 open turn mtime 陈旧即不报）。
// 路径走 session-log-store（DSH_HOME 优先）+ 共享解析缓存（不再每次重解压）。
export function readSessionThinking(sessionId, freshMs = 15000) {
  const st = sessionFileStat(sessionId);
  if (!st) return false; // 文件缺失=已删=非思考
  if (Date.now() - st.mtimeMs > freshMs) return false;
  const events = getSessionEvents(sessionId);
  if (!events) return false;
  let open = false;
  for (const o of events) {
    if (o.type === 'turn/start') open = true;
    else if (o.type === 'turn/end') open = false;
  }
  return open; // 最后一个 turn 事件是 turn/start（未闭合）= 思考中
}

// 指针档：turn 收集需 tool/call 事件并入流做逐轮归属
// （材料指针=read/tree_read 文件路径/节点 id；附件指针=用户非文本块）。返回 log 序的
// user/message + assistant/message + tool/call（{seq,time,type,data}）；surfaceOp 过滤
// 只施于 message 事件（tool/call 无 surfaceOp 字段）。
// 缺 time 保持 null（「null=不可判定」约定延伸——
// 旧 Date.now() 回退使同一日志两次读取时间不同）。消费方核实：生产零调用方（回合归属
// 实际走 readSessionRawEvents 原始事件+log 序）；time 若被消费按「null=不可判定」处理。
export function readSessionLogEvents(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  const events = getSessionEvents(sessionId);
  if (events === null) return null;
  const out = [];
  for (const o of events) {
    if (!o || (o.type !== 'user/message' && o.type !== 'assistant/message' && o.type !== 'tool/call')) continue;
    if (o.type !== 'tool/call' && o.surfaceOp !== 'append') continue;
    out.push({ seq: o.seq, time: Number.isFinite(o.time) ? o.time : null, type: o.type, data: o.data });
  }
  return out;
}

// turn 结束判定改「最后一个 turn 是否 completed」——
// turn/start..turn/end 配对，最后一个未闭合 turn 即未结束。
// 若用 some(turn/end)：日志里出现过任一 turn/end 即恒 true → 旁问小窗复用同一会话
// 再追问时，新一轮刚发出就被判「已结束」→ 收口提前、答案截断。
export function readSessionTurnEnded(sessionId) {
  const events = getSessionEvents(sessionId);
  if (events === null) return false;
  let inTurn = false;
  let sawEnd = false;
  for (const o of events) {
    if (o.type === 'turn/start') inTurn = true;
    else if (o.type === 'turn/end') { inTurn = false; sawEnd = true; }
  }
  return sawEnd && !inTurn; // 有结束记录 且 当前无未闭合 turn
}

// 读会话原始消息事件（user/message + assistant/message，仅 surfaceOp='append'——
// compaction replace 型消息已被压缩遮蔽，不属可见 transcript）。seed 需要原始 data
// （content 块/source/id/stream），故与 readSessionMessages 的文本提取分开。
// 返回 [{type, data, time, surfaceOp}]（seq 序 = log 序）；无文件/异常返回 null。
// 缺 time 保持 null（不再 Date.now() 回退——同一日志
// 两次读取时间不同，影响 seed/分支时间过滤）；消费方按「null=不可判定」处理：
// seed.js 继承前一事件时间/构造基线（确定性），branch-rewrite backtrackCut 视同候选（宽进）。
export function readSessionMessageEvents(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  const events = getSessionEvents(sessionId);
  if (events === null) return null;
  const out = [];
  for (const o of events) {
    if (!o || (o.type !== 'user/message' && o.type !== 'assistant/message')) continue;
    if (o.surfaceOp !== 'append') continue;
    out.push({ type: o.type, data: o.data, time: Number.isFinite(o.time) ? o.time : null, surfaceOp: o.surfaceOp });
  }
  return out;
}

// 读会话保护系统头帧（首条 surfaceOp='append' 的 system/message）。
// 消费方：sessions.js 分支卡数据级继承——seed.js 把它前置进 seed 首事件。
// 依据：DSH session.v4 读回校验器强制「surface 首帧必须是 system/message」
// （protected first surface head；dsh-session-persistence-jsonl worker：
// foldSurface/restore 路径 "system/message requires a protected first surface head"）。
// 以 user/message 起始的 seed → 首活 turn 核心追加系统提示词帧 → 读回必败。
// 共享 getSessionEvents 解析缓存（一次解压多读共享）。
// 返回 {type, data, time, surfaceOp}（与 readSessionMessageEvents 元素同形态）；
// 无文件/无头帧 → null（调用方合成占位头并 warn）。
export function readSessionSystemHead(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return null;
  const events = getSessionEvents(sessionId);
  if (events === null) return null;
  for (const o of events) {
    if (!o || o.type !== 'system/message') continue;
    if (o.surfaceOp !== 'append') continue;
    return { type: o.type, data: o.data, time: Number.isFinite(o.time) ? o.time : null, surfaceOp: o.surfaceOp };
  }
  return null;
}

// 路径面 re-export（调用方收敛到 session-log-store 的 DSH_HOME 感知路径）。
export { sessionsRootPath, dshHome, locateSession };
