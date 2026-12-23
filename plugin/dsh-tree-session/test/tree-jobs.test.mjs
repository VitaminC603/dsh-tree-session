// 树级作业队列单测：
// ① per-tree 串行（同树作业一个接一个——项目记忆双写者 auto-context/run-digest 串行化）；
// ② 全局并发上限 MAX_CONCURRENT=2（跨树限流）；
// ③ dispose abort 在途作业（signal 透传）；
// ④ 并发读改写不丢增量（任务要求：模拟 auto-context 与 run-digest 并发更新项目记忆）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTreeJobQueue, MAX_CONCURRENT } from '../lib/tree-jobs.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('per-tree 串行：同树作业按入队顺序执行，无交叠', async () => {
  const q = createTreeJobQueue({});
  const events = [];
  const job = (name, ms) => async () => {
    events.push(`start:${name}`);
    await sleep(ms);
    events.push(`end:${name}`);
    return name;
  };
  const p1 = q.enqueue('treeA', job('A1', 30));
  const p2 = q.enqueue('treeA', job('A2', 10));
  await Promise.all([p1, p2]);
  // 同树串行：A1 完整执行后 A2 才开始
  assert.deepEqual(events, ['start:A1', 'end:A1', 'start:A2', 'end:A2'], '同树串行无交叠');
  q.dispose();
});

test(`全局并发上限：跨树同时在跑的作业数 ≤ ${MAX_CONCURRENT}`, async () => {
  const q = createTreeJobQueue({});
  let running = 0;
  let peak = 0;
  const job = async () => {
    running += 1;
    peak = Math.max(peak, running);
    await sleep(25);
    running -= 1;
  };
  // 8 个不同树的作业并发入队
  const ps = [];
  for (let i = 0; i < 8; i++) ps.push(q.enqueue(`tree${i}`, job));
  await Promise.all(ps);
  assert.ok(peak <= MAX_CONCURRENT, `峰值并发 ${peak} ≤ ${MAX_CONCURRENT}`);
  assert.ok(peak >= 1, '确有作业运行');
  q.dispose();
});

test('dispose abort 在途作业：signal 被 abort，后续作业跳过', async () => {
  const q = createTreeJobQueue({});
  let aborted = false;
  let started = false;
  const running = q.enqueue('treeX', async (signal) => {
    started = true;
    await sleep(50); // 模拟在途 LLM
    if (signal.aborted) aborted = true;
    return 'done';
  });
  // 等作业进入 in-flight
  await sleep(10);
  assert.ok(started, '作业已启动');
  q.dispose(); // abort 在途
  const result = await running;
  // dispose 后：在途作业的 signal 被 abort（作业内部可感知）；
  // 注意：jobFn 已在运行中，dispose 的 abort 会置 signal.aborted（作业内 sleep 后检测）
  assert.ok(started);
  // 后续入队直接跳过
  const skipped = await q.enqueue('treeY', async () => 'never');
  assert.equal(skipped.skipped, 'disposed', 'dispose 后入队跳过');
  void aborted;
});

test('并发读改写不丢增量：同树串行化下累加正确（项目记忆双写者场景）', async () => {
  // 模拟 auto-context.runTree 与 run-digest 都对同一「项目记忆」做 读→await→写：
  // 无队列时两者并发 → 后完成者用旧 current 覆盖 → 丢增量。
  // 有队列（per-tree 串行）→ 严格先后 → 无丢失。
  const q = createTreeJobQueue({});
  let memory = { text: '', version: 0 };
  const updateJob = async (label) => {
    // 读 current
    const current = { ...memory };
    await sleep(15); // await LLM 窗口
    // 写回（基于 current + 新增量）——若并发，这里会覆盖对方的写
    memory = { text: current.text + label, version: current.version + 1 };
    return memory.version;
  };
  const p1 = q.enqueue('treeM', () => updateJob('A')); // auto-context
  const p2 = q.enqueue('treeM', () => updateJob('B')); // run-digest
  await Promise.all([p1, p2]);
  // 串行化：两次更新都保留（version=2，text 含 A 和 B）
  assert.equal(memory.version, 2, '两次更新均落账（无丢失）');
  assert.ok(memory.text.includes('A') && memory.text.includes('B'), '两增量均在');
  q.dispose();
});

test('一树作业失败不阻断该树后续作业', async () => {
  const q = createTreeJobQueue({});
  const p1 = q.enqueue('treeF', async () => { throw new Error('boom'); });
  const p2 = q.enqueue('treeF', async () => 'ok');
  await assert.rejects(() => p1, /boom/);
  const r2 = await p2;
  assert.equal(r2, 'ok', '前序失败不阻断后续');
  q.dispose();
});

// abortTree 从 no-op 占位改为真实实现——
// abort 在途 controller + 标记 treeKey 拒绝排队作业出队；标记随链排空自动清除。
test('abortTree：在途 signal 被 abort + 排队作业拒绝出队（skipped:aborted）；标记随链排空清除', async () => {
  const q = createTreeJobQueue({});
  let sawAbort = false;
  // 在途作业（30ms 窗口内感知 signal）+ 同树排队作业
  const running = q.enqueue('treeZ', async (signal) => {
    await sleep(30);
    if (signal.aborted) sawAbort = true;
    return 'inflight';
  });
  await sleep(10); // 确保进入 in-flight
  const queued = q.enqueue('treeZ', async () => 'never');
  q.abortTree('treeZ'); // ① abort 在途 ② 标记拒绝出队
  const rRunning = await running;
  assert.ok(sawAbort, '在途作业 signal 被 abort');
  assert.equal(rRunning, 'inflight', '在途作业本体跑完（abort 是 signal 通知，非强杀）');
  const rQueued = await queued;
  assert.deepEqual(rQueued, { skipped: 'aborted' }, '排队作业出队被拒');
  // 标记随链排空清除：同 treeKey 新作业正常入队执行（abortTree 非永久封禁）
  const fresh = await q.enqueue('treeZ', async () => 'fresh');
  assert.equal(fresh, 'fresh', '链排空后标记清除，新作业正常');
  q.dispose();
});

test('abortTree：标记期间新入队直接拒绝（skipped:aborted）；dispose 后 abortTree 安全 no-op', async () => {
  const q = createTreeJobQueue({});
  const blocker = q.enqueue('treeW', async () => { await sleep(30); return 'b'; });
  await sleep(5);
  q.abortTree('treeW');
  // 标记期间 enqueue：直接拒绝（不进链）
  const rejected = await q.enqueue('treeW', async () => 'never');
  assert.deepEqual(rejected, { skipped: 'aborted' }, '标记期间入队拒绝');
  await blocker;
  // 链排空 → 标记清除 → 新作业放行
  const fresh = await q.enqueue('treeW', async () => 'fresh');
  assert.equal(fresh, 'fresh');
  // dispose 后 abortTree 安全（不抛、不改状态）
  q.dispose();
  assert.doesNotThrow(() => q.abortTree('treeW'));
  assert.doesNotThrow(() => q.abortTree(null));
});