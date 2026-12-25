// dsh-tree-session · 分支卡数据级继承 — transcript seed 构造（纯函数）

// 调研依据（调研结论 + 实证，验证脚本用 DSH 真实校验器全链路跑通）：
// - DSH 会话 log（session.v4.jsonl.zstd 格式）= header 行（type:'session'，严格 shape）+ JSONL 事件行
//   （{type, seq, time, data}，seq 从 0 连续且 = 行索引；surface 事件另带 surfaceOp）。
//   物理 = zstd 拼接帧（header 独立帧 + 每批事件一帧，checksum）。
// - 读时 assertV4LifecycleRelationships 强制生命周期关系：assistant/message 必须处于
//   open turn+step（requireStep）→ **裸 user/assistant 消息记录读回必败**
//   （实证错误「assistant/message does not match an open turn and step」，候选 B）。
//   user/message 无 turn/step 要求（validator 对 append 型 user 消息只查 source）。
// - 故 seed = 合成生命周期包裹：每条 assistant 消息独立合成 turn/step
//   （turn/start→step/start→assistant/message→step/end→turn/end{completed}）；
//   tool-call 块必须剥除（否则悬空 tool call 使 turn/end closeTools 失败）。
// - 尾部 session/end-seed {inherited:true} 标记 = 继承cut（inheritedEventCount = 标记索引，
//   对齐 buildForkSeed 语义：标记不在继承前缀内）。
// - 运行链（实证 dsh-agent-loop/dsh-session-data-persisted 源码）：
//   agents.create({seed, meta.isSeeded, inheritedEventCount, parentSource})
//   → sessionData.createData：checkSessionLog（构建期）+ validateSessionLog（surface replay，
//   「must pass surface replay before any byte is stored」fail-fast）
//   → persistence.create：seed 作为首 append 批原子物化（header 帧 + seed 帧）。
//   子 loop 轮次续接：turnBoundary 投影折全 log（含继承段）→ lastTurn=N → 首活 turn=N+1，
//   与 validator nextTurn 一致。
// - cut 语义已对齐通用形态：
//   START=首条消息前分叉 → 不继承（语义=forked before turn #1）；
//   命中 → inclusive 含该消息本身继承；
//   未命中（陈旧 id）→ 全继承兜底；null/空=未解析默认（创建时源卡不可读）→
//   继承到源卡最新（DSH 适配：物化时解析，与旧「START=全继承」默认行为一致）。
// - 保护头补充：DSH session.v4 读回校验器强制「surface 首帧必须是
//   system/message」（protected first surface head——dsh-session-persistence-jsonl
//   worker foldSurface/restore 路径 "system/message requires a protected first surface
//   head"；仅 surfaceOp=append 且 surface 长度 0 的 system/message 置 protectedHead）。
//   以 user/message 起始的 seed → 首活 turn 核心追加系统提示词帧 → 读回必败
//   （历史加载失败，实证 6 张分支卡全中）。对齐 buildForkSeed 语义：原生 fork
//   全量拷贝源前缀（含头帧）；本 builder 前置头帧为合成 turn 1——headFrame
//   （readSessionSystemHead 产物）有效 → 拷贝源卡头帧（坐标归一 1/1）；
//   缺失/无效 → 合成占位头（调用方 warn，诊断纪律留痕）。
// - 记忆注入块剥离：父卡 user 消息常带 meow-memory 注入（===== 长期记忆 =====…），
//   属 harness 工件非对话内容，seed 剥离之（收口：逐块包 message-io 共享文本级
//   实现，不再自有头/尾标记副本——格式变化只坏一处）。
import { stripMemoryInjection as stripMemoryInjectionText } from './message-io.js';

// 剥离长期记忆注入块（content 块级）：——块级变体包
// message-io 共享文本级实现（唯一实现）。块级语义：非 text 块原样透传；text 块剥空
//（纯注入块）→ 丢弃该块；剥后文本与原块一致（无注入）→ 保留原块（含块上附加字段）。
export function stripMemoryInjection(content) {
  if (!Array.isArray(content)) return [];
  const out = [];
  for (const b of content) {
    if (!b || b.type !== 'text' || typeof b.text !== 'string') { out.push(b); continue; }
    const rest = stripMemoryInjectionText(b.text);
    if (!rest) continue; // 剥空（纯注入块）→ 丢弃
    if (rest === b.text) out.push(b); // 无注入且无变化 → 原块保留
    else out.push({ type: 'text', text: rest });
  }
  return out;
}

