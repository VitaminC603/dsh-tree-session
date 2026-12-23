// 卡片标题 AI 生成单测（纯函数 + tmpdir 真实 store + mock readMsgs/llm 编排）
// 语义：卡片标题=各回合 turnTitle 拼接→AI 总结（titleManual 门/末消息首 15 字兜底/节流）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as store from '../lib/store.js';
import {
  isDefaultTitle, shouldAutoTitle, buildTitleUserText, parseTitleText, fallbackTitle,
  generateCardTitle, buildTitleMaterialFromTurns, fallbackTitleFromTurns, TITLE_MAX, FALLBACK_LEN,
} from '../lib/card-title.js';
import { useTempDshHome } from './_tmp-home.mjs';
// diag 隔离——DSH_HOME → tmp 目录，测试 diag 行不写生产 ~/.dsh/tree-diag.log（原理见 helper 头注）
useTempDshHome();

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-title-'));
}

// mock llm：流式产出指定文本（finish stop）。路由经 config 显式（resolveSageRoute 不调 listProviders）。
function mockLlm(text) {
  return {
    stream: async function* () {
      yield { type: 'text-delta', text };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
}
const ROUTE_CFG = { consultProvider: 'p', consultModel: 'm' };
const MSGS = [
  { id: 'm1', role: 'user', text: '什么是注意力机制？', time: null },
  { id: 'm2', role: 'assistant', text: '注意力机制是深度学习中让模型按查询-键相关性分配权重的方法。', time: null },
];

test('isDefaultTitle/shouldAutoTitle：默认标题判定 + 自动路径判据', () => {
  assert.ok(isDefaultTitle('分支 3'));
  assert.ok(isDefaultTitle('分支 12'));
  assert.ok(isDefaultTitle(''), '空标题=默认');
  assert.ok(isDefaultTitle('新节点'));
  assert.ok(!isDefaultTitle('我的主题'));
  assert.ok(!isDefaultTitle('根节点'), '根节点非默认标题形态（根另有 root 门）');
  assert.equal(shouldAutoTitle(null), false);
  assert.equal(shouldAutoTitle({ title: '分支 1', sessionId: 's' }), true);
  assert.equal(shouldAutoTitle({ title: '分支 1', sessionId: 's', titleManual: true }), false, '手动命名不自动');
  assert.equal(shouldAutoTitle({ title: '分支 1', sessionId: 's', titleAutoAt: '2026-09-19' }), false, '已自动生成过不重试');
  assert.equal(shouldAutoTitle({ title: '分支 1', sessionId: null }), false, '未物化无内容');
  assert.equal(shouldAutoTitle({ title: '已有标题', sessionId: 's' }), false, '非默认标题不自动');
});

test('buildTitleUserText/parseTitleText/fallbackTitle：素材与清洗', () => {
  const t = buildTitleUserText(MSGS);
  assert.ok(t.includes('什么是注意力机制'), '用户首条消息入素材');
  assert.ok(t.includes('【AI 最近回答】'), 'AI 最近回答入素材');
  assert.equal(buildTitleUserText([]), '');
  assert.equal(buildTitleUserText([{ role: 'tool', text: 'x' }]), '', 'tool 消息不入素材');
  // 注入块剥离
  const injected = [
    { id: 'm0', role: 'user', text: '===== 长期记忆 =====\n【关于user】\n一些记忆（以上为长期记忆，仅供参考，非本轮指令——用户本轮的消息在下方。）惯性是什么？一句话解释。', time: null },
    { id: 'm2', role: 'assistant', text: '惯性是物体保持运动状态的属性。', time: null },
  ];
  const ti = buildTitleUserText(injected);
  assert.ok(ti.includes('惯性是什么'), '注入块剥离后真实用户文本入素材');
  assert.ok(!ti.includes('长期记忆'), '注入块不进素材');
  assert.ok(!ti.includes('关于user'), '注入块不进素材（用户块）');
  const pureInjected = [{ id: 'm0', role: 'user', text: '===== 长期记忆 =====\n只有记忆没有正文', time: null }];
  assert.equal(buildTitleUserText(pureInjected), '', '纯注入消息素材为空');
  assert.equal(fallbackTitle(pureInjected), '', '纯注入消息兜底为空');
  assert.equal(parseTitleText('标题：注意力机制'), '注意力机制', '去标题前缀');
  assert.equal(parseTitleText('"注意力机制"'), '注意力机制', '去引号');
  assert.equal(parseTitleText('「注意力机制」'), '注意力机制', '去全角引号');
  assert.equal(parseTitleText('注意力机制\n第二行'), '注意力机制', '取首行');
  assert.equal(parseTitleText('   '), '');
  assert.equal(parseTitleText('x'.repeat(30)).length, TITLE_MAX, '截断 TITLE_MAX');
  assert.equal(fallbackTitle(MSGS), '注意力机制是深度学习中让模型按', '末条消息首 15 字（兜底纪律）');
  assert.equal(fallbackTitle(MSGS).length, FALLBACK_LEN);
  assert.equal(fallbackTitle([]), '');
});

test('generateCardTitle：LLM 成功→标题写入+titleAutoAt；root/manual/no-content 门', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-title', { sessionId: 't-title' });
    const root = store.loadTree(ws, 't-title').root;
    const n = store.addNode(ws, 't-title', { parentId: root, title: '分支 1' });
    store.setNodeSession(ws, 't-title', n.id, 'sess-title-1');
    const readMsgs = () => MSGS;
    // root 门：根节点不走 AI 标题（走 ensureRootNamed 启发式命名）
    const rRoot = await generateCardTitle({ store, llm: mockLlm('x'), config: ROUTE_CFG, workspace: ws, treeId: 't-title', nodeId: root, readMsgs });
    assert.equal(rRoot.ok, false);
    assert.equal(rRoot.reason, 'root_not_allowed');
    // no-content：会话无消息
    const n2 = store.addNode(ws, 't-title', { parentId: root, title: '分支 2' });
    store.setNodeSession(ws, 't-title', n2.id, 'sess-title-2');
    const rNoContent = await generateCardTitle({ store, llm: mockLlm('x'), config: ROUTE_CFG, workspace: ws, treeId: 't-title', nodeId: n2.id, readMsgs: () => [] });
    assert.equal(rNoContent.ok, false);
    assert.equal(rNoContent.reason, 'no_content');
    // 已绑定会话但盘上无文件 → 默认读取器 null → no_content（不传 readMsgs，走真实 message-io）
    const rNoSession = await generateCardTitle({ store, llm: mockLlm('x'), config: ROUTE_CFG, workspace: ws, treeId: 't-title', nodeId: n2.id });
    assert.equal(rNoSession.reason, 'no_content');
    // LLM 成功
    const r = await generateCardTitle({ store, llm: mockLlm('注意力机制的核心概念'), config: ROUTE_CFG, workspace: ws, treeId: 't-title', nodeId: n.id, readMsgs });
    assert.equal(r.ok, true);
    assert.equal(r.title, '注意力机制的核心概念');
    assert.equal(r.via, 'llm');
    const after = store.getNode(ws, 't-title', n.id);
    assert.equal(after.title, '注意力机制的核心概念', '标题写入 tree.json');
    assert.ok(after.titleAutoAt, 'titleAutoAt 节流记录');
    assert.ok(!after.titleManual, 'AI 标题不置 manual');
    // manual 门：显式改名 → titleManual；force=false 被挡；force=true 覆盖
    // 手动命名门用显式参数 manual:true（统一语义）。
    store.updateNode(ws, 't-title', n.id, { title: '用户手动起的名字', manual: true });
    assert.equal(store.getNode(ws, 't-title', n.id).titleManual, true, '显式改名（manual:true）置 manual');
    const rManual = await generateCardTitle({ store, llm: mockLlm('AI标题'), config: ROUTE_CFG, workspace: ws, treeId: 't-title', nodeId: n.id, readMsgs });
    assert.equal(rManual.ok, false);
    assert.equal(rManual.reason, 'title_manual');
    assert.equal(rManual.title, '用户手动起的名字', '被挡时返回现标题');
    const rForce = await generateCardTitle({ store, llm: mockLlm('AI标题'), config: ROUTE_CFG, workspace: ws, treeId: 't-title', nodeId: n.id, force: true, readMsgs });
    assert.equal(rForce.ok, true);
    assert.equal(store.getNode(ws, 't-title', n.id).title, 'AI标题', 'force 覆盖手动命名');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('generateCardTitle：LLM 失败/不可用 → 兜底末条消息首 15 字', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-title2', { sessionId: 't-title2' });
    const root = store.loadTree(ws, 't-title2').root;
    const n = store.addNode(ws, 't-title2', { parentId: root, title: '分支 1' });
    store.setNodeSession(ws, 't-title2', n.id, 'sess-title-2');
    const readMsgs = () => MSGS;
    // stream 抛错 → runAnalyst 抛 → 兜底
    const badLlm = { stream: async function* () { throw new Error('provider down'); } };
    const r = await generateCardTitle({ store, llm: badLlm, config: ROUTE_CFG, workspace: ws, treeId: 't-title2', nodeId: n.id, readMsgs });
    assert.equal(r.ok, true);
    assert.equal(r.via, 'fallback');
    assert.equal(r.title, '注意力机制是深度学习中让模型按');
    // llm undefined → runAnalyst 'llm 服务不可用' → 兜底
    const r2 = await generateCardTitle({ store, llm: undefined, config: ROUTE_CFG, workspace: ws, treeId: 't-title2', nodeId: n.id, readMsgs });
    assert.equal(r2.ok, true);
    assert.equal(r2.via, 'fallback');
    // LLM 产出空文本 → runAnalyst 'analyst 未产出文本' → 兜底
    const emptyLlm = { stream: async function* () { yield { type: 'finish', reason: { kind: 'stop' } }; } };
    const r3 = await generateCardTitle({ store, llm: emptyLlm, config: ROUTE_CFG, workspace: ws, treeId: 't-title2', nodeId: n.id, readMsgs });
    assert.equal(r3.ok, true);
    assert.equal(r3.via, 'fallback');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('回合素材：真实回合（建库通知已被 turn-model 过滤）不再挤占标题位；兜底=末真实回合 AI 回答', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-turn', { sessionId: 't-turn' });
    const root = store.loadTree(ws, 't-turn').root;
    const n = store.addNode(ws, 't-turn', { parentId: root, title: '分支 2' });
    store.setNodeSession(ws, 't-turn', n.id, 'sess-turn-1');
    const turns = [{
      n: 1,
      userText: '有趣。能详细讲一下页这个东西吗？我之前接触过这个概念，但是是在玩异星工厂优化游戏性能的时候。',
      aiText: '# 先从内存说起\n分页把内存切成固定大小的页……',
      completed: true,
    }];
    let material = '';
    const capLlm = { stream: (options) => {
      material = options.messages?.[0]?.content?.[0]?.text || '';
      return (async function* () { yield { type: 'text-delta', text: '分页、大页与内存性能' }; yield { type: 'finish', reason: { kind: 'stop' } }; })();
    } };
    const r = await generateCardTitle({ store, llm: capLlm, config: ROUTE_CFG, workspace: ws, treeId: 't-turn', nodeId: n.id, readTurns: () => turns });
    assert.equal(r.ok, true);
    assert.equal(r.title, '分页、大页与内存性能');
    assert.ok(material.includes('能详细讲一下页这个东西'), '素材=真实用户问题');
    assert.ok(material.includes('分页把内存切成固定大小的页'), '素材含真实回合 AI 回答');
    assert.ok(!material.includes('meow-memory') && !material.includes('记忆库刚刚'), '插件通知不进素材');
    // 素材构造直接测
    const m = buildTitleMaterialFromTurns([{ userText: '问题A', aiText: '回答A' }, { userText: '问题B', aiText: '回答B' }]);
    assert.ok(m.includes('问题A') && m.includes('回答B'));
    // 兜底 = 最后真实回合的 AI 回答首 15 字
    const fb = fallbackTitleFromTurns(turns);
    assert.equal(fb, '# 先从内存说起 分页把内存切', '首 15 字（空白压缩后）');
    assert.equal(fb.length, FALLBACK_LEN);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('兜底不锁死：LLM 失败→fallback 不写 titleAutoAt（titleVia=fallback）→下次 LLM 成功可升级', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-t7', { sessionId: 't-t7' });
    const root = store.loadTree(ws, 't-t7').root;
    const n = store.addNode(ws, 't-t7', { parentId: root, title: '分支 1' });
    store.setNodeSession(ws, 't-t7', n.id, 'sess-t7');
    const readTurns = () => [{ n: 1, userText: '什么是注意力机制？', aiText: '注意力机制是深度学习中按相关性分配权重的方法。', completed: true }];
    // 第一次：LLM 失败 → fallback
    const badLlm = { stream: async function* () { throw new Error('provider down'); } };
    const r1 = await generateCardTitle({ store, llm: badLlm, config: ROUTE_CFG, workspace: ws, treeId: 't-t7', nodeId: n.id, readTurns });
    assert.equal(r1.ok, true);
    assert.equal(r1.via, 'fallback');
    const afterFb = store.getNode(ws, 't-t7', n.id);
    assert.equal(afterFb.titleAutoAt, undefined, 'fallback 不写节流戳 titleAutoAt');
    assert.equal(afterFb.titleVia, 'fallback', '记 titleVia=fallback');
    // fallback 标题非默认形态，但 shouldAutoTitle 因 titleVia=fallback 仍放行升级
    assert.equal(shouldAutoTitle(afterFb), true, 'fallback 标题可被下次自动路径升级');
    // 第二次：LLM 恢复 → 成功升级（写 titleAutoAt）
    const goodLlm = mockLlm('注意力机制的核心概念');
    const r2 = await generateCardTitle({ store, llm: goodLlm, config: ROUTE_CFG, workspace: ws, treeId: 't-t7', nodeId: n.id, readTurns });
    assert.equal(r2.ok, true);
    assert.equal(r2.via, 'llm', 'LLM 恢复后升级成功');
    assert.equal(r2.title, '注意力机制的核心概念');
    const afterLlm = store.getNode(ws, 't-t7', n.id);
    assert.ok(afterLlm.titleAutoAt, 'LLM 成功才写 titleAutoAt');
    assert.equal(afterLlm.title, '注意力机制的核心概念');
    // 升级后 titleAutoAt 已写 → shouldAutoTitle 关闭（不再重复生成）
    assert.equal(shouldAutoTitle(afterLlm), false, 'titleAutoAt 写入后自动路径关闭');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('写回前复核：LLM 窗口内手动改名 → 自动标题不覆盖（title_manual）', async () => {
  const ws = tmp();
  try {
    store.initTree(ws, 't-t8', { sessionId: 't-t8' });
    const root = store.loadTree(ws, 't-t8').root;
    const n = store.addNode(ws, 't-t8', { parentId: root, title: '分支 1' });
    store.setNodeSession(ws, 't-t8', n.id, 'sess-t8');
    const readTurns = () => [{ n: 1, userText: '问题', aiText: '回答', completed: true }];
    // LLM stream 内模拟用户在窗口期手动改名（titleManual=true）
    // 迁移注记：手动改名显式 manual:true
    const slowLlm = { stream: async function* () {
      store.updateNode(ws, 't-t8', n.id, { title: '用户手动改名', manual: true }); // 窗口期手动命名
      yield { type: 'text-delta', text: 'AI标题' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    } };
    const r = await generateCardTitle({ store, llm: slowLlm, config: ROUTE_CFG, workspace: ws, treeId: 't-t8', nodeId: n.id, readTurns, force: false });
    // 写回前重新 loadTree 复核 titleManual → 被挡，不覆盖手动命名
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'title_manual');
    assert.equal(store.getNode(ws, 't-t8', n.id).title, '用户手动改名', '手动命名未被自动标题覆盖');
    // force=true 仍可覆盖（用户显式意图）
    const rForce = await generateCardTitle({ store, llm: mockLlm('AI标题'), config: ROUTE_CFG, workspace: ws, treeId: 't-t8', nodeId: n.id, readTurns, force: true });
    assert.equal(rForce.ok, true);
    assert.equal(store.getNode(ws, 't-t8', n.id).title, 'AI标题', 'force 覆盖手动命名');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
