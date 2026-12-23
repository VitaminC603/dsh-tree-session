// TreeClientStore 方法级单测（测试缺口；client/src/client-store.js
// 纯模块 node 可直接 import——client-rev.test.mjs 同范式）。
// 覆盖：invalidateTree/invalidateTreeCache 失效通道、isNonMember TTL（30s 过期）、
// memberMemo 只记 true、invalidateAll 死导出已删锁定。
// 注：deleteTree 的 memberMemo 按成员 sid 清语义在 TreePanel 组件内（无纯函数可
// import）——逻辑=收集被删树成员 sid（structure 节点 sessionId+根会话+removedSessions+
// sel.treeId）逐个 delete，跨树不过度失效；由 CUA 冒烟覆盖（GUI 验证清单）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { TreeClientStore, revState } from '../client/src/client-store.js';

test('invalidateTree：清该树 rev 状态（structCache/structRev/observed）+viewport；不波及他树', () => {
  revState.structCache.set('cs-a', { rev: 3 });
  revState.structRev.set('cs-a', 3);
  revState.observed.set('cs-a', 3);
  revState.structCache.set('cs-b', { rev: 7 });
  revState.structRev.set('cs-b', 7);
  revState.observed.set('cs-b', 7);
  TreeClientStore.viewport.set('cs-a', { sl: 10, st: 20 });
  TreeClientStore.viewport.set('cs-b', { sl: 1, st: 2 });
  TreeClientStore.invalidateTree('cs-a');
  assert.ok(!revState.structCache.has('cs-a'), 'struct 缓存清');
  assert.ok(!revState.structRev.has('cs-a'), 'structRev 清');
  assert.ok(!revState.observed.has('cs-a'), 'observed 清');
  assert.ok(!TreeClientStore.viewport.has('cs-a'), 'viewport 清');
  assert.ok(revState.structCache.has('cs-b') && revState.observed.has('cs-b'), '他树 rev 状态不受波及');
  assert.ok(TreeClientStore.viewport.has('cs-b'), '他树 viewport 不受波及');
  // 清理（模块级单例，测试间不串扰）
  revState.structCache.delete('cs-b'); revState.structRev.delete('cs-b'); revState.observed.delete('cs-b');
  TreeClientStore.viewport.delete('cs-b');
});

test('invalidateTreeCache：treeCache 置 null（list-trees 刷新失效通道）', () => {
  TreeClientStore.treeCache = [{ treeId: 'x' }];
  TreeClientStore.invalidateTreeCache();
  assert.equal(TreeClientStore.treeCache, null);
});

test('isNonMember：TTL 30s——期内 true、过期 false 且自清；未标 false', () => {
  const realNow = Date.now;
  let fake = 1_000_000;
  Date.now = () => fake;
  try {
    TreeClientStore.clearNonMember();
    TreeClientStore.markNonMember('cs-ttl');
    assert.equal(TreeClientStore.isNonMember('cs-ttl'), true, '刚标记 → 非成员');
    fake += 29_999;
    assert.equal(TreeClientStore.isNonMember('cs-ttl'), true, 'TTL 内 → true');
    fake += 2; // 累计 > 30s
    assert.equal(TreeClientStore.isNonMember('cs-ttl'), false, '过期 → false');
    assert.equal(TreeClientStore.nonMember.has('cs-ttl'), false, '过期自清（Map 不留陈旧条目）');
    assert.equal(TreeClientStore.isNonMember('cs-never'), false, '从未标记 → false');
    TreeClientStore.clearNonMember();
  } finally { Date.now = realNow; }
});

test('memberMemo：只记 true——falsy sid 不记；get 只认 true（false 直写也不算成员）', () => {
  TreeClientStore.memberMemo.clear();
  TreeClientStore.setMemberMemo('');
  TreeClientStore.setMemberMemo(null);
  TreeClientStore.setMemberMemo(undefined);
  assert.equal(TreeClientStore.memberMemo.size, 0, 'falsy sid 不记');
  TreeClientStore.setMemberMemo('cs-mem');
  assert.equal(TreeClientStore.getMemberMemo('cs-mem'), true, '记 true');
  assert.equal(TreeClientStore.getMemberMemo('cs-other'), false, '未记 → false');
  TreeClientStore.memberMemo.set('cs-false', false); // 直写 false（旁路 setMemberMemo）
  assert.equal(TreeClientStore.getMemberMemo('cs-false'), false, 'get 只认 true');
  TreeClientStore.memberMemo.clear();
});

test('锁定：invalidateAll 死导出已删（memberMemo 全清语义改 deleteTree 按成员 sid 清）', () => {
  assert.equal(TreeClientStore.invalidateAll, undefined, 'invalidateAll 零调用方死方法已删（F-2 invalidateSid 同族）');
});