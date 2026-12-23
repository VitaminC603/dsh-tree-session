// dsh-tree-session · 卡片标题 AI 生成

// 卡片标题：卡片标题=各回合 turnTitle 拼接→AI 总结；
// 无 turnTitle 且 title 仍 "New Card"→末消息首 15 字兜底；titleManual 门 + _titleGenCount 节流。
// DSH 适配：
//   - 标题主体=树节点标题（tree.json node.title），替代「分支 N」默认命名；
//     （回合标题语义层=turn-titles.js sidecar + turn-model.js 回合边界补齐；
//     本模块标题素材=回合标题拼接，见 buildTitleMaterialFromTurns/readTurnTitles）；
//   - manual 门=titleManual（调用方显式传 manual:true 置位——统一语义）→ 自动路径不再覆盖；
//   - 节流/一次性=titleAutoAt 记录（自动每节点只试一次；手动按钮 force:true 可重生成）；
//   - 触发：手动=client 行动作「AI标题」按钮 → gen-card-title 端点（force:true）；
//     自动=config.cardTitleAuto:true 且 open-node 命中（shouldAutoTitle 判据）；
//   - 兜底=同纪律：LLM 不可用/无产出 → 末条消息首 15 字。

// 纯函数 + 编排（store/llm 注入，mock 可测）；编排永不抛（返回 {ok:false, reason}）。

// stripMemoryInjection 唯一实现收口 message-io 共享（独立副本会让注入标记格式变化只坏部分提炼路径）。
// 差异注记：共享实现不压缩 whitespace；需要压缩的素材路径自行压缩
//（buildTitleMaterialFromTurns/snippetText 已各自处理）。
import { readSessionMessages, stripMemoryInjection } from './message-io.js';
import { collectRealTurns } from './turn-model.js';
import { readTurnTitles } from './turn-titles.js';
import { diagLog } from './diag.js';

export const TITLE_MAX = 20;      // AI 标题长度上限
export const FALLBACK_LEN = 15;   // 兜底「首 15 字」纪律（末消息兜底）
const DEFAULT_TITLE_RE = /^(分支 \d+|新节点|未命名卡片?)$/;

export const CARD_TITLE_SYSTEM = '你是卡片标题生成器。根据用户提供的卡片对话内容，生成一个简洁的卡片标题：不超过20字的名词短语，概括这段探索的主题（反映用户在探索什么，而不是提问的句式）。直接输出标题本身，不要引号、不要解释、不要「标题：」前缀。';

const TURN_MATERIAL_CAP = 2400;
const TURN_PART_CAP = 300;
const TITLE_TURNS_CAP = 6;

// 真实回合素材（替代旧「首条 user + 最后一条 assistant」）。每回合 = 真实用户消息
// + 该回合最终 AI 回答；只用真实回合（其它插件注入的合成 user 消息 / 自动记忆轮已被
// turn-model 过滤——meow-memory 建库通知不挤占标题素材）。
export function buildTitleMaterialFromTurns(turns) {
  const ts = (Array.isArray(turns) ? turns : []).filter((t) => t && (t.userText || t.aiText)).slice(-TITLE_TURNS_CAP);
  const parts = [];
  let chars = 0;
  for (const t of ts) {
    const u = String(t.userText || '').replace(/\s+/g, ' ').trim();
    const a = String(t.aiText || '').replace(/\s+/g, ' ').trim();
    const block = [`【用户】\n${u.slice(0, TURN_PART_CAP)}${u.length > TURN_PART_CAP ? '…' : ''}`, a ? `【AI】\n${a.slice(0, TURN_PART_CAP)}${a.length > TURN_PART_CAP ? '…' : ''}` : ''].filter(Boolean).join('\n\n');
    if (!block) continue;
    if (chars + block.length > TURN_MATERIAL_CAP && parts.length > 0) break;
    parts.push(block);
    chars += block.length + 1;
  }
  return parts.join('\n\n');
}

function snippetText(t, n) {
  return String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
}

// 兼容接口：messages 数组 → 素材（剥长期记忆注入块）。
// 真实路径用 buildTitleMaterialFromTurns（turn-model 已过滤合成消息）。
function messagesToTurns(messages) {
  const turns = [];
  let cur = null;
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const text = stripMemoryInjection(m.text);
    if (!text) continue;
    if (m.role === 'user') {
      cur = { n: turns.length + 1, userText: text, aiText: '' };
      turns.push(cur);
    } else if (cur) {
      cur.aiText = text; // 本回合最后一条 AI 正文（旧测试夹具一条）
    }
  }
  return turns;
}

// 默认标题判定：「分支 N」系默认命名或空 → 可被 AI 标题替换。
export function isDefaultTitle(title) {
  const t = String(title ?? '').trim();
  return !t || DEFAULT_TITLE_RE.test(t);
}

