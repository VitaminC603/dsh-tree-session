// dsh-tree-session · resident 周期摘要循环（聚合函数 + 注入段）
// week/month/semester 分段摘要 +
// 【上一次X】接续 + pendingCorrections 注入。
// q+j：system prompt=q 语义（结构化字段
// title/summary/fromIndex/toIndex/extendsPrevious）+JSON 格式契约（适配）；产出解析=
// parseStructuredDigest（覆盖校验）优先、markdown 小节降级；档位标签对齐 j 语言包
// （周总结/月总结/学期总结）。决定基线：三档独立（无级联无取代链）。

// DSH 适配：
//   - 周期聚合：读 .dsh-trees/_global 提炼 + 树节点 updatedAt 增量 → 分段摘要写
//     _global 条目族 `digest-<period>-<YYYY-MM-DD>`（meow-memory topic 为可选去向，
//     本框架落 _global——无 meow-memory 写依赖、可单测）；
//   - 【上一次X】接续：buildDigestUserPrompt 带上一份摘要标题+摘要（V/K 函数语义）；
//   - pendingCorrections 适配：DSH 无消息编辑事件 → 退化为「近期改过 summary 的节点
//     清单」注入下次摘要 prompt（既定近似）；
//   - 接续注入：renderSessionMemoryBlock 供 tree-state 节注入【上一次X】段
//     （session_memory 块共用同一路径，「别做两套」纪律）；
//   - **周期 schedule 任务需用户显式授权才创建**：本模块只落
//     聚合函数+注入段；runDigest 是聚合脚本本体（llm 注入），schedule 接线为后续项。
//   - 云通道（Supabase/IDB）N/A——只做 local 语义（已知坑）。

// 纯函数为主；runDigest 依赖注入 llm（mock 可测）。store 直接模块引用（纯文件系统模块）。

import * as store from './store.js';
import { readTreeMemory } from './tree-memory.js';
import { resolveMode } from './modes.js';
import { diagLog } from './diag.js';
import fs from 'node:fs';
import path from 'node:path';

export const DIGEST_PERIODS = ['week', 'month', 'semester'];
// j：档位标签对齐 j 语言包词汇（周总结/月总结/年总结/段落总结）
// ——「摘要」统一改「总结」；semester 为我方自有档（通用形态顶层=年，决定
// 维持三档独立），标签按同风格命名。
export const DIGEST_PERIOD_LABELS = { week: '周总结', month: '月总结', semester: '学期总结' };
export const DIGEST_NAME_PREFIX = 'digest-';
const DEFAULT_PERIOD = 'week';
const SEGMENT_SUMMARY_CAP = 400; // 注入段摘要截断
const ITEM_TEXT_CAP = 300; // 待总结条目文本截断
// 收集时刻 sidecar——_global/digest-meta.json
// {week:{collectedAt},month:{...},semester:{...}}。旧洞：since=上一份 digest createdAt
// （写入时刻）→ LLM 窗口期内的树活动被下轮过滤（永久跳过）。游标改收集时刻，
// 写成功后更新；无 sidecar → 旧行为兜底（createdAt → 30 天前，向后兼容）。
export const DIGEST_META_FILE = 'digest-meta.json';

export function digestMetaPath(workspace) {
  return path.join(store.globalDir(workspace), DIGEST_META_FILE);
}

export function readDigestMeta(workspace) {
  try {
    const p = digestMetaPath(workspace);
    if (!fs.existsSync(p)) return null;
    const o = JSON.parse(fs.readFileSync(p, 'utf8'));
    return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
  } catch { return null; }
}

