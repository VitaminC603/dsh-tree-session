// test/sideask-process.test.mjs — 旁问过程行纯函数组单测（直接导入 client/src/sideask-process.js + sideask-live.js 源码模块）。
// 单行轮换（思考聚合行/工具组行）+ 自言自语不渲染 + 只渲染最终回复 + 主窗 processTitle 组合规则。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as PROCESS from '../client/src/sideask-process.js';
import { sideAskMergeView } from '../client/src/sideask-live.js';

const P = { ...PROCESS, sideAskMergeView };

test('activityKind 映射同主窗 process-activity.ts', () => {
  assert.equal(P.sideAskActivityKind('read'), 'read');
  assert.equal(P.sideAskActivityKind('read_image'), 'readImage');
  assert.equal(P.sideAskActivityKind('grep'), 'search');
  assert.equal(P.sideAskActivityKind('glob'), 'search');
  assert.equal(P.sideAskActivityKind('cordis_inspect'), 'search');
  assert.equal(P.sideAskActivityKind('write'), 'write');
  assert.equal(P.sideAskActivityKind('edit'), 'edit');
  assert.equal(P.sideAskActivityKind('apply_patch'), 'edit');
  assert.equal(P.sideAskActivityKind('pwsh'), 'commands');
  assert.equal(P.sideAskActivityKind('terminal_foo'), 'commands');
  assert.equal(P.sideAskActivityKind('run_code'), 'code');
  assert.equal(P.sideAskActivityKind('web_search'), 'webSearch');
  assert.equal(P.sideAskActivityKind('web_fetch'), 'webFetch');
  assert.equal(P.sideAskActivityKind('subagent_x'), 'subagents');
  assert.equal(P.sideAskActivityKind('todo_write'), 'plan');
  assert.equal(P.sideAskActivityKind('ask_user_question'), 'questions');
  assert.equal(P.sideAskActivityKind('plugin_manager'), 'tools');
});

test('group title 同主窗 processTitle 规则（用户截图实证样本）', () => {
  assert.equal(P.sideAskGroupTitle(['grep', 'read']), '已搜索代码并读取文件');
  assert.equal(P.sideAskGroupTitle(['plugin_manager', 'grep']), '已调用工具并搜索代码');
  assert.equal(P.sideAskGroupTitle(['read']), '已读取文件');
  assert.equal(P.sideAskGroupTitle(['edit', 'read', 'grep']), '修改了文件，已读取文件，已搜索代码');
  assert.equal(P.sideAskGroupTitle(['read', 'grep', 'write', 'todo_write']), '已读取文件，已搜索代码，已写入文件等');
  assert.equal(P.sideAskGroupTitle(['read', 'edit']), '已读取文件并修改了文件');
});

test('reasoning 摘要：首行 / 最近完成段落首行 / signature 剥离', () => {
  const t = '第一段首行。\n第一段第二行。\n\n第二段首行。\n第二段第二行。';
  assert.equal(P.sideAskFirstLine(t), '第一段首行。');
  assert.equal(P.sideAskLatestParagraphFirstLine(t), '第二段首行。');
  assert.equal(P.sideAskStripSignature('<signature>abc</signature>\n真思考'), '真思考');
  assert.equal(P.sideAskStripSignature('<signature>未闭合'), '');
  assert.equal(P.sideAskStripSignature('<x>'), '<x>');
  assert.equal(P.sideAskReasoningSummary('**粗体**首行\n第二行', false), '粗体首行');
  assert.equal(P.sideAskReasoningSummary(t, true), '第二段首行。');
});

test('toolName 提取（get-session-messages 的 🔧 前缀行）', () => {
  assert.equal(P.sideAskToolName({ text: '🔧 read' }), 'read');
  assert.equal(P.sideAskToolName({ text: '🔧 web_search' }), 'web_search');
});