// 自动路径判据：非手动命名 + 未自动生成过 + 已绑定会话 + 默认标题。
// fallback 标题（titleVia='fallback'）视为可升级——兜底是 LLM
// 失败的临时标题（首 15 字），不写节流戳；LLM 恢复后下次自动路径可升级为正式 AI 标题
//（否则一次 LLM 失败致兜底标题写 titleAutoAt → 自动路径永远跳过 → 永久质量损失）。
export function shouldAutoTitle(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.titleManual) return false;
  if (node.titleAutoAt) return false;
  if (typeof node.sessionId !== 'string' || !node.sessionId) return false; // 未物化无内容可读
  if (node.titleVia === 'fallback') return true; // 兜底标题可升级
  return isDefaultTitle(node.title);
}

// 标题素材文本：用户首条消息 + AI 最近回答（卡片对话主题提取），各自截断。
// 注入块剥离后取真实用户文本（纯注入消息跳过）。
export function buildTitleUserText(messages) {
  const msgs = (messages || [])
    .map((m) => (m && (m.role === 'user' || m.role === 'assistant') ? { ...m, text: stripMemoryInjection(m.text) } : null))
    .filter((m) => m && m.text);
  const firstUser = msgs.find((m) => m.role === 'user');
  let lastAssistant = null;
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    if (msgs[i].role === 'assistant') { lastAssistant = msgs[i]; break; }
  }
  const parts = [];
  if (firstUser) parts.push(`【用户首条消息】\n${String(firstUser.text).slice(0, 800)}`);
  if (lastAssistant && lastAssistant !== firstUser) parts.push(`【AI 最近回答】\n${String(lastAssistant.text ?? '').slice(0, 800)}`);
  return parts.join('\n\n');
}

