// test/tree-vis.test.mjs — 临时节点可见性纯函数单测（默认隐藏+面板开关；直接导入 client/src/visibility.js 源码模块；纯函数、node 可直接 import）。
import test from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../client/src/visibility.js';

const NODES = [
  { id: 'r', ephemeral: false },
  { id: 'e1', ephemeral: true },
  { id: 'c', ephemeral: undefined },
  { id: 'e2', ephemeral: true },
];

test('treeVisibleNodes：默认隐藏临时节点，开关开=全保留', () => {
  const hidden = P.treeVisibleNodes(NODES, false);
  assert.deepEqual(hidden.map((n) => n.id), ['r', 'c']);
  const shown = P.treeVisibleNodes(NODES, true);
  assert.equal(shown.length, NODES.length);
  // 隐藏态不改动原数组（filter 新数组）
  assert.equal(NODES.length, 4);
});

test('treeEphCount：只数 ephemeral===true', () => {
  assert.equal(P.treeEphCount(NODES), 2);
  assert.equal(P.treeEphCount([]), 0);
  assert.equal(P.treeEphCount(null), 0);
  assert.equal(P.treeEphCount(undefined), 0);
});

test('treeVisibleNodes：空/缺失节点容错', () => {
  assert.deepEqual(P.treeVisibleNodes(null, false), []);
  assert.deepEqual(P.treeVisibleNodes([null, { id: 'x' }], false).map((n) => n && n.id), ['x']);
  // 隐藏态 null 与 ephemeral 皆滤（null 防画布渲染炸；ephemeral=true 的 x 隐藏态本就该滤掉）
  assert.deepEqual(P.treeVisibleNodes([null, { id: 'x', ephemeral: true }], false).map((n) => n && n.id), []);
});