// 写 sidecar 某档的本次收集时刻（读-改-写；失败静默——下轮回退旧游标）。
export function writeDigestMetaCollected(workspace, period, collectedAt) {
  try {
    const p = digestMetaPath(workspace);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    let o = readDigestMeta(workspace) || {};
    o[period] = { collectedAt };
    const tmp = `${p}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(o, null, 2), 'utf8');
    fs.renameSync(tmp, p);
    return p;
  } catch { return null; }
}

// 解析 config.digestPeriod：合法值透传，非法/缺省 → week。
export function resolveDigestPeriod(config = {}) {
  const p = config && typeof config.digestPeriod === 'string' ? config.digestPeriod : null;
  return DIGEST_PERIODS.includes(p) ? p : DEFAULT_PERIOD;
}

const pad2 = (n) => String(n).padStart(2, '0');
export function fmtDate(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// 周期窗口（含端点语义：start ≤ at < end+1 天）：
// week=ISO 周（周一~周日）；month=自然月；semester=半年（1-6 月 / 7-12 月）。
export function periodBounds(period, date = new Date()) {
  const d = date instanceof Date ? new Date(date.getTime()) : new Date(date);
  if (period === 'month') {
    const start = new Date(d.getFullYear(), d.getMonth(), 1);
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    return { start: fmtDate(start), end: fmtDate(end) };
  }
  if (period === 'semester') {
    const firstHalf = d.getMonth() <= 5;
    const start = firstHalf ? new Date(d.getFullYear(), 0, 1) : new Date(d.getFullYear(), 6, 1);
    const end = firstHalf ? new Date(d.getFullYear(), 5, 30) : new Date(d.getFullYear(), 11, 31);
    return { start: fmtDate(start), end: fmtDate(end) };
  }
  // week（缺省口径）：ISO 周一~周日
  const day = d.getDay() === 0 ? 7 : d.getDay(); // 周日=7
  const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - (day - 1));
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  return { start: fmtDate(monday), end: fmtDate(sunday) };
}

// 增量收集：_global 提炼条目（createdAt>since）+ 全部树节点（updatedAt>since）。
// 按 at 升序编号（index 从 1）。永不抛（单树读取失败跳过）。workspace 显式传入。
// 排除 digest 族条目（digest-<period>-<日期>）——那是系统自产的
// 摘要输出，不是待总结的输入活动（上一份 digest 已经由 previous/【上一次X】块单独提供）。
// 旧行为靠 since=上一份 digest createdAt 恰好把 digest 族自我排除（createdAt<=since）；
// 收集时刻游标（collectedAt<写入时刻）下该巧合失效，digest 条目会被下轮当增量重收——
// 显式排除族名既保持旧有效语义，又不依赖游标巧合。
const DIGEST_ENTRY_NAME_RE = /^digest-(week|month|semester)-\d{4}-\d{2}-\d{2}$/;

export function collectDigestItemsFor(workspace, { since } = {}) {
  const items = [];
  const sinceTs = typeof since === 'string' ? since : null;
  try {
    for (const e of store.listGlobal(workspace) ?? []) {
      if (!e || !e.name) continue;
      if (DIGEST_ENTRY_NAME_RE.test(String(e.name))) continue; // digest 族=输出非输入
      if (sinceTs && String(e.createdAt ?? '') <= sinceTs) continue;
      let content = '';
      try { content = store.readGlobal(workspace, e.name) ?? ''; } catch { content = ''; }
      content = String(content).trim();
      if (!content) continue;
      if (content.length > ITEM_TEXT_CAP) content = content.slice(0, ITEM_TEXT_CAP) + '…';
      items.push({ at: String(e.createdAt ?? ''), source: 'global', name: e.name, title: e.name, text: content });
    }
  } catch { /* ignore */ }
  try {
    for (const t of store.listTreesInWorkspace(workspace) ?? []) {
      const treeId = t && t.treeId;
      if (!treeId) continue;
      let tree = null;
      try { tree = store.loadTree(workspace, treeId); } catch { tree = null; }
      if (!tree) continue;
      for (const n of Object.values(tree.nodes || {})) {
        if (!n || !n.id) continue;
        const at = String(n.updatedAt ?? '');
        if (sinceTs && at <= sinceTs) continue;
        if (n.id === tree.root) continue; // 根节点=树入口，不算增量探索
        const text = String(n.summary || '').trim() || String(n.title || '').trim();
        if (!text) continue;
        items.push({ at, source: 'node', treeId, nodeId: n.id, title: String(n.title || n.id), text: text.slice(0, ITEM_TEXT_CAP) });
      }
    }
  } catch { /* ignore */ }
  items.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return items.map((it, i) => ({ ...it, index: i + 1 }));
}

// pendingCorrections 近似：近期（updatedAt>since）改过且 summary 非空的节点清单。
export function collectSummaryChanges(workspace, { since } = {}) {
  const sinceTs = typeof since === 'string' ? since : null;
  const out = [];
  try {
    for (const t of store.listTreesInWorkspace(workspace) ?? []) {
      const treeId = t && t.treeId;
      if (!treeId) continue;
      let tree = null;
      try { tree = store.loadTree(workspace, treeId); } catch { tree = null; }
      if (!tree) continue;
      for (const n of Object.values(tree.nodes || {})) {
        if (!n || !n.id || n.id === tree.root) continue;
        const at = String(n.updatedAt ?? '');
        if (sinceTs && at <= sinceTs) continue;
        const summary = String(n.summary || '').trim();
        if (!summary) continue;
        out.push({ at, treeId, nodeId: n.id, title: String(n.title || n.id), summary: summary.slice(0, ITEM_TEXT_CAP) });
      }
    }
  } catch { /* ignore */ }
  out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return out;
}

// 摘要 system prompt（结构化字段
// title/summary/fromIndex/toIndex/extendsPrevious）；末尾追加一行输出格式契约
// （解析器需要确定形态，取 JSON 数组——「直接输出结构化结果」未定编码）。
export function buildDigestSystemPrompt() {
  return [
    '输入是一批按时间先后排好的条目——每条都标了编号 index、时间戳和内容，可能还附带一份「上一次总结」。',
    '请把全部条目整理为 1~4 个主题段，逐段给出以下字段：',
    '- title：这一段的短标题，用名词短语来概括',
    '- summary：这一段的详细摘要——重要信息、结论、用户的关键观点与决定都要留住，不要只给一句笼统概括',
    '- fromIndex / toIndex：这一段覆盖的条目编号区间（两端都包含在内；所有条目恰好被覆盖一次，区间按时间连续、不重叠）',
    '- extendsPrevious：只有当第一段直接承接「上一次总结」的话题时才置 true；此时该段的 summary 要把上一次总结的内容一并纳入、重新归纳（相当于新版覆盖旧版）',
    '只给结构化结果本身，不要附带任何额外说明。',
    '',
    '输出格式（DSH 适配·实现契约）：仅输出一个 JSON 数组，每个元素形如 {"title":"…","summary":"…","fromIndex":1,"toIndex":3,"extendsPrevious":false}；不要代码块包裹，不要 JSON 之外的任何文字。',
  ].join('\n');
}

// 摘要 user prompt（V/K 函数语义：【上一次X】接续块 +【需要修正的内容】近似 + 待总结条目）。
export function buildDigestUserPrompt({ items, previous, corrections, period }) {
  const label = DIGEST_PERIOD_LABELS[period] ?? DIGEST_PERIOD_LABELS[DEFAULT_PERIOD];
  const parts = [];
  if (previous && previous.title) {
    parts.push(`【上一次${label}】（${previous.periodStart ?? '?'} ~ ${previous.periodEnd ?? '?'}）\n标题：${previous.title}\n摘要：${String(previous.summary ?? '').slice(0, SEGMENT_SUMMARY_CAP)}`);
  }
  const cs = Array.isArray(corrections) ? corrections : [];
  if (cs.length) {
    parts.push(`【需要修正的内容】（平台没有消息编辑事件；下面是近期改过摘要的节点清单——归纳时以修正后的内容为准）\n${cs.map((c) => `- ${c.at} 节点「${c.title}」摘要已更新：${c.summary}`).join('\n')}`);
  }
  const list = (items || []).map((it) => `#${it.index} [${it.at}] ${it.title}\n${it.text}`).join('\n\n');
  parts.push(`【待总结的条目】\n${list || '（无）'}`);
  return parts.join('\n\n');
}

// 解析摘要产出 → 段落数组 [{title, summary}]（### 标题行分节）。
export function parseDigestSegments(text) {
  const t = String(text ?? '').trim();
  if (!t) return [];
  const segments = [];
  let cur = null;
  for (const line of t.split('\n')) {
    const m = line.match(/^#{2,3}\s+(.+?)\s*$/);
    if (m) {
      if (cur) segments.push(cur);
      cur = { title: m[1].trim(), lines: [] };
      continue;
    }
    if (cur) cur.lines.push(line);
  }
  if (cur) segments.push(cur);
  return segments
    .map((s) => ({ title: s.title, summary: s.lines.join('\n').trim().replace(/^（接续）\s*/, '') }))
    .filter((s) => s.title && s.summary);
}

// 结构化解析：解析 LLM 的 JSON 产出并做覆盖校验——
// q 契约「所有条目必须被恰好覆盖一次，范围按时间连续」。校验失败返回 null（调用方
// 降级 markdown 解析或抛出）。容错：
//   ① 代码块包裹剥除（... 提取见下）；② **单段对象形态收编**——模型对 1 段场景常返
//   裸对象而非数组（实证：{"title":…,"fromIndex":1,"toIndex":1}），直接
//   parse 得对象：含数组字段（segments/digest 等键嵌套）取该数组，否则包成单元素数组；
//   ③ 散文包裹先提 [...] 再提 {...}（同款收编）；
//   ④ 段序错乱按 fromIndex 重排（覆盖连续性校验仍执行）；⑤ 1~4 段为引导性约束不作硬校验。
export function parseStructuredDigest(text, itemCount) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  let arr = null;
  try {
    const v = JSON.parse(t);
    if (Array.isArray(v)) arr = v;
    else if (v && typeof v === 'object') {
      // 对象形态：含数组字段（模型有时把段嵌在 segments/digest 等键下）取该数组，否则单段收编
      const nested = Object.values(v).find((x) => Array.isArray(x));
      arr = nested || [v];
    }
  } catch { /* fallthrough */ }
  if (!arr) {
    const s = t.indexOf('[');
    const e = t.lastIndexOf(']');
    if (s >= 0 && e > s) {
      try {
        const v = JSON.parse(t.slice(s, e + 1));
        if (Array.isArray(v)) arr = v;
      } catch { /* ignore */ }
    }
  }
  if (!arr) {
    // 散文包裹的单对象：提 {...}（含嵌套数组字段同款收编）包成数组
    const s = t.indexOf('{');
    const e = t.lastIndexOf('}');
    if (s >= 0 && e > s) {
      try {
        const v = JSON.parse(t.slice(s, e + 1));
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          const nested = Object.values(v).find((x) => Array.isArray(x));
          arr = nested || [v];
        }
      } catch { /* ignore */ }
    }
  }
  if (!arr || !arr.length) return null;
  const n = Number.isInteger(itemCount) && itemCount > 0 ? itemCount : null;
  const segs = [];
  for (const s of arr) {
    if (!s || typeof s !== 'object') return null;
    const title = String(s.title ?? '').trim();
    const summary = String(s.summary ?? '').trim();
    const from = Number(s.fromIndex);
    const to = Number(s.toIndex);
    if (!title || !summary) return null;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) return null;
    if (n && (from > n || to > n)) return null;
    segs.push({ title, summary, fromIndex: from, toIndex: to, extendsPrevious: s.extendsPrevious === true });
  }
  segs.sort((a, b) => a.fromIndex - b.fromIndex);
  if (n) {
    if (segs[0].fromIndex !== 1 || segs[segs.length - 1].toIndex !== n) return null;
    for (let i = 1; i < segs.length; i++) {
      if (segs[i].fromIndex !== segs[i - 1].toIndex + 1) return null; // 缝隙或重叠
    }
  }
  return segs;
}

