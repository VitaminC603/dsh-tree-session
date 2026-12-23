// rev 条件重拉决策层单测（直接导入 client/src/rev-state.js 源码模块；纯函数+状态工厂、node 可直接 import）。
// 覆盖：纯函数（revShouldFetchStructure/revOfStructure/revOfTreeEntry）+ createRevState
//（TreeClientStore rev 失效逻辑：shouldFetchStructure/recordStructure/observeTreeRevs/
// getObservedRev/invalidateRev/invalidateAllRev——TreeClientStore 委托本工厂，纯函数化
// 使逻辑可在 node 侧验证）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { revShouldFetchStructure, revOfStructure, revOfTreeEntry, createRevState } from '../client/src/rev-state.js';

test('revShouldFetchStructure：无缓存/rev 不可观测/缓存无 rev/rev 不同 → 拉；rev 相同 → 跳过', () => {
  assert.equal(revShouldFetchStructure(false, undefined, 5), true, '无缓存 → 拉');
  assert.equal(revShouldFetchStructure(true, 3, undefined), true, '观测 rev 不可观测（旧 host）→ 照旧拉');
  assert.equal(revShouldFetchStructure(true, 3, null), true, '观测 rev null → 照旧拉');
  assert.equal(revShouldFetchStructure(true, 3, 'x'), true, '观测 rev 非数 → 照旧拉');
  assert.equal(revShouldFetchStructure(true, undefined, 5), true, '缓存无 rev（旧结构）→ 拉一次对齐');
  assert.equal(revShouldFetchStructure(true, 5, 6), true, 'rev 不同 → 拉');
  assert.equal(revShouldFetchStructure(true, 5, 4), true, 'rev 回退（树重建复用 treeId）→ 拉');
  assert.equal(revShouldFetchStructure(true, 5, 5), false, 'rev 相同 → 跳过（不重拉/不重渲染）');
});

test('revOfStructure/revOfTreeEntry：有限 rev 提取；缺失/非法 → null（不可观测）', () => {
  assert.equal(revOfStructure({ rev: 7 }), 7);
  assert.equal(revOfStructure({}), null, '无 rev 字段');
  assert.equal(revOfStructure({ rev: 'x' }), null, '非数');
  assert.equal(revOfStructure({ rev: NaN }), null);
  assert.equal(revOfStructure(null), null);
  assert.equal(revOfTreeEntry({ treeId: 't', rev: 3 }), 3);
  assert.equal(revOfTreeEntry({ treeId: 't' }), null);
  assert.equal(revOfTreeEntry(null), null);
});

test('createRevState：recordStructure 记 rev → shouldFetchStructure 条件判定', () => {
  const s = createRevState();
  // 无缓存 → 拉
  assert.equal(s.shouldFetchStructure('t1', 1), true);
  // 记录结构（rev=5）→ 同 rev 跳过、异 rev 拉
  s.recordStructure('t1', { treeId: 't1', rev: 5, nodes: [] });
  assert.equal(s.structCache.get('t1').rev, 5, '结构入缓存');
  assert.equal(s.structRev.get('t1'), 5, 'rev 入比对基准');
  assert.equal(s.shouldFetchStructure('t1', 5), false, 'rev 相同 → 跳过');
  assert.equal(s.shouldFetchStructure('t1', 6), true, 'rev 变化 → 拉');
  // 无 rev 结构（旧 host）→ 缓存无 rev → 拉一次对齐
  s.recordStructure('t2', { treeId: 't2', nodes: [] });
  assert.equal(s.shouldFetchStructure('t2', 9), true, '缓存无 rev → 对齐拉');
  // 记录 null（节点被删/树消失）→ 缓存清
  s.recordStructure('t1', null);
  assert.equal(s.structCache.has('t1'), false, 'null → 缓存清');
  assert.equal(s.structRev.has('t1'), false, 'null → rev 清');
  assert.equal(s.shouldFetchStructure('t1', 5), true, '缓存清后 → 拉');
});

