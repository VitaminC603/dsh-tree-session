//  · 回合标题 sidecar 单测（生成/缓存/内容变更重生成/解析）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  generateTurnTitle, readTurnTitles, buildTurnTitleUserText, parseTurnTitle,
  turnTitlesPath, TURN_TITLE_MAX,
} from '../lib/turn-titles.js';
import { hashTurn } from '../lib/turn-model.js';

const CFG = { consultProvider: 'p', consultModel: 'm' };
function mkLlm(text, capture) {
  return { stream: (options) => {
    if (capture) { capture.user = options.messages?.[0]?.content?.[0]?.text || ''; capture.system = options.system; }
    return (async function* () { yield { type: 'text-delta', text }; yield { type: 'finish', reason: { kind: 'stop' } }; })();
  } };
}
function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-tt-')); }

test('buildTurnTitleUserText/parseTurnTitle', () => {
  const u = buildTurnTitleUserText({ userText: '内存地址怎么排布？', aiText: '按字节编址，经页表映射……' });
  assert.ok(u.includes('【用户】') && u.includes('内存地址怎么排布') && u.includes('【AI】'));
  assert.equal(parseTurnTitle('标题：分页与页表映射'), '分页与页表映射');
  assert.equal(parseTurnTitle('「虚拟地址到物理地址的映射」\n第二行'), '虚拟地址到物理地址的映射');
  assert.equal(parseTurnTitle('x'.repeat(40)).length, TURN_TITLE_MAX);
});

test('generateTurnTitle：写入 sidecar、同 hash 跳过、内容变化重生成、失败不抛', async () => {
  const ws = tmp();
  try {
    const turn = { n: 2, userText: '内存地址怎么排布？', aiText: '按字节编址，经页表映射……' };
    turn.hash = hashTurn(turn);
    const cap = {};
    const r1 = await generateTurnTitle({ llm: mkLlm('分页与页表映射', cap), config: CFG, workspace: ws, treeId: 't-tt', nodeId: 'dddd0001', turn });
    assert.equal(r1.ok, true);
    assert.equal(r1.title, '分页与页表映射');
    assert.ok(cap.user.includes('内存地址怎么排布'));
    assert.ok(fs.existsSync(turnTitlesPath(ws, 't-tt')));
    assert.equal((readTurnTitles(ws, 't-tt').nodes.dddd0001['2'] || {}).title, '分页与页表映射');
    const data = readTurnTitles(ws, 't-tt');
    assert.equal(data.nodes.dddd0001['2'].hash, turn.hash, 'hash 落盘');
    // 同 hash → 不调 LLM
    let called = false;
    const llmNo = { stream: () => { called = true; return (async function* () {})(); } };
    const r2 = await generateTurnTitle({ llm: llmNo, config: CFG, workspace: ws, treeId: 't-tt', nodeId: 'dddd0001', turn });
    assert.equal(r2.skipped, 'unchanged');
    assert.equal(called, false);
    // 内容变化 → 重生成覆盖
    const turn2 = { ...turn, aiText: '改成大页与 TLB……' };
    turn2.hash = hashTurn(turn2);
    const r3 = await generateTurnTitle({ llm: mkLlm('大页与 TLB'), config: CFG, workspace: ws, treeId: 't-tt', nodeId: 'dddd0001', turn: turn2 });
    assert.equal(r3.title, '大页与 TLB');
    assert.equal((readTurnTitles(ws, 't-tt').nodes.dddd0001['2'] || {}).title, '大页与 TLB');
    // 失败不抛（返回 ok:false），旧标题保留
    const bad = { stream: () => (async function* () { throw new Error('llm down'); })() };
    const r4 = await generateTurnTitle({ llm: bad, config: CFG, workspace: ws, treeId: 't-tt', nodeId: 'dddd0001', turn: { ...turn2, hash: 'newhash' } });
    assert.equal(r4.ok, false);
    assert.ok(/llm down/.test(r4.reason));
    assert.equal((readTurnTitles(ws, 't-tt').nodes.dddd0001['2'] || {}).title, '大页与 TLB', '失败保留旧标题');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
