// dsh-tree-session · 回合标题

// 每回合 AI turnTitle 是「最新交流」的索引、summary_scope 的树行、
// 以及卡片标题的素材（所有 turnTitle 拼起来再总结）。
// DSH 没有 turnTitle 实体；本模块用插件自有 sidecar 补齐这一层语义蒸馏：
//   - 存储：<workspace>/.dsh-trees/<treeId>/turn-titles.json
//     { version:1, nodes: { [nodeId]: { [turnNo]: { title, hash, at } } } }
//   - 不写 session log、不碰 meow-memory（与它完全独立）；
//   - hash = 回合内容（真实用户消息 + 最终 AI 回答）的稳定 hash；内容变了才重生成；
//   - 生成失败不抛（返回 {ok:false, reason}），消费方回落「用户问题开头」。
// 回合号 = turn-model.collectRealTurns 的真实回合序号（#n 与 tree_read 引用语法同序）。

import fs from 'node:fs';
import path from 'node:path';
import * as store from './store.js';
import { runAnalyst } from './analyst.js';

export const TURN_TITLES_FILE = 'turn-titles.json';
export const TURN_TITLE_MAX = 20;

export const TURN_TITLE_SYSTEM = '你是回合标题生成器。根据用户提供的一个对话回合（用户提问 + AI 回答），生成一个简洁的回合标题：不超过20字的名词短语，概括这一回合的核心话题（反映用户想弄清楚什么，而不是提问句式）。直接输出标题本身，不要引号、不要解释、不要「标题：」前缀。';

export function turnTitlesPath(workspace, treeId) {
  return path.join(store.treeDir(workspace, treeId), TURN_TITLES_FILE);
}

export function readTurnTitles(workspace, treeId) {
  try {
    const p = turnTitlesPath(workspace, treeId);
    if (!fs.existsSync(p)) return { version: 1, nodes: {} };
    const o = JSON.parse(fs.readFileSync(p, 'utf8'));
    return { version: 1, nodes: o && typeof o === 'object' && o.nodes && typeof o.nodes === 'object' ? o.nodes : {} };
  } catch {
    return { version: 1, nodes: {} };
  }
}

export function writeTurnTitles(workspace, treeId, data) {
  const p = turnTitlesPath(workspace, treeId);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, nodes: (data && data.nodes) || {} }, null, 2), 'utf8');
  fs.renameSync(tmp, p);
  return p;
}

// 生产走 readTurnTitles 内联：tools.js titleOf / sideask 大纲。

export function setTurnTitle(workspace, treeId, nodeId, turnNo, entry) {
  const data = readTurnTitles(workspace, treeId);
  if (!data.nodes[nodeId]) data.nodes[nodeId] = {};
  data.nodes[nodeId][String(turnNo)] = entry;
  writeTurnTitles(workspace, treeId, data);
  return entry;
}

export function buildTurnTitleUserText(turn) {
  const u = String((turn && turn.userText) || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
  const a = String((turn && turn.aiText) || '').replace(/\s+/g, ' ').trim().slice(0, 1200);
  const parts = [];
  if (u) parts.push(`【用户】\n${u}`);
  if (a) parts.push(`【AI】\n${a}`);
  return parts.join('\n\n');
}

export function parseTurnTitle(text) {
  let t = String(text ?? '').trim();
  const first = t.split('\n')[0].trim()
    .replace(/^标题[:：]\s*/, '')
    .replace(/^["'「『]+/, '')
    .replace(/["'」』]+$/, '')
    .trim();
  if (!first) return '';
  return first.length > TURN_TITLE_MAX ? first.slice(0, TURN_TITLE_MAX) : first;
}

// 为一个真实回合生成并落盘回合标题。返回 {ok,title,skipped?,reason?}；永不抛。
// signal：作业队列 AbortSignal——插件 dispose/取消时中断在途 LLM。
export async function generateTurnTitle({ llm, config = {}, workspace, treeId, nodeId, turn, signal } = {}) {
  try {
    if (!workspace || !treeId || !nodeId || !turn) return { ok: false, reason: 'missing_args' };
    const material = buildTurnTitleUserText(turn);
    if (!material) return { ok: false, reason: 'no_content' };
    const data = readTurnTitles(workspace, treeId);
    const existing = data.nodes[nodeId] && data.nodes[nodeId][String(turn.n)];
    if (existing && existing.hash && existing.hash === turn.hash && existing.title) {
      return { ok: true, title: existing.title, skipped: 'unchanged' };
    }
    const { text } = await runAnalyst({ llm, config, system: TURN_TITLE_SYSTEM, userText: material, signal });
    const title = parseTurnTitle(text);
    if (!title) return { ok: false, reason: 'empty_title' };
    const entry = { title, hash: turn.hash || null, at: new Date().toISOString() };
    setTurnTitle(workspace, treeId, nodeId, turn.n, entry);
    return { ok: true, title, via: 'llm' };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) };
  }
}