test('createRevState：观测通道（observeTreeRevs/getObservedRev）+ 失效通道', () => {
  const s = createRevState();
  s.observeTreeRevs([
    { treeId: 't1', rev: 3 },
    { treeId: 't2', rev: 0 },
    { treeId: 't3' }, // 无 rev（旧 host 条目）→ 不记
    null, // 防御
  ]);
  assert.equal(s.getObservedRev('t1'), 3);
  assert.equal(s.getObservedRev('t2'), 0, 'rev=0 是合法观测值');
  assert.equal(s.getObservedRev('t3'), null, '无 rev 条目不记');
  assert.equal(s.getObservedRev('ghost'), null, '未观测树 → null');
  // 记录结构后 rev 相同 → 跳过；观测 rev 推进 → 拉
  s.recordStructure('t1', { treeId: 't1', rev: 3 });
  assert.equal(s.shouldFetchStructure('t1', s.getObservedRev('t1')), false, '观测==缓存 → 跳过');
  s.observeTreeRevs([{ treeId: 't1', rev: 4 }]); // 宿主写路径推进 rev
  assert.equal(s.shouldFetchStructure('t1', s.getObservedRev('t1')), true, '观测推进 → 拉');
  // invalidateRev：缓存/rev/观测全清（删树场景——树可被重建复用 treeId）
  s.invalidateRev('t1');
  assert.equal(s.structCache.has('t1'), false);
  assert.equal(s.structRev.has('t1'), false);
  assert.equal(s.getObservedRev('t1'), null);
  // invalidateAllRev：全清
  s.recordStructure('t2', { treeId: 't2', rev: 1 });
  s.invalidateAllRev();
  assert.equal(s.structCache.size, 0);
  assert.equal(s.structRev.size, 0);
  assert.equal(s.observed.size, 0);
});

test('探测流程集成模拟：rev 未变零 get-tree、rev 变化才拉（面板 2s 探测语义）', () => {
  const s = createRevState();
  const fetchLog = [];
  const fetchCount = () => fetchLog.filter((x) => x.startsWith('fetch:')).length;
  // 模拟 loadTree 的条件重拉判定（与客户端决策同构：client/src rev-state.js
  // shouldFetchStructure + tree-panel.js loadTrees——opts.rev 有限才条件判定）
  const loadTreeLike = (treeId, workspace, opts, getTreeRpc) => {
    if (Number.isFinite(opts.rev) && !s.shouldFetchStructure(treeId, opts.rev)) {
      const cached = s.structCache.get(treeId);
      fetchLog.push(`skip:${treeId}`);
      return cached || null;
    }
    const structure = getTreeRpc(); // 模拟 get-tree 返回
    s.recordStructure(treeId, structure);
    fetchLog.push(`fetch:${treeId}:rev=${structure && structure.rev}`);
    return structure;
  };
  let hostRev = 1;
  const getTreeRpc = () => ({ treeId: 't1', rev: hostRev, nodes: [] });
  // 首拉（探测通道未就绪：无 opts.rev）→ 照旧拉
  loadTreeLike('t1', 'ws', {}, getTreeRpc);
  assert.deepEqual(fetchLog, ['fetch:t1:rev=1']);
  // 宿主无变更：轮询观测 rev=1 == 缓存 rev=1 → 探测跳过（零 get-tree）
  s.observeTreeRevs([{ treeId: 't1', rev: 1 }]);
  loadTreeLike('t1', 'ws', { rev: s.getObservedRev('t1') }, getTreeRpc);
  assert.equal(fetchCount(), 1, 'rev 未变零 get-tree');
  assert.ok(fetchLog.some((x) => x.startsWith('skip:')), 'rev 未变走 skip 分支');
  // 宿主写路径（如 auto-context 改标题）→ rev 推进 → 探测触发重拉
  hostRev = 2;
  s.observeTreeRevs([{ treeId: 't1', rev: 2 }]);
  loadTreeLike('t1', 'ws', { rev: s.getObservedRev('t1') }, getTreeRpc);
  assert.equal(fetchCount(), 2, 'rev 变化 → 重拉');
  assert.equal(fetchLog[fetchLog.length - 1], 'fetch:t1:rev=2');
  // 再探测（rev 已对齐）→ 跳过
  loadTreeLike('t1', 'ws', { rev: s.getObservedRev('t1') }, getTreeRpc);
  assert.equal(fetchCount(), 2, '对齐后零 get-tree');
  // 手动刷新（force：无 opts.rev）→ 照旧拉
  loadTreeLike('t1', 'ws', { force: true }, getTreeRpc);
  assert.equal(fetchCount(), 3, 'force 照旧拉');
});