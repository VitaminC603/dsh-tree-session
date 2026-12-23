// src/icons.js — 入口图标 + 行内操作按钮。
// 终版规格几何；TREE_ICON_INNER（innerHTML 版）供 dsh-adapter 行标记共用同源几何。

import { h } from './ui.js';

    // 悬停卡紧凑语义行：
    // 只留 标题 + 性质/源 turn 一行 + 状态 glyphs 一行（有才显示）；谱系路径删除。
    // ===== 入口图标（侧栏面板头 / 右栏 tab chip / 左栏行标记共用）=====
    // 终版规格：根实心盘 (11.2,18.3) r4.0、
    // 扇形三环 r2.9 @(4.6,9.9)/(11.6,4.6)/(19.2,8.4)、曲线边 bow -1.2/+0.7/+1.2；
    // 连实=线端点藏根盘缘内 0.2 / 子环中心线（无切边 gap）。概念图纯白，落地 stroke/fill 走 currentColor。
    const TREE_ICON_GEO = {
      root: { x: 11.2, y: 18.3, r: 4.0 },
      kids: [
        { x: 4.6, y: 9.9, r: 2.9 },
        { x: 11.6, y: 4.6, r: 2.9 },
        { x: 19.2, y: 8.4, r: 2.9 },
      ],
      bows: [-1.2, 0.7, 1.2],
    };
    // 连实曲线边 path：控制点=弦中点+垂线*bow（与概念渲染 gen-icon-final.mjs 同公式）。
    function treeIconEdgeD(a, b, bow) {
      const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy);
      const ux = dx / L, uy = dy / L;
      const x1 = a.x + ux * (a.r - 0.2), y1 = a.y + uy * (a.r - 0.2);
      const x2 = b.x - ux * b.r, y2 = b.y - uy * b.r;
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      const ex = x2 - x1, ey = y2 - y1, eL = Math.hypot(ex, ey);
      const px = -ey / eL, py = ex / eL;
      const q = (n) => Number(n).toFixed(2);
      return `M${q(x1)} ${q(y1)} Q${q(mx + px * bow)} ${q(my + py * bow)} ${q(x2)} ${q(y2)}`;
    }
    const TREE_ICON_EDGES = TREE_ICON_GEO.kids.map((k, i) => treeIconEdgeD(TREE_ICON_GEO.root, k, TREE_ICON_GEO.bows[i]));
    // innerHTML 版（行标记 / 模式 chip 注入共用同源几何）：stroke/fill = currentColor。
    const TREE_ICON_INNER =
      `<circle cx="${TREE_ICON_GEO.root.x}" cy="${TREE_ICON_GEO.root.y}" r="${TREE_ICON_GEO.root.r}" fill="currentColor"/>`
      + TREE_ICON_EDGES.map((d) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.5"/>`).join('')
      + TREE_ICON_GEO.kids.map((k) => `<circle cx="${k.x}" cy="${k.y}" r="${k.r}" fill="none" stroke="currentColor" stroke-width="1.6"/>`).join('');
    function TreeIcon() {
      return h('svg', {
        width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        ...TREE_ICON_EDGES.map((d, i) => h('path', { key: 'e' + i, d, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5 })),
        h('circle', { key: 'root', cx: TREE_ICON_GEO.root.x, cy: TREE_ICON_GEO.root.y, r: TREE_ICON_GEO.root.r, fill: 'currentColor' }),
        ...TREE_ICON_GEO.kids.map((k, i) => h('circle', { key: 'k' + i, cx: k.x, cy: k.y, r: k.r, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 })),
      );
    }

    // ===== 操作按钮（行内小按钮）=====
    function ActionBtn(props) {
      return h('button', {
        type: 'button',
        title: props.title,
        className: 'dsh-tree-act',
        disabled: props.disabled,
        onClick: (e) => { e.stopPropagation(); props.onClick(); },
      }, props.label);
    }
export { TREE_ICON_GEO, TREE_ICON_EDGES, TREE_ICON_INNER, TreeIcon, ActionBtn };