// 剥除 tool 相关块（tool-call/tool-addition/tool-removal）：seed 不合成 tool 生命周期，
// 悬空 tool-call 会令 turn/end closeTools 校验失败。
export function stripToolBlocks(content) {
  if (!Array.isArray(content)) return [];
  return content.filter((b) => b && b.type !== 'tool-call' && b.type !== 'tool-addition' && b.type !== 'tool-removal');
}

// 消息事件的稳定 id（user: data.id；assistant: data.message.id）——与 readSessionMessages /
// api session-messages 端点的 id 空间一致（branchingSourceMessageId 由此空间产生）。
export function messageEventId(e) {
  if (!e || typeof e !== 'object') return null;
  if (e.type === 'user/message') return (e.data && e.data.id) || null;
  if (e.type === 'assistant/message') return (e.data && e.data.message && e.data.message.id) || null;
  return null;
}

// —— 保护头（见文件头补充）——
// 占位文本：源卡头帧不可读时合成最小头。DSH 校验器只查头帧结构/位置
// （surface 首帧=system/message append），不查内容；占位文本仅作为系统消息
// 出现在历史视图（诚实标注 + 诊断纪律留痕）。
export const HEAD_PLACEHOLDER_TEXT = '[继承系统头 · 源卡头帧不可读]';

// 头帧归一：拷贝源卡头帧 message（content 块/id/source 全保留——对齐
// buildForkSeed 全前缀拷贝语义），仅把 turn/step 坐标归一为合成 turn 1/step 1
// （与头包裹生命周期对齐）。无效（缺 message/content 数组）→ null → 调用方合成占位头。
export function normalizeHeadMessage(headFrame) {
  if (!headFrame || headFrame.type !== 'system/message') return null;
  const d = headFrame.data;
  if (!d || typeof d !== 'object') return null;
  const msg = d.message;
  if (!msg || typeof msg !== 'object' || !Array.isArray(msg.content)) return null;
  return { ...d, turn: 1, step: 1, message: { ...msg, role: 'system' } };
}

// 继承 cut：返回应继承的消息条数。
// START → 0（首条前分叉，不继承）；
// null/空串 → 未解析默认 → 全继承（继承到源卡最新，DSH 适配）；
// 命中 → i+1（inclusive，含该消息本身）；
// 未命中（陈旧 id）→ 全继承兜底（findIndex -1 不截断）。
export function computeInheritCut(messageEvents, branchingSourceMessageId) {
  const msgs = Array.isArray(messageEvents) ? messageEvents : [];
  if (branchingSourceMessageId === 'START') return 0;
  if (!branchingSourceMessageId) return msgs.length;
  for (let i = 0; i < msgs.length; i++) {
    const id = messageEventId(msgs[i]);
    if (id && id === branchingSourceMessageId) return i + 1;
  }
  return msgs.length;
}