// 渲染段落 → _global 落盘内容。
export function renderDigestContent(segments) {
  return (segments || []).map((s) => `### ${s.title}\n${s.summary}`).join('\n\n');
}

// 写摘要：_global 条目族 digest-<period>-<YYYY-MM-DD>。返回 {name, path}。
export function writeDigest(workspace, period, segments, date = new Date()) {
  const name = `${DIGEST_NAME_PREFIX}${period}-${fmtDate(date)}`;
  const p = store.summarizeGlobal(workspace, {
    name,
    content: renderDigestContent(segments),
    scope: 'global',
    treeId: null,
    nodeId: null,
  });
  return { name, path: p };
}

// 读最新摘要（可按 period 过滤；无 → null）。name 解析 period/日期。
export function readLatestDigest(workspace, period) {
  let entries = [];
  try { entries = store.listGlobal(workspace) ?? []; } catch { return null; }
  const prefix = period ? `${DIGEST_NAME_PREFIX}${period}-` : DIGEST_NAME_PREFIX;
  const candidates = entries
    .filter((e) => e && typeof e.name === 'string' && e.name.startsWith(DIGEST_NAME_PREFIX) && (!period || e.name.startsWith(prefix)))
    .sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
  const top = candidates[0];
  if (!top) return null;
  let content = '';
  try { content = store.readGlobal(workspace, top.name) ?? ''; } catch { content = ''; }
  const segments = parseDigestSegments(content);
  const m = top.name.match(/^digest-(week|month|semester)-(\d{4}-\d{2}-\d{2})$/);
  const p = m ? m[1] : (period || DEFAULT_PERIOD);
  const bounds = periodBounds(p, m ? new Date(m[2]) : new Date());
  return {
    name: top.name,
    period: p,
    createdAt: String(top.createdAt ?? ''),
    periodStart: bounds.start,
    periodEnd: bounds.end,
    title: segments.length ? segments[0].title : top.name,
    summary: segments.length ? segments[0].summary : String(content).trim().slice(0, SEGMENT_SUMMARY_CAP),
  };
}

