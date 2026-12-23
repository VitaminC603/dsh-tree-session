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
// cutCount: computeInheritCut 产物。返回 { seed, inheritedEventCount, stats } 或 null
// （cut 内无可种消息——源会话空/全剥离后为空，调用方降级为无 seed 物化）。
export function buildBranchTranscriptSeed(messageEvents, cutCount) {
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
  if (!events.length) return null;
  const lastTime = events[events.length - 1].time;
  push('session/end-seed', { inherited: true }, lastTime);
  return { seed: events, inheritedEventCount: events.length - 1, stats };
}
