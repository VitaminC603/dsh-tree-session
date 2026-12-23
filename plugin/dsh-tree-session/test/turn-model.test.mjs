//  · 真实回合模型单测：合成消息过滤（其它插件注入）/ turn 边界 / steering /
// 多 assistant 正文取最终回答 / 旧日志回退分组 / #n=真实回合序号。
import test from 'node:test';
import assert from 'node:assert/strict';
import { collectTurns, isRealUserEvent, extractRealUserText, extractFirstRealUserText, hashTurn } from '../lib/turn-model.js';

let seq = 0;
const ev = (type, data, extra = {}) => ({ type, seq: ++seq, time: 1000 + seq, data, surfaceOp: 'append', ...extra });
const userMsg = (text, kind = 'user', id = null) => ev('user/message', { id, content: [{ type: 'text', text }], source: { kind } });
const asstMsg = (text, turn = 1, step = 1, id = null) => ev('assistant/message', { turn, step, message: { id, content: text ? [{ type: 'text', text }] : [] } });
const toolCall = (name, args = '{}') => ev('tool/call', { turn: 1, step: 1, callId: 'c', name, arguments: args });
const tStart = (n) => ({ type: 'turn/start', seq: ++seq, time: 1000 + seq, data: { turn: n } });
const tEnd = (n, kind = 'completed') => ({ type: 'turn/end', seq: ++seq, time: 1000 + seq, data: { turn: n, reason: { kind } } });

test('真实回合：turn 边界内合成 user 消息不计；多 assistant 取最终正文；工具调用归入本回合', () => {
  const events = [
    tStart(1),
    userMsg('【meow-memory 首次建库提示】记忆库刚刚创建……', 'plugin:meow-memory', 'n1'),
    userMsg('<system-reminder>time</system-reminder>', 'time-context', 'n2'),
    userMsg('有趣。能详细讲一下页这个东西吗？', 'user', 'u1'),
    userMsg('<system-reminder>runtime</system-reminder>', 'runtime-context', 'n3'),
    asstMsg('我先查一下。', 1, 1, 'a1'),
    toolCall('multi_search'),
    asstMsg('# 先从内存说起\n分页是……', 1, 2, 'a2'),
    tEnd(1),
  ];
  const turns = collectTurns(events);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].n, 1);
  assert.equal(turns[0].userText, '有趣。能详细讲一下页这个东西吗？');
  assert.equal(turns[0].aiText, '# 先从内存说起\n分页是……', '最终回答=最后一条有正文的 assistant');
  assert.equal(turns[0].completed, true);
  assert.ok(turns[0].msgIds.includes('u1') && turns[0].msgIds.includes('a2'));
  assert.ok(!JSON.stringify(turns[0]).includes('meow-memory'), '合成通知不进回合');
});

test('全合成轮（自动记忆轮/插件注入）不算真实回合', () => {
  const events = [
    tStart(1),
    userMsg('【meow-memory 首次建库提示】…', 'plugin:meow-memory'),
    userMsg('<system-reminder>x</system-reminder>', 'runtime-context'),
    asstMsg('好的', 1, 1),
    tEnd(1),
  ];
  assert.equal(collectTurns(events).length, 0);
});

test('agent-message/relay（旁问/选区提问）算真实用户回合', () => {
  const events = [
    tStart(1),
    userMsg('请解释「地址」这个概念。', 'agent-message', 'r1'),
    asstMsg('地址是……', 1, 1),
    tEnd(1),
  ];
  const turns = collectTurns(events);
  assert.equal(turns.length, 1);
  assert.equal(turns[0].userText, '请解释「地址」这个概念。');
  assert.equal(isRealUserEvent(userMsg('x', 'agent-message')), true);
  assert.equal(isRealUserEvent(userMsg('x', 'plugin:meow-memory')), false);
});

test('一个 turn 内多条真实用户消息（steering）合并为同一回合；回合号按真实回合顺序', () => {
  const events = [
    tStart(1), userMsg('第一问', 'user', 'u1'), asstMsg('答一', 1, 1), tEnd(1),
    tStart(2), userMsg('背景轮', 'plugin:meow-memory'), asstMsg('记忆整理', 2, 1), tEnd(2),
    tStart(3), userMsg('追问A', 'user', 'u2'), userMsg('追问A-补充', 'user', 'u3'), asstMsg('答三', 3, 1), tEnd(3),
  ];
  const turns = collectTurns(events);
  assert.equal(turns.length, 2, '跳过全合成 turn2');
  assert.equal(turns[0].n, 1);
  assert.equal(turns[1].n, 2);
  assert.deepEqual(turns[1].users, ['追问A', '追问A-补充']);
  assert.equal(turns[1].userText, '追问A\n追问A-补充');
  assert.equal(turns[1].aiText, '答三');
  assert.notEqual(hashTurn({ userText: 'a', aiText: 'b' }), hashTurn({ userText: 'a', aiText: 'c' }));
});

test('旧日志/夹具无 turn 事件：回退分组（真实 user 起新回合，assistant 归入当前）', () => {
  const events = [
    { type: 'user/message', time: 1, data: { content: [{ type: 'text', text: 'q1' }] } },
    { type: 'assistant/message', time: 2, data: { message: { content: [{ type: 'text', text: 'a1' }] } } },
    { type: 'user/message', time: 3, data: { content: [{ type: 'text', text: 'q2' }] } },
    { type: 'assistant/message', time: 4, data: { message: { content: [{ type: 'text', text: 'a2' }] } } },
  ];
  const turns = collectTurns(events);
  assert.equal(turns.length, 2);
  assert.equal(turns[0].userText, 'q1');
  assert.equal(turns[0].aiText, 'a1');
  assert.equal(turns[1].userText, 'q2');
  assert.equal(turns[1].aiText, 'a2');
});

test('extractRealUserText：剥内嵌 reminder 与长期记忆块；extractFirstRealUserText 跳合成来源', () => {
  const mixed = userMsg('===== 长期记忆 =====\n旧记忆\n用户本轮的消息在下方。真实问题<system-reminder>noise</system-reminder>尾巴');
  assert.equal(extractRealUserText(mixed), '真实问题尾巴');
  const msgs = [
    { role: 'user', source: { kind: 'plugin:meow-memory' }, content: [{ type: 'text', text: '建库通知' }] },
    { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '<system-reminder>x</system-reminder>' }] },
    { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '  真问题  ' }] },
  ];
  assert.equal(extractFirstRealUserText(msgs), '真问题');
  // 旧日志无 source：内容判断
  assert.equal(extractFirstRealUserText([{ role: 'user', content: [{ type: 'text', text: '<system-reminder>x</system-reminder>' }] }, { role: 'user', content: [{ type: 'text', text: '旧问题' }] }]), '旧问题');
});