test('processView：单行轮换 + 自言自语不渲染 + 只渲染最终回复', () => {
  const msgs = [
    { role: 'user', text: '惯性是什么？' },
    { role: 'assistant', reasoning: '先想定义。', text: '我先搜一下代码。' },
    { role: 'tool', text: '🔧 grep' },
    { role: 'tool', text: '🔧 read' },
    { role: 'assistant', reasoning: '接着说度量。', text: '惯性是物体保持原有运动状态的性质。' },
  ];
  // 回答中：stream 尾=think → 聚合思考行 streaming；摘要=最近完成段落首行。
  const answering = P.sideAskProcessView(msgs, true);
  assert.equal(answering.row.kind, 'think');
  assert.equal(answering.row.streaming, true);
  assert.equal(answering.row.reasoning, '先想定义。\n\n接着说度量。');
  // 流式摘要=最近**完成**段落首行（尾段未换行不计——主窗 latestCompletedParagraphFirstLine 语义）。
  assert.equal(P.sideAskReasoningSummary(answering.row.reasoning, true), '先想定义。');
  assert.equal(P.sideAskReasoningSummary('先想定义。\n\n接着说度量。\n还在想。', true), '接着说度量。');
  // 自言自语「我先搜一下代码。」不渲染；最终回复=最后 tool 后末段。
  assert.equal(answering.finalText, '惯性是物体保持原有运动状态的性质。');
  // 工具阶段（截到 tool 后）：stream 尾=工具组行 streaming。
  const mid = P.sideAskProcessView(msgs.slice(0, 4), true);
  assert.equal(mid.row.kind, 'tools');
  assert.equal(mid.row.title, '已搜索代码并读取文件');
  assert.equal(mid.row.streaming, true);
  assert.equal(mid.finalText, '');
  // 完成：聚合思考行静态；折叠摘要=首行。
  const done = P.sideAskProcessView(msgs, false);
  assert.equal(done.row.kind, 'think');
  assert.equal(done.row.streaming, false);
  assert.equal(P.sideAskReasoningSummary(done.row.reasoning, false), '先想定义。');
  // 无 reasoning：完成回落末工具组行。
  const noReason = P.sideAskProcessView(msgs.slice(0, 4).map((x) => ({ ...x, reasoning: undefined })), false);
  assert.equal(noReason.row.kind, 'tools');
  assert.equal(noReason.row.title, '已搜索代码并读取文件');
  // 皆无：null 行（head 状态文字兜底）。
  const empty = P.sideAskProcessView([{ role: 'user', text: 'hi' }], false);
  assert.equal(empty.row, null);
  assert.equal(empty.finalText, '');
});

test('topKind 取出现次数最多类别', () => {
  assert.equal(P.sideAskTopKind(['read', 'read', 'grep']), 'read');
  assert.equal(P.sideAskTopKind(['grep']), 'search');
  assert.equal(P.sideAskTopKind([]), 'tools');
});

test('mergeView：live 缓冲合并（P1 token 级流式预览）', () => {
  const msgs = [
    { role: 'user', text: 'q' },
    { role: 'assistant', reasoning: '日志推理段。', text: '自言自语段' },
  ];
  const log = P.sideAskProcessView(msgs, true);
  assert.equal(log.aggregated, '日志推理段。');
  // live 空：日志视图接管。
  const m0 = P.sideAskMergeView(log, { reasoning: '', text: '', rev: 0 }, true);
  assert.equal(m0.liveActive, false);
  assert.equal(m0.finalText, '自言自语段');
  // live reasoning：在飞段拼进聚合 think 行（streaming）。
  const m1 = P.sideAskMergeView(log, { reasoning: '在飞思考。', text: '', rev: 1 }, true);
  assert.equal(m1.row.kind, 'think');
  assert.equal(m1.row.streaming, true);
  assert.equal(m1.row.reasoning, '日志推理段。\n\n在飞思考。');
  // live text 接管 finalText（流式预览）。
  const m2 = P.sideAskMergeView(log, { reasoning: '', text: '最终答案首段', rev: 2 }, true);
  assert.equal(m2.finalText, '最终答案首段');
  assert.equal(m2.liveActive, true);
  // turnEnded：日志接管（收口只信 turnEnded）。
  const m3 = P.sideAskMergeView(log, { reasoning: 'x', text: 'y', rev: 3 }, false);
  assert.equal(m3.finalText, '自言自语段');
  assert.equal(m3.liveActive, false);
  // live 缺失：日志视图。
  assert.equal(P.sideAskMergeView(log, null, true).finalText, '自言自语段');
});