// src/components/tree-canvas.js — 画布组件。

import { h, useRef } from '../ui.js';
import { LAYOUT, KIND_LABEL, nodeRadius, evenDashArray } from '../layout.js';

    // ===== 画布组件（navigator 形态；状态语言=矩阵签字版）=====
    function TreeCanvas(props) {
      const { layout, nodeById, currentNodeId, hoveredId, onHover, onOpen, onMenu, wrapRef, overlay } = props;
      const scrollRef = useRef(null);
      // 节点环高亮=桌面 eV 谱系集（treeLayout 计算返回 onPathIds）；优先级 current>hover>path>default
      const pathSet = new Set(layout.onPathIds || []);
      // svg 必须 display:block：inline 布局会在滚动容器里留 descender 行尾空隙→
      // scrollHeight 恒大于 clientHeight→「没溢出也出滚动条」+ 竖滚占宽触发 RO 反馈振荡出横滚
      const svg = h('svg', { width: layout.width, height: layout.height, viewBox: `0 0 ${layout.width} ${layout.height}`, style: { display: 'block', margin: '0 auto' } },
        h('defs', null,
          layout.lines.map((ln, i) => h('linearGradient', {
            key: 'g' + i, id: `tg-${i}`, gradientUnits: 'userSpaceOnUse',
            x1: ln.t.x1, y1: ln.t.y1, x2: ln.t.x2, y2: ln.t.y2,
          },
            // eA.d 同款渐变；onPath（桌面 eV 谱系）stop0=1+主色
            h('stop', { offset: '0', stopOpacity: ln.onPath ? 1 : 0.95, style: { stopColor: ln.onPath ? 'var(--dsw-alias-label-primary, #ececf9)' : 'var(--dsw-alias-label-tertiary, #8f8f98)' } }),
            h('stop', { offset: '1', stopOpacity: 0.15, style: { stopColor: ln.onPath ? 'var(--dsw-alias-label-primary, #ececf9)' : 'var(--dsw-alias-label-tertiary, #8f8f98)' } }),
          )),
          layout.nodes.filter((n) => n.kind === 'fork').map((n) => h('mask', { key: 'm' + n.id, id: `tm-${n.id}` },
            h('rect', { x: n.x - 30, y: n.y - 30, width: 60, height: 60, fill: '#fff' }),
            h('line', { x1: n.x, y1: n.y - nodeRadius('fork') - 3, x2: n.x, y2: n.y + nodeRadius('fork') + 3, stroke: '#000', strokeWidth: 2.5, strokeLinecap: 'round' }),
          )),
        ),
        layout.lines.map((ln, i) => h('path', {
          key: 'l' + i, d: ln.d, fill: 'none', stroke: `url(#tg-${i})`,
          strokeWidth: ln.onPath ? 3 : 1.5,
          style: ln.onPath ? { filter: 'drop-shadow(0 0 5px var(--dsh-tree-ink-50))' } : undefined,
        })),
        layout.nodes.map((ln) => {
          const sn = nodeById.get(ln.id) || {};
          const r = nodeRadius(ln.kind);
          const cur = ln.id === currentNodeId;
          const hov = ln.id === hoveredId;
          const unread = !!sn.isUnread && !cur;
          const title = sn.title || ln.id;
          const onPathN = !cur && !hov && pathSet.has(ln.id);
          //  临时卡幽灵态：虚线环+降透明（可见可删；非当前/悬停时最淡）。
          const eph = sn.ephemeral === true;
          // 浅色主题：环/连线/字形原为深色专属的近白 rgba(236,236,249,*)；改走 body 上定义的
          // --dsh-tree-ink-*（= DSH label-primary 的透明度阶梯：深色近白、浅色近黑）+ 业务蓝 accent。
          const ringColor = cur ? 'var(--dsw-alias-label-primary)' : hov ? 'var(--dsh-tree-accent)' : eph ? 'var(--dsh-tree-ink-35)' : onPathN ? 'var(--dsh-tree-ink-90)' : (ln.kind === 'root' || ln.kind === 'divergent') ? 'var(--dsh-tree-ink-80)' : 'var(--dsh-tree-ink-55)';
          const ringW = (hov || onPathN) ? 3 : 2;
          const glow = cur ? 'drop-shadow(0 0 5px var(--dsh-tree-accent-85))' : hov ? 'drop-shadow(0 0 4px var(--dsh-tree-accent-55))' : onPathN ? 'drop-shadow(0 0 5px var(--dsh-tree-ink-50))' : null;
          const inner = [];
          // 命中内盘：整圆盘可点/可悬停（仅外框判定会致内部点不到）。
          inner.push(h('circle', { key: 'hit', cx: ln.x, cy: ln.y, r: r + 2, fill: 'transparent', pointerEvents: 'all' }));
          if (ln.kind === 'root') inner.push(h('circle', { key: 'o', cx: ln.x, cy: ln.y, r: LAYOUT.OUTER_ROOT, fill: 'none', stroke: 'var(--dsh-tree-ink-40)', strokeWidth: 1 }));
          const core = [];
          // 源码遮罩画法：节点圆 fill=bg 色遮环内线段，rel 边圆心到圆心画
          core.push(h('circle', { key: 'f0', cx: ln.x, cy: ln.y, r, fill: 'var(--dsw-alias-bg-layer-1, #17171a)' }));
          if (cur) core.push(h('circle', { key: 'f', cx: ln.x, cy: ln.y, r: r - 2.2, fill: 'var(--dsw-alias-label-primary)' }));
          const ringEl = h('circle', {
            key: 'r', cx: ln.x, cy: ln.y, r, fill: 'none', stroke: ringColor, strokeWidth: ringW,
            // 等分虚线环：divergent=3:3.5 比、ephemeral=2:3 比，按周长整数节数等分反推。
            strokeDasharray: eph ? evenDashArray(r, 2, 3) : ln.kind === 'divergent' ? evenDashArray(r, 3, 3.5) : undefined,
          });
          core.push(ln.kind === 'fork' ? h('g', { key: 'rg', mask: `url(#tm-${ln.id})` }, ringEl) : ringEl);
          if (glow) inner.push(h('g', { key: 'gw', style: { filter: glow } }, core));
          else inner.push(...core);
          // Σ 总结字形=手绘圆角路径；
          // 墨迹尺寸忠实复刻现状 serif 15px 实测 w10×h11：几何 w8.5×h9.5 + sw1.5 圆头外扩；
          // 位置真居中；悬浮 Σ 随环变蓝
          if (ln.kind === 'summary') inner.push(h('path', {
            key: 's', d: 'M 4.25 -4.75 L -4.25 -4.75 L 0.6 0 L -4.25 4.75 L 4.25 4.75',
            transform: `translate(${ln.x},${ln.y})`,
            fill: 'none', stroke: cur ? 'var(--dsw-alias-bg-layer-1, #17171a)' : hov ? 'var(--dsh-tree-accent)' : 'var(--dsh-tree-ink-75)', strokeWidth: 1.5,
            strokeLinecap: 'round', strokeLinejoin: 'round',
          }));
          if (unread) {
            const d = (r + 6) / Math.SQRT2;
            inner.push(h('circle', { key: 'h', cx: ln.x + d, cy: ln.y - d, r: 3.6, style: { fill: 'var(--dsw-alias-bg-layer-1, #17171a)' } }));
            inner.push(h('circle', { key: 'b', cx: ln.x + d, cy: ln.y - d, r: 2.4, fill: 'var(--dsh-tree-accent)', style: { filter: 'drop-shadow(0 0 2.5px var(--dsh-tree-accent-70))' } }));
          }
          if (sn.isFavorite) {
            // 收藏=黄点：与未读徽章同款
            const d = (r + 6) / Math.SQRT2;
            inner.push(h('circle', { key: 'fav', cx: ln.x - d, cy: ln.y - d, r: 2.4, fill: 'var(--dsh-tree-favorite)', style: { filter: 'drop-shadow(0 0 2.5px var(--dsh-tree-fav-60))' } }));
          }
          return h('g', {
            key: ln.id,
            className: 'dsh-tree-node',
            role: 'button',
            tabIndex: 0,
            'aria-label': `${KIND_LABEL[ln.kind] || ln.kind}：${title}${eph ? '（临时卡）' : ''}${sn.isUnread ? '（未读）' : ''}${cur ? '（当前）' : ''}`,
            onClick: () => onOpen(ln.id),
            onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(ln.id); } },
            onContextMenu: (e) => {
              e.preventDefault(); e.stopPropagation();
              const wr = wrapRef && wrapRef.current ? wrapRef.current.getBoundingClientRect() : null;
              onMenu(ln.id, e.clientX, e.clientY); // fixed 坐标=视口系
            },
            onMouseEnter: () => onHover(ln.id),
            onMouseLeave: () => onHover(null),
            // 键盘焦点等价（a11y  parity）：聚焦也出悬停详情卡——「悬浮才显示详细信息」
            // 的键盘通路（合成 hover 不进本面板 React 面，CUA 自验走焦点路径）。
            onFocus: () => onHover(ln.id),
            onBlur: () => onHover(null),
          }, inner);
        }),
      );
      // svgbox：svg+悬浮层（悬停卡/重命名卡）共用同一坐标原框（宽=layout.width、margin auto 水平居中）。
      // 旧路悬停卡坐标=svg 空间，但 containing block=滚动 wrap（svg 的 margin auto 居中偏移没算进去）
      // → 悬浮卡整体左偏 (容器宽-svg 宽)/2 = 「位置怪/漂移」（用户截图实证）；宽度夹持见 hovercard CSS。
      return h('div', { className: 'dsh-tree-canvas', ref: scrollRef },
        h('div', {
          className: 'dsh-tree-svgbox',
          style: { position: 'relative', width: layout.width, height: layout.height, margin: '0 auto' },
        }, svg, overlay));
    }
export { TreeCanvas };
