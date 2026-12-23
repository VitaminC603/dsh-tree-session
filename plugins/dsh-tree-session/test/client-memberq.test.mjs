// 成员查询合并 coalescer 单测（直接导入 client/src/member-query.js 源码模块；纯工厂、node 可直接 import）。
// 覆盖：同 sid 并发合并（一条 rpc）、跨 tick 晚加入复用（面板路+dock 路）、异 sid 互不干扰、
// settle 后条目移除（只合并并发不缓存结果）、空 sid 不发查询、rejection 传播与可重试、
// 结果透传全体 awaiter。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemberQueryCoalescer } from '../client/src/member-query.js';

const tick = () => new Promise((r) => setTimeout(r, 0));

test('同 sid 并发查询合并：fetchFn 只发一次，结果透传全体 awaiter', async () => {
  let calls = 0;
  const q = createMemberQueryCoalescer(async (sid) => { calls += 1; await tick(); return { treeId: 't-' + sid, nodeId: 'n1' }; });
  const [a, b2, c] = await Promise.all([q.query('s1'), q.query('s1'), q.query('s1')]);
  assert.equal(calls, 1, '3 路并发 → 1 条 rpc');
  assert.deepEqual(a, { treeId: 't-s1', nodeId: 'n1' });
  assert.equal(b2, a, '同引用透传');
  assert.equal(c, a);
});

test('异 sid 互不干扰：各发一条', async () => {
  const seen = [];
  const q = createMemberQueryCoalescer(async (sid) => { seen.push(sid); await tick(); return { treeId: sid, nodeId: 'n' }; });
  await Promise.all([q.query('s1'), q.query('s2')]);
  assert.equal(seen.length, 2);
  assert.deepEqual([...seen].sort(), ['s1', 's2']);
});

test('settle 后条目移除：只合并并发、不缓存结果（成员变化走 invalidate 通道）', async () => {
  let calls = 0;
  const q = createMemberQueryCoalescer(async (sid) => { calls += 1; return { treeId: sid }; });
  await q.query('s1');
  assert.equal(q.inflight.size, 0, 'settle 后 inflight 清空');
  await q.query('s1');
  assert.equal(calls, 2, '第二次查询重新发 rpc（不拿旧结果当缓存）');
});

test('空 sid 不发查询：直接 resolve null', async () => {
  let calls = 0;
  const q = createMemberQueryCoalescer(async () => { calls += 1; return {}; });
  assert.equal(await q.query(''), null);
  assert.equal(await q.query(null), null);
  assert.equal(await q.query(undefined), null);
  assert.equal(calls, 0);
  assert.equal(q.inflight.size, 0);
});

test('rejection 传播全体 awaiter 且 inflight 移除（可重试，dock 3s 重试语义依赖）', async () => {
  let calls = 0;
  const q = createMemberQueryCoalescer(async () => { calls += 1; await tick(); throw new Error('rpc down'); });
  const results = await Promise.allSettled([q.query('s1'), q.query('s1')]);
  assert.equal(results[0].status, 'rejected');
  assert.equal(results[1].status, 'rejected');
  assert.equal(results[0].reason.message, 'rpc down');
  assert.equal(calls, 1, '并发 rejection 也只发一次');
  assert.equal(q.inflight.size, 0, 'rejection 后 inflight 移除');
  // 重试可成功（新 coalescer 实例模拟恢复后路径）
  const q2 = createMemberQueryCoalescer(async () => ({ treeId: 't', nodeId: 'n' }));
  const v = await q2.query('s1');
  assert.deepEqual(v, { treeId: 't', nodeId: 'n' });
});

test('fetchFn 同步抛错也走 rejection 通道（inflight 不卡死）', async () => {
  const q = createMemberQueryCoalescer(() => { throw new Error('sync boom'); });
  const r = await q.query('s1').then(() => 'ok', (err) => err.message);
  assert.equal(r, 'sync boom');
  assert.equal(q.inflight.size, 0, '同步抛错后条目已移除');
  const v = await q.query('s1').then(() => null, () => 'again');
  assert.equal(v, 'again', '再次查询仍可达 fetchFn');
});

test('面板路+dock 路跨 tick 并发（晚加入复用）：同 sid 共享一条 rpc，结果透传两路', async () => {
  // 面板 sel 解析异步反查改走 memberQuery 合并。实时形态=dock
  // reconcile 先发、面板 effect 隔数 tick 后加入（区别于首条测试的同 tick 齐发）——晚加入者
  // 复用在途条目，fetchFn 只发一次。面板路本体在组件内（TreePanel effect），纯 coalescer 层
  // 无法渲染组件，本测试以两路 memberQuery.query 并发调用方模拟（测 shipped coalescer 代码）。
  let calls = 0;
  const q = createMemberQueryCoalescer(async (sid) => { calls += 1; await tick(); return { treeId: 't-' + sid, nodeId: 'n1' }; });
  const dockP = q.query('s1'); // dock reconcile 路：先发
  await tick(); // 面板 effect 稍后 tick 加入（此时 fetchFn 已在途）
  const panelP = q.query('s1'); // 面板异步反查路：晚加入
  const [dockHit, panelHit] = await Promise.all([dockP, panelP]);
  assert.equal(calls, 1, '两路并发 → 只发一条 rpc');
  assert.equal(panelHit, dockHit, '晚加入者复用同一条在途结果');
  assert.equal(q.inflight.size, 0, 'settle 后 inflight 清空');
});