// 构造分支卡 transcript seed（合成生命周期包裹，见文件头调研依据）。
// messageEvents: readSessionMessageEvents 产物（user/assistant 原始事件，append 型）；
// cutCount: computeInheritCut 产物；headFrame: readSessionSystemHead 产物（保护头，
// 可 null——null/无效 → 合成占位头）。返回 { seed, inheritedEventCount, stats, headSource }
// 或 null（cut 内无可种消息——源会话空/全剥离后为空，调用方降级为无 seed 物化）。
export function buildBranchTranscriptSeed(messageEvents, cutCount, headFrame = null) {
  const all = Array.isArray(messageEvents) ? messageEvents : [];
  const cut = Number.isFinite(cutCount) ? Math.max(0, Math.min(cutCount, all.length)) : all.length;
  const msgs = all.slice(0, cut);
  const events = [];
  let seq = 0;
  let turn = 0;
  let turnOpen = false;
  let stepInTurn = 0;
  const stats = { users: 0, assistants: 0, skippedEmpty: 0 };
  // seed 构造基线（惰性）——首条消息 time 不可判定
  //（null）时的兜底时间。单一基线（非逐消息 Date.now() 散布）：同输入同 seed（确定性）。
  let seedBase = null;
  const push = (type, data, time, extra) => {
    events.push(Object.assign({ type, seq: seq++, time, data }, extra || {}));
  };
  const closeTurn = () => {
    if (!turnOpen) return;
    const t = events.length ? events[events.length - 1].time : Date.now();
    push('turn/end', { turn, reason: { kind: 'completed' } }, t);
    turnOpen = false;
  };
  // —— 保护头：合成 turn 1 整turn承载头帧（turn/start→step/start→system/message→
  // step/end→turn/end），消息 turn 从 2 续起（见文件头保护头补充）。
  // 头时间 = 源卡头帧时间（源日志最早，单调性成立）；不可判定 → 对齐首条可继承
  // 消息时间；全无 → 构造基线（与 seedBase 同纪律，确定性）。
  const normalizedHead = normalizeHeadMessage(headFrame);
  const headSource = normalizedHead ? 'copied' : 'synthetic';
  let headTime = headFrame && Number.isFinite(headFrame.time) ? headFrame.time : null;
  if (headTime === null) {
    const firstFinite = msgs.find((m) => m && Number.isFinite(m.time));
    if (firstFinite) headTime = firstFinite.time;
    else { if (seedBase === null) seedBase = Date.now(); headTime = seedBase; }
  }
  const headData = normalizedHead || {
    turn: 1, step: 1,
    message: { role: 'system', content: [{ type: 'text', text: HEAD_PLACEHOLDER_TEXT }] },
  };
  push('turn/start', { turn: 1 }, headTime);
  push('step/start', { turn: 1, step: 1 }, headTime);
  push('system/message', headData, headTime, { surfaceOp: 'append' });
  push('step/end', { turn: 1, step: 1 }, headTime);
  push('turn/end', { turn: 1, reason: { kind: 'completed' } }, headTime);
  turn = 1; // 头占用 turn 1
  for (const m of msgs) {
    if (!m || (m.type !== 'user/message' && m.type !== 'assistant/message')) continue;
    // 缺 time 保持 null（readSessionMessageEvents 不再 Date.now() 回退）。
    // null=不可判定 → 继承前一 seed 事件时间（单调性；同输入同 seed）；全无可用
    //（首条即 null）→ 构造基线（惰性单次，非逐消息散布）。
    let time;
    if (Number.isFinite(m.time)) {
      time = m.time;
    } else {
      const lastEvt = events.length ? events[events.length - 1].time : null;
      if (Number.isFinite(lastEvt)) time = lastEvt;
      else { if (seedBase === null) seedBase = Date.now(); time = seedBase; }
    }
    if (m.type === 'user/message') {
      const content = stripMemoryInjection(m.data && m.data.content);
      if (!content.length) { stats.skippedEmpty += 1; continue; }
      closeTurn();
      push('turn/start', { turn: ++turn }, time);
      turnOpen = true;
      stepInTurn = 0;
      push('user/message', Object.assign({}, m.data, { content }), time, { surfaceOp: 'append' });
      stats.users += 1;
    } else {
      const msg = m.data && m.data.message;
      if (!msg || typeof msg !== 'object') { stats.skippedEmpty += 1; continue; }
      const content = stripToolBlocks(msg.content);
      if (!content.length) { stats.skippedEmpty += 1; continue; }
      if (!turnOpen) {
        push('turn/start', { turn: ++turn }, time);
        turnOpen = true;
        stepInTurn = 0;
      }
      stepInTurn += 1;
      push('step/start', { turn, step: stepInTurn }, time);
      push('assistant/message', {
        turn,
        step: stepInTurn,
        message: Object.assign({}, msg, { content }),
        stream: Array.isArray(m.data.stream) ? m.data.stream : [],
        ...(m.data.usage !== undefined ? { usage: m.data.usage } : {}),
        ...(m.data.interrupted === true ? { interrupted: true } : {}),
      }, time, { surfaceOp: 'append' });
      push('step/end', { turn, step: stepInTurn }, time);
      stats.assistants += 1;
    }
  }
  closeTurn();
  // 剥离后无消息 → null（调用方降级无 seed 物化；头帧随弃——仅有头无消息的
  // seed 无继承语义）。头已前置 push，空判据用消息计数而非 events.length。
  if (stats.users + stats.assistants === 0) return null;
  const lastTime = events[events.length - 1].time;
  push('session/end-seed', { inherited: true }, lastTime);
  return { seed: events, inheritedEventCount: events.length - 1, stats, headSource };
}