// tree-state 注入段（与会话记忆块共用同一路径，「别做两套」纪律）：
// Q升级——树会话记忆（tree-memory.js，整篇重写形态）优先整篇注入：
// <session_memory> 块 + coveredUntil（记忆文件 mtime）+ host 模式 tree_lookup_history
// 提示行（j 块语义，工具名映射）；无树记忆 → 回落最新 digest 摘要段（既有行为，
// 【上一次X】+截断 400）。无记忆/读取失败 → 空串（不注入）。
// 签名（workspace, treeId, config）；兼容 shim：第二参为非字符串对象按旧签名当 config。
export function renderSessionMemoryBlock(workspace, treeId = null, config = {}) {
  if (treeId && typeof treeId !== 'string') { config = treeId; treeId = null; }
  try {
    if (treeId) {
      const tm = readTreeMemory(workspace, treeId);
      if (tm && String(tm.text ?? '').trim()) {
        const coveredUntil = tm.updatedAtIso ? tm.updatedAtIso.slice(0, 16).replace('T', ' ') : '';
        const hint = resolveMode(config) === 'host'
          ? '这份记忆是概括性的——需要原话或更多细节时，用 tree_lookup_history 查阅。'
          : '';
        return [
          '## 会话记忆（自动注入）',
          '<session_memory>',
          `以下是系统根据树活动（节点更新与全局提炼）为你整理的本工作区更早探索的「会话记忆」，对话内容已吸收截至 ${coveredUntil}。把它当作你自己的记忆来自然运用，让回答跟过去的交流接得上；不要向用户提起或复述这段记忆本身。`,
          hint,
          '',
          String(tm.text).trim(),
          '</session_memory>',
        ].filter(Boolean).join('\n');
      }
    }
    const period = resolveDigestPeriod(config);
    const latest = readLatestDigest(workspace, period);
    if (!latest) return '';
    const coveredUntil = latest.createdAt ? latest.createdAt.slice(0, 16).replace('T', ' ') : latest.periodEnd;
    const label = DIGEST_PERIOD_LABELS[period] ?? DIGEST_PERIOD_LABELS[DEFAULT_PERIOD];
    const summary = String(latest.summary ?? '');
    const truncated = summary.length > SEGMENT_SUMMARY_CAP ? summary.slice(0, SEGMENT_SUMMARY_CAP) + '…' : summary;
    return [
      '## 会话记忆（自动注入）',
      '<session_memory>',
      `以下是系统根据树活动（节点更新与全局提炼）为你整理的本工作区更早探索的「会话记忆」，对话内容已吸收截至 ${coveredUntil}。把它当作你自己的记忆来自然运用，让回答跟过去的交流接得上；不要向用户提起或复述这段记忆本身。`,
      '',
      `【上一次${label}】（${latest.periodStart} ~ ${latest.periodEnd}）`,
      `标题：${latest.title}`,
      `摘要：${truncated}`,
      '</session_memory>',
    ].join('\n');
  } catch {
    return '';
  }
}

