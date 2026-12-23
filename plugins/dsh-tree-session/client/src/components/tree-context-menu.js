// src/components/tree-context-menu.js — 节点右键菜单。

import { h, useState } from '../ui.js';
import { layoutKind } from '../layout.js';

    // ===== 节点右键菜单=====
    function TreeContextMenu(props) {
      const { menu, node, structure, confirmDel, menuRef, onClose, onOpen, onMutate, onGenTitle, onRemove, onCreate, onRename, onAskDel, onLink, onUnlink, onSetActive, onDelTree } = props;
      const [pick, setPick] = useState(false); // 关联卡片选择器态（菜单每次打开重挂载自动复位）
      const [treeAsk, setTreeAsk] = useState(false); // 删树菜单内二次确认态
      if (!node) return null;
      const kind = node.displayKind || layoutKind(node);
      const isRoot = kind === 'root';
      const isDel = confirmDel === node.id;
      const items = [];
      items.push(h('button', { type: 'button', key: 'open', onClick: () => { onClose(); onOpen(node.id); } }, '打开'));
      items.push(h('button', { type: 'button', key: 'active', onClick: () => { onClose(); onSetActive(node.id); } }, '设活跃'));
      items.push(h('button', { type: 'button', key: 'rename', onClick: () => onRename(node.id) }, '重命名'));
      if (!isRoot) items.push(h('button', { type: 'button', key: 'title', onClick: () => { onClose(); onGenTitle(node.id); } }, 'AI 标题'));
      items.push(h('button', { type: 'button', key: 'fav', onClick: () => { onClose(); onMutate(node.id, { isFavorite: !node.isFavorite }); } }, node.isFavorite ? '取消收藏' : '收藏'));
      // 手动 links：已链列「取消关联」+「关联卡片…」进选择器
      const linkedIds = (structure && structure.links && structure.links[node.id]) || [];
      // structure.nodes 是数组（treeStructure 形态）；旧 titleOf 按 id 下标 structure.nodes[id]
      // 恒 undefined→永远回落裸 ID。
      // 改 Map 按 id 查；选择器标签按便于 link 时分辨。
      const nodesArr = Array.isArray(structure && structure.nodes) ? structure.nodes : Object.values((structure && structure.nodes) || {});
      const byId = new Map(nodesArr.filter((n) => n && n.id).map((n) => [n.id, n]));
      const titleOf = (id) => {
        const n = byId.get(id);
        return ((n && n.title) || id).slice(0, 18);
      };
      const cardLabel = (id) => {
        const n = byId.get(id);
        const t = n && n.title;
        if (!t) return id;
        return t.slice(0, 8) + (t.length > 8 ? '…' : '') + ' ' + id;
      };
      if (linkedIds.length) {
        items.push(h('div', { key: 'sep-l', className: 'dsh-tree-menu-sep' }));
        for (const t of linkedIds) {
          items.push(h('button', { type: 'button', key: 'ul' + t, onClick: () => { onClose(); onUnlink(node.id, t); } }, '取消关联：' + titleOf(t)));
        }
      }
      items.push(h('button', { type: 'button', key: 'lk', onClick: () => setPick(true) }, '关联卡片…'));
      if (!isRoot) items.push(isDel
        ? h('button', { type: 'button', key: 'del', className: 'dsh-tree-danger', onClick: () => { onClose(); onRemove(node.id); } }, '确认删除（级联）')
        : h('button', { type: 'button', key: 'del', className: 'dsh-tree-danger', onClick: () => onAskDel(node.id) }, '删除…'));
      // 删树收敛根节点右键菜单（菜单内二次确认）。
      if (isRoot && typeof onDelTree === 'function') {
        items.push(treeAsk
          ? h('button', { type: 'button', key: 'deltree', className: 'dsh-tree-danger', onClick: () => { onClose(); onDelTree(); } }, '确认删树（级联）')
          : h('button', { type: 'button', key: 'deltree', className: 'dsh-tree-danger', onClick: () => setTreeAsk(true) }, '删树…'));
      }
      if (kind !== 'summary') {
        items.push(h('div', { key: 'sep', className: 'dsh-tree-menu-sep' }));
        items.push(h('button', { type: 'button', key: 'cc', onClick: () => onCreate(node.id, 'child') }, '创建子卡'));
        items.push(h('button', { type: 'button', key: 'cp', onClick: () => onCreate(node.id, 'parallel') }, '创建发散'));
        items.push(h('button', { type: 'button', key: 'cb', onClick: () => onCreate(node.id, 'branching') }, '创建分支'));
        items.push(h('button', { type: 'button', key: 'cs', onClick: () => onCreate(node.id, 'summary') }, '创建总结'));
      }
      if (pick) {
        const others = nodesArr.filter((n) => n && n.id !== node.id);
        return h('div', { className: 'dsh-tree-menu', ref: menuRef, style: { left: menu.x, top: menu.y, maxHeight: 320, overflowY: 'auto' } },
          h('button', { type: 'button', key: 'back', onClick: () => setPick(false) }, '← 返回'),
          ...others.map((n) => h('button', { type: 'button', key: 'lk' + n.id, onClick: () => { onClose(); onLink(node.id, n.id); } }, cardLabel(n.id))),
        );
      }
      return h('div', { className: 'dsh-tree-menu', ref: menuRef, style: { left: menu.x, top: menu.y } }, items);
    }
export { TreeContextMenu };
