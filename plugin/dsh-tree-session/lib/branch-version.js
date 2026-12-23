// dsh-tree-session · 版本分叉（branching-from-version）— 回合/版本计算与 seed 装配（纯函数）

// 语义  createBranchingCardFromVersion：
// EZ(messages, r) 定回合区间 [start,end]；取 ai 消息 versionId=n 的版本 u；
// 分支点 c = start>0 ? messages[start-1].id : "START"；createBranchingCard(源, c, Fk(u))
// = 继承到该回合之前 + 以该版本为起点。
// DSH 适配：
// - DSH log append-only 无 turnVersions 存储（记忆 0mxtzywub）→「版本」= 回合内第 N 条
//   assistant/message 记录（versionIndex 0-based），非版本存储；
// - 回合 = 相邻 user/message 记录之间的区间；
// - cut = 回合首条记录前一条消息 id（首回合=START），继承 exclusive（不继承回合首 user）；
// - seed = 继承前缀 + 版本消息，复用 buildBranchTranscriptSeed 的生命周期包裹
//   （cutCount+1 → 版本消息作为继承前缀末段入 log）。

import { messageEventId } from './seed.js';

// 回合区间：每条 user/message 记录开一个回合，区间止于下一条 user/message 之前。
// 返回 [{start, end}]（end exclusive）；无 user/message → []。
export function turnBoundaries(messageEvents) {
  const msgs = Array.isArray(messageEvents) ? messageEvents : [];
  const starts = [];
  msgs.forEach((m, i) => { if (m && m.type === 'user/message') starts.push(i); });
  const out = [];
  for (let i = 0; i < starts.length; i++) {
    out.push({ start: starts[i], end: i + 1 < starts.length ? starts[i + 1] : msgs.length });
  }
  return out;
}

// 选版本消息：turn [start,end) 内第 versionIndex 条（0-based）assistant/message。
// 拒绝路（语义明确）：turnIndex 越界 / 回合无 assistant / versionIndex 越界。
export function pickVersionEvent(messageEvents, turnIndex, versionIndex) {
  const bounds = turnBoundaries(messageEvents);
  if (!Number.isInteger(turnIndex) || turnIndex < 0 || turnIndex >= bounds.length) {
    return { ok: false, code: 'turn_out_of_range', message: `turnIndex=${turnIndex} 越界（共 ${bounds.length} 回合）` };
  }
  const { start, end } = bounds[turnIndex];
  const assistants = [];
  for (let i = start; i < end; i++) {
    const m = messageEvents[i];
    if (m && m.type === 'assistant/message') assistants.push({ index: i, event: m });
  }
  if (!assistants.length) {
    return { ok: false, code: 'turn_no_assistant', message: `回合 ${turnIndex} 无 assistant 消息（版本分叉需要版本）` };
  }
  if (!Number.isInteger(versionIndex) || versionIndex < 0 || versionIndex >= assistants.length) {
    return { ok: false, code: 'version_out_of_range', message: `versionIndex=${versionIndex} 越界（本回合 ${assistants.length} 个版本）` };
  }
  return { ok: true, event: assistants[versionIndex].event, index: assistants[versionIndex].index };
}

// 版本分叉解析：cutCount（=回合首索引，exclusive 继承其前消息）+ cutId（前一条消息 id 或 START）+ 版本事件。
export function resolveVersionBranch(messageEvents, turnIndex, versionIndex) {
  const bounds = turnBoundaries(messageEvents);
  if (!Number.isInteger(turnIndex) || turnIndex < 0 || turnIndex >= bounds.length) {
    return { ok: false, code: 'turn_out_of_range', message: `turnIndex=${turnIndex} 越界（共 ${bounds.length} 回合）` };
  }
  const picked = pickVersionEvent(messageEvents, turnIndex, versionIndex);
  if (!picked.ok) return picked;
  const cutCount = bounds[turnIndex].start;
  const cutId = cutCount > 0 ? (messageEventId(messageEvents[cutCount - 1]) || 'START') : 'START';
  return { ok: true, cutCount, cutId, versionEvent: picked.event };
}

// seed 事件数组 = 继承前缀 msgs[0..cut) + 版本消息（交 buildBranchTranscriptSeed(seedEvents, cut+1) 复用）。
export function buildVersionSeedEvents(messageEvents, cutCount, versionEvent) {
  const all = Array.isArray(messageEvents) ? messageEvents : [];
  const cut = Number.isFinite(cutCount) ? Math.max(0, Math.min(cutCount, all.length)) : all.length;
  return all.slice(0, cut).concat([versionEvent]);
}