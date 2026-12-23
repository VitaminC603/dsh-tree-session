// src/layout.js — 树画布布局纯函数。
// 纯函数、零 DOM/React 依赖；单测 test/client-layout.test.mjs 直接 import 本模块。


    // ===== 树画布布局=====
    // 分层 + 切边/排序：
    //   分层：根过滤器=BFS 起点；rel（parallel/branching）继承源层；summary 过根过滤器→0 层；
    //   层内排序=分支族(0)→普通节点(1, structure.order)→发散族(2)→总结族(3)
    //   （分支族在源前、发散族在源后）；
    //   vertical 布局：层=y 行（根在最底，层距 LEVEL_GAP），层内 x 居中（X_GAP）；
    //   连线切边：端点=环外缘(r+strokeW/2)再退 LINE_GAP，绝不画进环内/圆心。
    // [LAYOUT-BEGIN]
    const LAYOUT = {
      // 层距/行距/半径视觉规格（vertical z=14、root=1.2×z=16.8、
      // 行距 36.25、层距 80、svgWidth=最宽行+225）
      LEVEL_GAP: 80, X_GAP: 36.25, PAD: 18, LINE_GAP: 2, STROKE: 2,
      R: { root: 16.8, child: 14, fork: 14, divergent: 14, summary: 14 },
      OUTER_ROOT: 20.3,
    };
    const KIND_LABEL = { root: '根', child: '子卡', fork: '分叉', divergent: '发散', summary: '总结' };
    function layoutKind(n) {
      if (!n) return 'root';
      if (n.summarySourceId) return 'summary';
      if (n.branchingSourceId) return 'fork';
      if (n.parallelSourceId) return 'divergent';
      if (n.parentId) return 'child';
      return 'root';
    }
    // summary 半径=0.75×base（vertical base=14→10.5）
    function nodeRadius(kind) { return kind === 'summary' ? LAYOUT.R.child * 0.75 : (LAYOUT.R[kind] || LAYOUT.R.child); }
    // 等分虚线环：dash pattern 必须除尽周长，否则收尾节在圆起点（3 点钟=最右）被截断露缝
    //（用户截图实证）。按期望比例 (dash, gap) 以整数节数 n=round(C/p) 等分反推：seg=C/n、seg 按比例
    // 分 dash/gap → 周长整 n 节、每节等长等距、零缝；比例观感保持（2:3 / 3:3.5）。
    function evenDashArray(r, dash, gap) {
      const C = 2 * Math.PI * r;
      const p = dash + gap;
      const n = Math.max(1, Math.round(C / p));
      const seg = C / n;
      const d = (seg * dash) / p;
      return `${d.toFixed(2)} ${(seg - d).toFixed(2)}`;
    }
    // 路径几何（uG/uV/uY/uX/uW，vertical 单模式）：
    // uX=flow/stem 路径带 summary 障碍圈绕障（waypoint 插入+clearance 混合 C=(7-clear)/3）
    const uGX = (p, q) => ({ u: (p.u + q.u) / 2, v: (p.v + q.v) / 2 });
    const uVX = (r0, a0, i0, o0, t) => {
      const i = 1 - t, o = i * i * i, l = 3 * i * i * t, s = 3 * i * t * t, c = t * t * t;
      return { u: o * r0.u + l * a0.u + s * i0.u + c * o0.u, v: o * r0.v + l * a0.v + s * i0.v + c * o0.v };
    };
    const uYX = (pts, obs) => {
      let n = Infinity;
      for (const [r0, a0, i0, o0] of [[pts[0], pts[1], pts[2], pts[3]], [pts[3], pts[4], pts[5], pts[6]]]) {
        for (let e = 1; e < 16; e++) {
          const l = uVX(r0, a0, i0, o0, e / 16);
          for (const ob of obs) n = Math.min(n, Math.hypot(l.u - ob.u, l.v - ob.v) - ob.r);
        }
      }
      return n;
    };
    const uXX = (src, tgt, rSrc, rTgt, obstacles) => {
      const o = LAYOUT.LEVEL_GAP / 2;
      const sv = (e) => ({ u: e.x, v: src.y - e.y });
      const cv = (e) => ({ x: e.u, y: src.y - e.v });
      const d = sv(src), u = sv(tgt);
      const m = { u: d.u, v: rSrc }, p = { u: u.u, v: u.v - rTgt };
      const h = { u: d.u, v: o }, f = { u: u.u, v: u.v - o };
      const g = uGX(m, h), v = uGX(h, f), x = uGX(f, p);
      const b = uGX(g, v), y = uGX(v, x);
      const pts = [m, g, b, uGX(b, y), y, x, p];
      const w = (e) => {
        const [t0, t1, t2, t3, t4, t5, t6] = e.map(cv);
        return { start: t0, a1: t1, a2: t2, mid: t3, b1: t4, b2: t5, end: t6 };
      };
      const k = 3 * LAYOUT.X_GAP;
      const j = Math.min(d.u, u.u) - k, N = Math.max(d.u, u.u) + k;
      const S = [];
      for (const e of obstacles) {
        const q = sv(e);
        q.u > j && q.u < N && q.v > m.v - e.r - 7 && q.v < p.v + e.r + 7 && S.push({ ...q, r: e.r });
      }
      if (S.length === 0) return w(pts);
      const C = Math.min(1, Math.max(0, (7 - uYX(pts, S)) / 3));
      if (C <= 0) return w(pts);
      const M = u.v - o;
      const I = [];
      S.forEach((e) => {
        const t0 = e.r + 4, n0 = e.v - M;
        if (Math.abs(n0) < t0) { const r0 = Math.sqrt(t0 * t0 - n0 * n0); I.push([e.u - r0, e.u + r0]); }
      });
      I.sort((e0, e1) => e0[0] - e1[0]);
      const E = [];
      I.forEach(([t0, n0]) => {
        const last = E[E.length - 1];
        last && t0 <= last[1] ? last[1] = Math.max(last[1], n0) : E.push([t0, n0]);
      });
      const T = m.v + (M - m.v) * 0.35, L = p.v - (p.v - M) * 0.35;
      const P = (e) => [m, { u: m.u, v: T }, { u: e, v: m.v }, { u: e, v: M }, { u: e, v: p.v }, { u: p.u, v: L }, p];
      const A = (d.u + u.u) / 2;
      let z = null;
      for (let e = 0; e <= E.length; e++) {
        const t0 = e > 0 ? E[e - 1][1] : -Infinity, n0 = e < E.length ? E[e][0] : Infinity;
        let r0 = t0 + 3, a0 = n0 - 3;
        r0 > a0 && (r0 = a0 = (t0 + n0) / 2);
        const i0 = Math.min(a0, Math.max(r0, A));
        const o0 = P(i0), l0 = uYX(o0, S), s0 = l0 >= 4;
        const c0 = s0 ? Math.abs(i0 - A) : -l0, d0 = Math.abs(i0 - u.u);
        (!z || (s0 && !z.clear) || (s0 === z.clear && (c0 < z.score - 0.5 || (Math.abs(c0 - z.score) <= 0.5 && d0 < z.tie)))) && (z = { curve: o0, clear: s0, score: c0, tie: d0 });
      }
      const R = z.curve;
      return w(pts.map((e, idx) => ({ u: e.u + (R[idx].u - e.u) * C, v: e.v + (R[idx].v - e.v) * C })));
    };
    const uWW = (e) => `M ${e.start.x} ${e.start.y} C ${e.a1.x} ${e.a1.y} ${e.a2.x} ${e.a2.y} ${e.mid.x} ${e.mid.y} C ${e.b1.x} ${e.b1.y} ${e.b2.x} ${e.b2.y} ${e.end.x} ${e.end.y}`;
    // 收藏/未读徽章与悬停卡性质行共用（displayKind→画布 kind 归一化）
    function kindOfDisplay(n) {
      const k = n && n.displayKind;
      return k === 'branching' ? 'fork' : k === 'parallel' ? 'divergent' : (k || layoutKind(n));
    }
    function treeLayout(structure, paneWidth, currentId, paneHeight) {
      // 临时卡（ephemeral）进画布=虚线幽灵节点（可见可删）——可见性优先：
      // 临时态用虚线+降透明表达，删除走 delete-node 既有路径。
      const nodes = (structure && Array.isArray(structure.nodes)) ? structure.nodes.filter((n) => !!n) : [];
      if (!nodes.length) return { nodes: [], lines: [], width: 0, height: 0, levels: [] };
      const byId = new Map(nodes.map((n) => [n.id, n]));
      // 归一化：store displayKind（branching/parallel）≠ 画布 kind（fork/divergent）——
      // 不映射会让 rank 排序/半径/笔划切/虚线全部落 fallback。
      const kindOf = (n) => {
        const k = n.displayKind || layoutKind(n);
        return k === 'branching' ? 'fork' : k === 'parallel' ? 'divergent' : k;
      };
      const relSource = (n) => n.summarySourceId || n.branchingSourceId || n.parallelSourceId || null;
      // 分层：
      //   根过滤器=!parentId&&!parallelSourceId&&!branchingSourceId（**summary 也过根过滤器→0 层**）；
      //   子卡=父+1（循环展开）；rel（parallel/branching）继承源层；
      //   rel 之子卡靠循环展开（拆分丢递归=底行混排根因）；孤儿兜底 0。
      const levelOf = new Map();
      for (const n of nodes) {
        if (!n.parentId && !n.parallelSourceId && !n.branchingSourceId) levelOf.set(n.id, 0);
      }
      let changed = true;
      let guard = 0;
      while (changed && guard++ < 64) {
        changed = false;
        for (const n of nodes) {
          if (levelOf.has(n.id)) continue;
          if (n.parentId && levelOf.has(n.parentId)) { levelOf.set(n.id, levelOf.get(n.parentId) + 1); changed = true; continue; }
          const relSrc = (n.parallelSourceId || n.branchingSourceId) && byId.get(n.parallelSourceId || n.branchingSourceId);
          if (relSrc && levelOf.has(relSrc.id)) { levelOf.set(n.id, levelOf.get(relSrc.id)); changed = true; }
        }
      }
      for (const n of nodes) if (!levelOf.has(n.id)) levelOf.set(n.id, 0); // 孤儿兜底
      const levels = [];
      const summaryNodes = [];
      for (const n of nodes) {
        // summary 不占行（summaryOf 中点槽专 placement，行距预留带）
        if (n.summarySourceId) { summaryNodes.push(n); continue; }
        const L = levelOf.get(n.id);
        (levels[L] = levels[L] || []).push(n);
      }
      // 层内序=递归族序（非创建序）：rank+orderIdx 创建序会使连续 fork 与源不相邻→假弦弧；
      // branching 族递归最深层在前置源前、parallel 族后置、源在行内的 rel 摘出展开、未访问者（summary 等）尾随
      const rowOrder = (arr) => {
        const ids = new Set(arr.map((n) => n.id));
        const relSrcOf = (n) => n.parallelSourceId || n.branchingSourceId || null;
        const top = arr.filter((n) => { const s = relSrcOf(n); return !(s && ids.has(s)); });
        const seen = new Set();
        const out = [];
        const dfs = (n) => {
          if (seen.has(n.id)) return;
          seen.add(n.id);
          const b = arr.filter((x) => x.branchingSourceId === n.id).sort((a, c) => String(a.id).localeCompare(String(c.id)));
          const p = arr.filter((x) => x.parallelSourceId === n.id).sort((a, c) => String(c.id).localeCompare(String(a.id)));
          b.forEach(dfs);
          out.push(n);
          p.forEach(dfs);
        };
        top.forEach(dfs);
        arr.forEach((n) => { if (!seen.has(n.id)) { seen.add(n.id); out.push(n); } });
        return out;
      };
      levels.forEach((arr, L) => {
        // 行>0 先按父节点在上一行的 index 排序（父子行内对齐）再 u() 展开
        if (L > 0) {
          const prevIdx = new Map(((levels[L - 1] || [])).map((n, i) => [n.id, i]));
          arr.sort((x, y) => {
            const xi = x.parentId ? prevIdx.get(x.parentId) : undefined;
            const yi = y.parentId ? prevIdx.get(y.parentId) : undefined;
            return (xi !== undefined ? xi : Number.MAX_SAFE_INTEGER) - (yi !== undefined ? yi : Number.MAX_SAFE_INTEGER);
          });
        }
        const o = rowOrder(arr); arr.length = 0; arr.push(...o);
      });
      // 坐标：
      //   横向：行距压缩到容器宽以内（永不横向滚动），每行在容器宽内居中；
      //   纵向：根在最底；svgHeight=(层数-1)*80+N，y=g-(80*L+N/2)。
      const PH = paneHeight || 0;
      const maxLevel = levels.length - 1;
      const maxRow = Math.max(1, ...levels.map((arr) => arr.length));
      // 几何：svgWidth=最宽行间距+225 固定（与 paneW 无关），行在其内居中；
      // svgHeight=(maxLevel)*80+N，y=g-(80*L+N/2)：根近底、单层居中、纵向溢出走拖拽/滚动
      const gap = LAYOUT.X_GAP;
      const height = maxLevel * LAYOUT.LEVEL_GAP + (PH > 0 ? PH : 0);
      const width = (maxRow - 1) * gap + 225;
      const pos = new Map();
      // 几何 y=g-(80t+f)，g=maxLevel*80+2f、f=N/2 → y=maxLevel*80+f-80t；
      // 若误把 f 当成 height/2（height-(80t+height/2)）→ 行整体上移 maxLevel*40，深链顶层 y 负=出 svg 顶不可点
      const fY = (height - maxLevel * LAYOUT.LEVEL_GAP) / 2;
      levels.forEach((arr, L) => {
        const y = height - fY - L * LAYOUT.LEVEL_GAP;
        const start = (width - (arr.length - 1) * gap) / 2;
        arr.forEach((n, i) => pos.set(n.id, { x: start + i * gap, y }));
      });
      // summary 中点槽（summaryOf.forEach → vertical (source.x, source.y+layerHeight/2)）：
      // 坐在行距预留带正中=「被总结卡片下方的预留较大行间空间」；不占行、不参与行距/居中
      for (const s of summaryNodes) {
        const sp = pos.get(s.summarySourceId);
        if (sp) pos.set(s.id, { x: sp.x, y: sp.y + LAYOUT.LEVEL_GAP / 2 });
      }
      // 障碍圈表 nV：summary 位置圆=连线避障障碍
      const nvObs = [];
      for (const s of summaryNodes) {
        const sp = pos.get(s.id);
        if (sp) nvObs.push({ x: sp.x, y: sp.y, r: nodeRadius('summary') });
      }
      // 高亮集=谱系：
      // current=summary 卡→源+源的 summary+源全部后代（child/branch/parallel 递归）；
      // 否则沿 sourceOf 链上溯到根：child/branch 续爬，parallel 加源后停
      const pathSet = new Set();
      if (currentId) {
        const cur = byId.get(currentId);
        if (cur) {
          const src = cur.summarySourceId ? byId.get(cur.summarySourceId) : null;
          if (src) {
            pathSet.add(cur.id);
            const walk = (x) => {
              if (!x || pathSet.has(x.id)) return;
              pathSet.add(x.id);
              for (const s of nodes) if (s.summarySourceId === x.id) pathSet.add(s.id);
              for (const m of nodes) if (m.parentId === x.id || m.branchingSourceId === x.id || m.parallelSourceId === x.id) walk(m);
            };
            walk(src);
          } else {
            let t = cur;
            while (t && !pathSet.has(t.id)) {
              pathSet.add(t.id);
              if (t.parallelSourceId) { const s = byId.get(t.parallelSourceId); if (s) pathSet.add(s.id); break; }
              const nxt = t.parentId || t.branchingSourceId;
              t = nxt ? byId.get(nxt) : null;
            }
          }
        }
      }
      // 连线规则集：
      //   ① 父→子（childrenByParent）=三次贝塞尔，控制点源/目标 y 各退半层距；
      //   ② rel（parallel/branching）同层=层内序相邻→直线 L、不相邻→75° 弦弧 A（半径=弦/(2·sin75°)）；
      //   ③ rel-from-root（跨行，根独占决定产物）=贝塞尔兜底（跨行 rel 不跳过——节点不悬空）；
      //   ④ summary 不画关系线；
      //   ⑤ 切边=沿方向退到环半径（eR 边点=中心±radius）。
      // 连线点亮整体移除：边无 onPath 样式，
      // 渐变/线宽统一；节点环路径高亮保留（eT tree-path 语义，源忠实）。
      const SIN75 = 0.9659258262890683;
      const lvlIdx = new Map();
      levels.forEach((arr, L) => arr.forEach((n, i) => lvlIdx.set(n.id, i)));
      const edge = (pf, pt, kf, kt) => {
        const dx = pt.x - pf.x, dy = pt.y - pf.y;
        const d = Math.hypot(dx, dy) || 1;
        const ux = dx / d, uy = dy / d;
        const rf = nodeRadius(kf), rt = nodeRadius(kt);
        return { x1: pf.x + ux * rf, y1: pf.y + uy * rf, x2: pt.x - ux * rt, y2: pt.y - uy * rt };
      };
      const lines = [];
      // summary↔source 连线=stem 切边直线（弦向切边 o/l 修剪、d<=o+l 跳过、isOnPath eV）
      for (const s of summaryNodes) {
        const src = byId.get(s.summarySourceId);
        const a = src && pos.get(src.id), b = pos.get(s.id);
        if (!a || !b) continue;
        const ro = nodeRadius(kindOf(src)), rl = nodeRadius('summary');
        const dx = b.x - a.x, dy = b.y - a.y, dd = Math.hypot(dx, dy);
        if (dd <= ro + rl) continue;
        const ux = dx / dd, uy = dy / dd;
        const st = { x1: a.x + ux * ro, y1: a.y + uy * ro, x2: b.x - ux * rl, y2: b.y - uy * rl };
        lines.push({
          type: 'stem', from: src.id, to: s.id, t: st,
          onPath: pathSet.has(src.id) && pathSet.has(s.id),
          d: `M ${st.x1} ${st.y1} L ${st.x2} ${st.y2}`,
        });
      }
      for (const n of nodes) {
        const kind = kindOf(n);
        if (kind === 'summary') continue; // ④ eR 不画 summary 关系线
        const rel = n.parallelSourceId || n.branchingSourceId || null;
        const fromId = (rel && byId.has(rel)) ? rel : (n.parentId && byId.has(n.parentId) ? n.parentId : null);
        if (!fromId) continue;
        const a = pos.get(fromId), b = pos.get(n.id);
        if (!a || !b) continue;
        const kf = kindOf(byId.get(fromId)), kt = kind;
        const t = edge(a, b, kf, kt);
        const sameRow = Math.abs(a.y - b.y) < 1;
        if (rel && sameRow) {
          const oi = lvlIdx.get(fromId), ci = lvlIdx.get(n.id);
          const adjacent = oi !== undefined && ci !== undefined && Math.abs(oi - ci) === 1;
          if (adjacent) {
            // 画法（M u h L m p）：rel 直线=圆心到圆心，环内线段靠节点圆 fill=bg 遮罩
            lines.push({ type: 'rel-line', from: fromId, to: n.id, t, onPath: pathSet.has(fromId) && pathSet.has(n.id), d: `M ${a.x} ${a.y} L ${b.x} ${b.y}` });
          } else {
            const chord = Math.hypot(b.x - a.x, b.y - a.y);
            if (chord > 0) {
              // 画法（+ 避障 cap）：默认鼓出=弦·u$；
              // 障碍圈（summary）在弦区间内且鼓出侧时 cap 到 per-r-4，cap 后 sagitta 公式重算半径
              const us = (1 - Math.cos(75 * Math.PI / 180)) / (2 * Math.sin(75 * Math.PI / 180));
              const ro = nodeRadius(kf), rl = nodeRadius(kt);
              const kx = (b.x - a.x) / chord, ky = (b.y - a.y) / chord;
              let r = chord * us;
              for (const o of nvObs) {
                const proj = (o.x - a.x) * kx + (o.y - a.y) * ky;
                const per = o.y - a.y; // vertical 鼓出侧=下（t=(0,1)）
                proj > ro && proj < chord - rl && per > 0 && (r = Math.min(r, per - o.r - 4));
              }
              let e = chord / (2 * SIN75);
              if (r < chord * us) e = (chord * chord / 4 + Math.max(r, 1) * Math.max(r, 1)) / (2 * Math.max(r, 1));
              // sweep=(vertical&&m>u)?0:1（同层恒 1）
              const sweep = b.y > a.y ? 0 : 1;
              lines.push({ type: 'rel-arc', from: fromId, to: n.id, t, onPath: pathSet.has(fromId) && pathSet.has(n.id), d: `M ${a.x} ${a.y} A ${e} ${e} 0 0 ${sweep} ${b.x} ${b.y}` });
            }
          }
        } else if (rel) {
          // 跨行 rel=Q 垂直鼓出（i=min(40,max(12,.22*弦))，控制点=mid+perp*i），圆心到圆心
          const chord = Math.hypot(b.x - a.x, b.y - a.y);
          if (chord > 0) {
            const qi = Math.min(40, Math.max(12, 0.22 * chord));
            const cx = (a.x + b.x) / 2 - ((b.y - a.y) / chord) * qi;
            const cy = (a.y + b.y) / 2 + ((b.x - a.x) / chord) * qi;
            lines.push({ type: 'rel-arc', from: fromId, to: n.id, t, onPath: pathSet.has(fromId) && pathSet.has(n.id), d: `M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}` });
          }
        } else {
          // flow 边连接点=垂直切边
          // （c/u/h/m 轴对齐修剪：起点 (源x, 源y−r)、终点 (靶x, 靶y+r)，切线垂直），控制点固定半层距
          // （_/2=layerHeight/2）；斜向单位向量切边会使子卡水平偏移时曲线斜出斜入=连接位置不对劲（避用）
          const rf = nodeRadius(kf), rt = nodeRadius(kt);
          const tf = { x1: a.x, y1: a.y - rf, x2: b.x, y2: b.y + rt };
          // flow 路径=uX（summary 障碍绕障 waypoint+clearance 混合）
          const uXr = uXX(a, b, rf, rt, nvObs);
          lines.push({
            type: 'flow', from: fromId, to: n.id, t: tf,
            onPath: pathSet.has(fromId) && pathSet.has(n.id),
            d: uWW(uXr),
          });
        }
      }
      return {
        nodes: nodes.map((n) => ({ id: n.id, kind: kindOf(n), x: pos.get(n.id).x, y: pos.get(n.id).y })),
        onPathIds: pathSet,
        lines, width, height, levels: levels.map((arr) => arr.map((n) => n.id)),
      };
    }
    // 视口定位：y=整棵树在画布视口垂直居中；x=仍跟随当前节点水平居中。
    // 旧口径=当前节点 x,y 都居中：深树里当前节点（尤以根为甚）贴视口中心，树的另一半被顶出视口；
    // 现口径=纵向滚到「布局内容正中」——树在内容里上下留白相等（layout.height = paneH + 层数跨度），
    // 视口顶 scrollTop = layout.height/2 - viewH/2 → 整棵树上下对称居中（比视口高时上下各裁一半，可拖动）。
    // x 仍按当前节点居中；无当前节点时退化为内容水平居中。返回值已按可滚动范围夹紧（与浏览器 scrollTo 同边界）。
    function treeViewportTarget(layout, currentNodeId, viewW, viewH) {
      const vw = Math.max(0, Number(viewW) || 0);
      const vh = Math.max(0, Number(viewH) || 0);
      const sw = Math.max((layout && layout.width) || 0, vw);
      const sh = Math.max((layout && layout.height) || 0, vh);
      const nodes = (layout && layout.nodes) || [];
      const n = currentNodeId ? nodes.find((x) => x.id === currentNodeId) : null;
      const rawLeft = n ? n.x - vw / 2 : (sw - vw) / 2;
      const rawTop = (layout && layout.height ? layout.height : sh) / 2 - vh / 2;
      return {
        left: Math.max(0, Math.min(sw - vw, rawLeft)),
        top: Math.max(0, Math.min(sh - vh, rawTop)),
      };
    }
    // [LAYOUT-END]
export { LAYOUT, KIND_LABEL, layoutKind, nodeRadius, evenDashArray, kindOfDisplay, treeLayout, treeViewportTarget };
