// src/visibility.js — 临时节点可见性纯函数。
// 单测 test/tree-vis.test.mjs 直接 import 本模块。


    // [TREE-VIS-BEGIN] 临时节点可见性纯函数（默认隐藏+面板开关）。
    // 数据层不变：ephemeral 节点=盘上真源（reconcile/去重/删除全走盘），本函数纯展示过滤。
    function treeVisibleNodes(nodes, showEphemeral) {
      const list = Array.isArray(nodes) ? nodes : [];
      return showEphemeral ? list.slice() : list.filter((n) => n && n.ephemeral !== true);
    }
    function treeEphCount(nodes) {
      const list = Array.isArray(nodes) ? nodes : [];
      return list.filter((n) => n && n.ephemeral === true).length;
    }
    // [TREE-VIS-END]
export { treeVisibleNodes, treeEphCount };