// 解析 LLM 产出 → 标题（去「标题：」前缀/引号包裹/多行；截断 TITLE_MAX）。
export function parseTitleText(text) {
  let t = String(text ?? '').trim();
  t = t.replace(/^标题[:：]\s*/, '');
  t = t.replace(/^["'「『]+/, '').replace(/["'」』]+$/, '').trim();
  const firstLine = t.split('\n')[0].trim();
  if (!firstLine) return '';
  return firstLine.length > TITLE_MAX ? firstLine.slice(0, TITLE_MAX) : firstLine;
}

// 兜底标题（末消息首 15 字纪律）：末条 user/assistant 消息首 FALLBACK_LEN 字（剥注入块后）。
export function fallbackTitle(messages) {
  const msgs = (messages || [])
    .map((m) => (m && (m.role === 'user' || m.role === 'assistant') ? { ...m, text: stripMemoryInjection(m.text) } : null))
    .filter((m) => m && m.text);
  const last = msgs.length ? msgs[msgs.length - 1] : null;
  const t = String((last && last.text) || '').trim();
  if (!t) return '';
  return t.length > FALLBACK_LEN ? t.slice(0, FALLBACK_LEN) : t;
}

// 回合版兜底：最后一个真实回合的 AI 最终回答（无回答则用户消息）首 15 字。
export function fallbackTitleFromTurns(turns) {
  const ts = Array.isArray(turns) ? turns.filter((t) => t && (t.userText || t.aiText)) : [];
  if (!ts.length) return '';
  const last = ts[ts.length - 1];
  const t = snippetText(last.aiText || last.userText, 400);
  if (!t) return '';
  return t.length > FALLBACK_LEN ? t.slice(0, FALLBACK_LEN) : t;
}

// 编排：读消息 → LLM 标题（失败/无产出 → 兜底）→ 写标题 + titleAutoAt。
// force=false 时 titleManual 门生效（手动命名不覆盖）；root 节点不走 AI 标题。
// 永不抛：失败返回 {ok:false, reason}。readMsgs 注入（测试 mock）。
export async function generateCardTitle({
  store, llm, config = {}, workspace, treeId, nodeId, force = false, readMsgs = null, readTurns = null, readEvents = null, signal = null,
} = {}) {
  try {
    const tree = store.loadTree(workspace, treeId);
    if (!tree) return { ok: false, reason: 'tree_not_found' };
    const node = tree.nodes[nodeId];
    if (!node) return { ok: false, reason: 'node_not_found' };
    if (node.id === tree.root) return { ok: false, reason: 'root_not_allowed', title: node.title };
    if (node.titleManual && !force) return { ok: false, reason: 'title_manual', title: node.title };
    const sessionId = typeof node.sessionId === 'string' ? node.sessionId : null;
    if (!sessionId) return { ok: false, reason: 'no_content', title: node.title };
    // 真实回合（唯一素材源）。注入优先 readTurns（单测）；旧 readMsgs 注入走兼容转换。
    let turns = [];
    try {
      if (typeof readTurns === 'function') turns = readTurns(sessionId) || [];
      else if (typeof readMsgs === 'function') turns = messagesToTurns(readMsgs(sessionId) || []);
      else turns = collectRealTurns(sessionId, { readEvents: readEvents || undefined, inheritSeed: !!node.inheritSeed, createdAt: node.createdAt });
    } catch { turns = []; }
    turns = (Array.isArray(turns) ? turns : []).filter((t) => t && (t.userText || t.aiText));
    if (!turns.length) return { ok: false, reason: 'no_content', title: node.title };
    // 素材：已有回合标题（turnTitle 拼接→总结）优先；没有标题时回落真实回合文本摘录。
    let titles = { nodes: {} };
    try { titles = readTurnTitles(workspace, treeId); } catch { /* ignore */ }
    const titleOfTurn = (n) => {
      const e = titles.nodes[nodeId] && titles.nodes[nodeId][String(n)];
      return e && typeof e.title === 'string' ? e.title : '';
    };
    const anyTitle = turns.some((t) => titleOfTurn(t.n));
    const material = anyTitle
      ? turns.map((t) => `${t.n}. ${titleOfTurn(t.n) || snippetText(t.userText, 80)}`).filter((l) => l.trim()).join('\n')
      : buildTitleMaterialFromTurns(turns);
    if (!material) return { ok: false, reason: 'no_content', title: node.title };
    let title = '';
    let via = 'llm';
    let llmText = '';
    // 瞬时 llm stream 失败重试：finish=error/transport 层瞬态错
    // （多发生在主窗/子会话 agent stream 在途或刚收尾的并发撞车窗口；agent 空闲时同
    // 调用即成功）——否则一次瞬态失败即写兜底标题。
    // 有界重试 2 次（800/1600ms backoff，大概率落进空闲窗口）；abort 语义保留（tree-jobs signal）。
    // 解析空标题不重试（失败类不同，维持兜底纪律）。
    let llmErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt > 0) {
        if (signal && signal.aborted) break;
        diagLog('card-title', 'llm retry#' + attempt + ' in ' + (800 * attempt) + 'ms (last err: ' + String((llmErr && llmErr.message) || llmErr) + ')');
        await new Promise((r) => setTimeout(r, 800 * attempt));
      }
      llmErr = null;
      try {
        const { runAnalyst } = await import('./analyst.js');
        const r = await runAnalyst({
          llm, config,
          system: CARD_TITLE_SYSTEM,
          userText: material,
          signal,
        });
        llmText = r.text;
        title = parseTitleText(r.text);
        break;
      } catch (e) {
        llmErr = e;
      }
    }
    if (!title) {
      via = 'fallback'; // LLM 不可用/路由失败/无产出 → 兜底
      if (llmErr) {
        // 诊断补丁：吞异常无日志会致真因不可查。
        diagLog('card-title', 'llm throw (retries exhausted): ' + String((llmErr && llmErr.message) || llmErr)
          + ' | route=' + String(config.consultProvider || '-') + '/' + String(config.consultModel || '-'));
      } else {
        // llm 有产出但解析不出标题（引号/前缀剥尽等）——与 throw 路径区分记录。
        diagLog('card-title', 'llm text unparseable: ' + JSON.stringify(llmText).slice(0, 120));
      }
      title = fallbackTitleFromTurns(turns);
      if (!title) return { ok: false, reason: 'llm_unavailable_and_no_fallback', title: node.title };
    }
    // 写回前重新 loadTree 复核 titleManual 与 root——LLM 在途窗口内用户手动改名/
    // 节点被删/变根时，自动标题不覆盖（await 后直接写回会竞态覆盖手动命名）。
    const fresh = store.loadTree(workspace, treeId);
    const freshNode = fresh && fresh.nodes ? fresh.nodes[nodeId] : null;
    if (!freshNode) return { ok: false, reason: 'node_not_found', title };
    if (freshNode.id === fresh.root) return { ok: false, reason: 'root_not_allowed', title: freshNode.title };
    if (freshNode.titleManual && !force) return { ok: false, reason: 'title_manual', title: freshNode.title };
    store.renameNode(workspace, treeId, nodeId, title);
    if (via === 'llm') {
      // titleAutoAt（节流戳）仅 LLM 成功时写——兜底标题只改名不写戳，下次自动路径可升级。
      try { store.setNodeTitleAuto(workspace, treeId, nodeId); } catch { /* 节流记录失败不影响标题 */ }
    } else {
      // 兜底来源记 node.titleVia='fallback'（shouldAutoTitle 据此放行升级重试）。
      try { store.updateNode(workspace, treeId, nodeId, { titleVia: 'fallback' }); } catch { /* ignore */ }
    }
    return { ok: true, title, via };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) };
  }
}