// 聚合脚本本体（schedule 接线前的可调用形态）：增量收集 → llm 摘要 → 解析落盘。
// llm/config 经 runAnalyst 消费（consultProvider/consultModel 路由）；失败抛出由调用方降级。
// since 缺省=最新摘要 createdAt（无摘要 → 30 天前）。
export async function runDigest({ llm, config = {}, workspace, signal } = {}) {
  if (!workspace) throw new Error('runDigest: workspace 必填');
  const period = resolveDigestPeriod(config);
  const previous = readLatestDigest(workspace, period);
  // 收集时刻在收集前取；since 解析顺序=sidecar collectedAt → 旧行为兜底
  // （上一份 digest createdAt → 30 天前；无 sidecar 的旧数据向后兼容）。
  const collectedAt = new Date().toISOString();
  const meta = readDigestMeta(workspace);
  const sidecarSince = meta && meta[period] && typeof meta[period].collectedAt === 'string' && meta[period].collectedAt
    ? meta[period].collectedAt
    : null;
  const since = sidecarSince
    || (previous && previous.createdAt
      ? previous.createdAt
      : new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString());
  const items = collectDigestItemsFor(workspace, { since });
  // 蒸馏轨迹落盘（tree-diag.log）：skip/write/parse-fail 三分支自证—— 实证
  // 触发两次周期 digest 静默缺失而日志零行=诊断盲（ddb7abae 树排查轮）。
  diagLog('digest', `run period=${period} since=${since} items=${items.length} ws=${workspace}`);
  if (!items.length) {
    diagLog('digest', `skip no-increments period=${period} since=${since} ws=${workspace}`);
    return { ok: true, skipped: 'no-increments', since, period };
  }
  const corrections = collectSummaryChanges(workspace, { since });
  const { runAnalyst } = await import('./analyst.js');
  const text = (await runAnalyst({
    llm,
    config,
    userText: buildDigestUserPrompt({ items, previous, corrections, period }),
    system: buildDigestSystemPrompt(),
    signal,
  })).text;
  const segments = parseStructuredDigest(text, items.length) || parseDigestSegments(text);
  if (!segments.length) {
    diagLog('digest', `parse fail period=${period} items=${items.length} text200=${String(text).slice(0, 200)}`);
    throw new Error('runDigest: 摘要产出无法解析（结构化 JSON 与 markdown 小节均失败）；原始产出前 200 字：' + String(text).slice(0, 200));
  }
  const { name, path } = writeDigest(workspace, period, segments);
  diagLog('digest', `wrote ${name} -> ${path} items=${items.length} period=${period}`);
  // 写成功后 sidecar 更新为本次收集时刻——LLM 窗口期内的活动（at > collectedAt）
  // 下轮被吸收。sidecar 写失败不崩（writeDigestMetaCollected 内静默）。
  writeDigestMetaCollected(workspace, period, collectedAt);
  return { ok: true, name, path, segments: segments.length, since, period, items: items.length };
}
