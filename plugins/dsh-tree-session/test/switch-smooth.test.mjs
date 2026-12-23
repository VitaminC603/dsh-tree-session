// 节点切换流畅性：想法树 tab 首访布局预写纯函数单测（直接导入 client/src/seed.js 源码模块；纯函数、node 可直接 import）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { SEED_PERSIST_PREFIX, buildTreeTabSeed, seedLooksValid } from '../client/src/seed.js';

test('持久化键前缀镜像 DSH persistence.ts（dsh.sidebar-right.v1.）', () => {
  // DSH ui-sidebar-right/src/client/persistence.ts: sidebarPersistence = 'dsh.sidebar-right.v1'，
  // 键 = `${sidebarPersistence}.${sessionId}`。前缀漂移=写进死键（静默失效，回退事件驱动路）。
  assert.equal(SEED_PERSIST_PREFIX, 'dsh.sidebar-right.v1.');
});

test('种子结构过镜像校验（单 dock pane + 想法树页面 tab + expanded）', () => {
  const seed = buildTreeTabSeed('thought-tree', '想法树');
  assert.equal(seedLooksValid(seed), true);
  assert.equal(seed.minted, 1);
  assert.equal(seed.layout.rootId, 'pane1');
  assert.equal(seed.layout.nodes.pane1.host, 'dock');
  assert.equal(seed.layout.tabs.tab1.contentId, 'sidebar://thought-tree');
  assert.equal(seed.layout.expanded, true);
  assert.equal(seed.layout.mode, 'push');
});

test('id ≤ minted（DSH validateReferences 硬约束；counting(minted) 自 minted+1 起发不撞号）', () => {
  const seed = buildTreeTabSeed('thought-tree', '想法树');
  seed.minted = 0; // pane1/tab1 数字部 1 > 0 → 非法
  assert.equal(seedLooksValid(seed), false);
});

test('contentId 必须是页面 tab 格式 sidebar://<kind>（transient content tab restore 时被丢弃）', () => {
  const s1 = buildTreeTabSeed('thought-tree', '想法树');
  s1.layout.tabs.tab1.contentId = 'sidebar://thought-tree/content/x'; // openContent 命名空间
  assert.equal(seedLooksValid(s1), false);
  const s2 = buildTreeTabSeed('thought-tree', '想法树');
  s2.layout.tabs.tab1.contentId = 'wrong://thought-tree';
  assert.equal(seedLooksValid(s2), false);
});

test('引用图完整：activeTabId ∈ tabs / 每 tab 恰被引用 / root 必须是 dock pane / 无浮动', () => {
  const s1 = buildTreeTabSeed('thought-tree', '想法树');
  s1.layout.nodes.pane1.activeTabId = 'tab9'; // activeTabId 不在 tabs 里
  assert.equal(seedLooksValid(s1), false);
  const s2 = buildTreeTabSeed('thought-tree', '想法树');
  s2.layout.tabs.tab2 = { id: 'tab2', kind: 'thought-tree', contentId: 'sidebar://thought-tree', title: 'x' }; // 孤儿 tab 记录
  assert.equal(seedLooksValid(s2), false);
  const s3 = buildTreeTabSeed('thought-tree', '想法树');
  s3.layout.rootId = 'split1'; // root 不是 pane
  assert.equal(seedLooksValid(s3), false);
  const s4 = buildTreeTabSeed('thought-tree', '想法树');
  s4.layout.floats = ['pane2']; // 有浮动面板（种子不应带）
  assert.equal(seedLooksValid(s4), false);
});

test('kind/label 参数化（纯函数无 PANEL_KEY/PANEL_LABEL 闭包依赖，marker 段可独立抽取）', () => {
  const seed = buildTreeTabSeed('other-kind', '其他');
  assert.equal(seed.layout.tabs.tab1.kind, 'other-kind');
  assert.equal(seed.layout.tabs.tab1.title, '其他');
  assert.equal(seedLooksValid(seed), true);
});

test('畸形输入不抛（seedLooksValid 容错）', () => {
  assert.equal(seedLooksValid(null), false);
  assert.equal(seedLooksValid({}), false);
  assert.equal(seedLooksValid({ layout: {}, minted: 'x' }), false);
});