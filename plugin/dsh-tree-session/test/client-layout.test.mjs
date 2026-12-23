// 树画布布局纯函数单测（直接导入 client/src/layout.js 源码模块；纯函数、node 可直接 import）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { treeLayout, layoutKind, nodeRadius, LAYOUT, evenDashArray, treeViewportTarget } from '../client/src/layout.js';

const node = (id, extra = {}) => Object.assign({ id, title: 't-' + id, displayKind: undefined }, extra);
const struct = (nodes, order) => ({ nodes, order: order || nodes.map((n) => n.id), root: (nodes[0] && nodes[0].id) || null });

test('evenDashArray：dash pattern 除尽周长——整节等长等距、比例保持', () => {
  for (const r of [8, 10.5, 13, 16.5]) {
    for (const [dash, gap] of [[2, 3], [3, 3.5]]) {
      const parts = evenDashArray(r, dash, gap).split(' ').map(Number);
      assert.equal(parts.length, 2);
      assert.ok(parts[0] > 0 && parts[1] > 0, 'dash/gap 正');
      const C = 2 * Math.PI * r;
      const p = parts[0] + parts[1];
      const n = Math.round(C / p);
      // 周长被整数节等分（收尾节不截断=零缝）：n*p ≈ C（toFixed 舍入容差内）
      assert.ok(Math.abs(n * p - C) <= 0.01 * n + 0.1, `周长未除尽 r=${r} [${dash},${gap}]`);
      // 比例观感保持（舍入容差内）
      assert.ok(Math.abs(parts[0] / parts[1] - dash / gap) < 0.08, `比例漂移 r=${r} [${dash},${gap}]`);
    }
  }
});

test('空结构返回空布局', () => {
  const r = treeLayout(null, 320);
  assert.equal(r.nodes.length, 0);
  assert.equal(r.lines.length, 0);
  const r2 = treeLayout(struct([]), 320);
  assert.equal(r2.nodes.length, 0);
});

test('分层=e_ 照旧（终裁忠实深度）：rel 继承源层；summary 过根过滤器→0 层；rank 序', () => {
  const s = struct([
    node('root'),
    node('c1', { parentId: 'root' }),
    node('c2', { parentId: 'root' }),
    node('fork', { branchingSourceId: 'c1', branchingSourceMessageId: 'm2' }),
    node('div', { parallelSourceId: 'c2', parallelSourceMessageId: 'm1' }),
    node('sum', { summarySourceId: 'c1', displayKind: 'summary' }),
  ]);
  const r = treeLayout(s, 320);
  const lv = r.levels;
  assert.equal(lv.length, 2);
  assert.deepEqual(lv[0], ['root'], 'summary 不占行（中点槽专 placement）');
  assert.deepEqual(lv[1], ['fork', 'c1', 'c2', 'div'], 'rel 继承源层+rank 序');
  const posS = new Map(r.nodes.map((n) => [n.id, n]));
  assert.ok(Math.abs(posS.get('sum').y - (posS.get('c1').y + LAYOUT.LEVEL_GAP / 2)) < 0.01, 'summary 中点槽=源 y+半层距');
  assert.ok(Math.abs(posS.get('sum').x - posS.get('c1').x) < 0.01, 'summary x=源 x');
  const byId = new Map(r.nodes.map((n) => [n.id, n]));
  assert.equal(byId.get('fork').kind, 'fork');
  assert.equal(byId.get('div').kind, 'divergent');
  assert.equal(byId.get('sum').kind, 'summary');
  assert.equal(byId.get('root').kind, 'root');
  assert.equal(byId.get('c1').kind, 'child');
});

test('rel-from-root 与根同行（忠实 e_）；族序 fork→root→div', () => {
  // rel 源=非根 → 继承源层（与源同排）
  const s = struct([
    node('root'),
    node('c1', { parentId: 'root' }),
    node('fork', { branchingSourceId: 'c1', displayKind: 'branching' }),
    node('div', { parallelSourceId: 'c1', displayKind: 'parallel' }),
    node('sum', { summarySourceId: 'c1', displayKind: 'summary' }),
  ]);
  const r = treeLayout(s, 320);
  assert.deepEqual(r.levels[0], ['root'], 'summary 不占行（中点槽）');
  assert.deepEqual(r.levels[1], ['fork', 'c1', 'div'], 'rel 继承源层+rank 族序');
  // rel 源=根 → 上移一层（根行只有根）
  const s2 = struct([
    node('root'),
    node('fork', { branchingSourceId: 'root', displayKind: 'branching' }),
    node('div', { parallelSourceId: 'root', displayKind: 'parallel' }),
  ]);
  const r2 = treeLayout(s2, 320);
  assert.equal(r2.levels.length, 1, 'rel-from-root 与根同行（忠实 e_，不再上移）');
  assert.deepEqual(r2.levels[0], ['fork', 'root', 'div'], 'rank 序 fork(0)→root(1)→div(2)');
});

test('rel 节点之子卡=源层+1（e_ o() 递归展开；拆分版丢递归=底行混排根因）', () => {
  const s = struct([
    node('root'),
    node('div', { parallelSourceId: 'root', parallelSourceMessageId: 'm1', displayKind: 'parallel' }),
    node('cX', { parentId: 'div' }),
  ]);
  const r = treeLayout(s, 320);
  const pos = new Map(r.nodes.map((n) => [n.id, n]));
  assert.deepEqual(r.levels[0], ['root', 'div'], 'rel-from-root 与根同行');
  assert.deepEqual(r.levels[1], ['cX'], 'rel 之子卡应在源层+1，不落兜底 0');
  assert.ok(pos.get('cX').y < pos.get('div').y, 'cX 应在 div 上方');
});

test('深链顶层 y 非负（源 e_ y=maxLevel*80+f-80t 防误植回归）', () => {
  const nodes = [];
  let prev = null;
  for (let i = 0; i < 10; i++) { nodes.push(node('n' + i, prev ? { parentId: prev } : {})); prev = 'n' + i; }
  const r = treeLayout(struct(nodes), 320, 600);
  const minY = Math.min(...r.nodes.map((n) => n.y));
  assert.ok(minY >= 0, `顶层 y 应非负（got ${minY}）`);
});

test('视口定位：y=整棵树垂直居中（不随当前节点变），x=跟随当前节点水平居中', () => {
  const nodes = [];
  let prev = null;
  for (let i = 0; i < 9; i++) { nodes.push(node('n' + i, prev ? { parentId: prev } : {})); prev = 'n' + i; }
  const r = treeLayout(struct(nodes), 320, null, 800);
  const ys = r.nodes.map((n) => n.y);
  const mid = (Math.min(...ys) + Math.max(...ys)) / 2;
  const tops = [];
  for (const curId of ['n0', 'n4', 'n8']) {
    const t = treeViewportTarget(r, curId, 320, 800);
    // 视口中心（内容坐标 = scrollTop + 视口高/2）恒等于整棵树中点 → 整棵树上下对称居中
    assert.ok(Math.abs(t.top + 400 - mid) < 0.01, `y 应整树居中 cur=${curId} got=${t.top + 400} mid=${mid}`);
    // x 仍跟随当前节点：current 节点落在视口水平中心（或被内容边界夹紧）
    const n = r.nodes.find((x) => x.id === curId);
    const expLeft = Math.max(0, Math.min(r.width - 320, n.x - 160));
    assert.ok(Math.abs(t.left - expLeft) < 0.01, `x 应跟随当前节点 cur=${curId}`);
    tops.push(t.top);
  }
  assert.equal(tops[0], tops[2], '不同当前节点 → y 目标相同（旧口径会随节点上下移动）');
  // x 跟随节点：宽行（7 节点/行，内容宽>视口宽）里左右两端节点 → 左滚目标不同、但 y 目标相同
  const wideNodes = [node('root')];
  for (let i = 0; i < 7; i++) wideNodes.push(node('c' + i, { parentId: 'root' }));
  wideNodes.push(node('g', { parentId: 'c0' }));
  const rw = treeLayout(struct(wideNodes), 320, null, 800);
  const tw0 = treeViewportTarget(rw, 'c0', 320, 800);
  const tw6 = treeViewportTarget(rw, 'c6', 320, 800);
  assert.ok(tw6.left > tw0.left, 'c6 在右 → scrollLeft 应更大');
  assert.equal(tw0.top, tw6.top, '宽行左右节点 → y 目标不变');
  assert.ok(Math.abs(tw0.left - Math.max(0, Math.min(rw.width - 320, rw.nodes.find((x) => x.id === 'c0').x - 160))) < 0.01);
  // 浅树（树高 < 视口）：同样上下居中
  const shallow = treeLayout(struct([node('root'), node('c', { parentId: 'root' })]), 320, null, 800);
  const ts = treeViewportTarget(shallow, 'root', 320, 800);
  assert.equal(ts.top, (shallow.height - 800) / 2);
  // 超深树（树高 > 视口）：视口中心仍对准整棵树中点（上下各裁一半），且不越界
  const deepNodes = [];
  prev = null;
  for (let i = 0; i < 20; i++) { deepNodes.push(node('d' + i, prev ? { parentId: prev } : {})); prev = 'd' + i; }
  const rd = treeLayout(struct(deepNodes), 320, null, 800);
  const td = treeViewportTarget(rd, 'd0', 320, 800);
  assert.equal(td.top, rd.height / 2 - 400);
  assert.ok(td.top >= 0 && td.top <= rd.height - 800, 'scrollTop 在可滚动范围内');
});

test('vertical 布局：根在最底（y 最大），层距=LEVEL_GAP', () => {
  const s = struct([node('root'), node('c1', { parentId: 'root' }), node('c2', { parentId: 'c1' })]);
  const r = treeLayout(s, 320);
  const pos = new Map(r.nodes.map((n) => [n.id, n]));
  assert.ok(pos.get('root').y > pos.get('c1').y, '根 y 应最大（最底）');
  assert.ok(pos.get('c1').y > pos.get('c2').y);
  assert.equal(Math.abs(pos.get('root').y - pos.get('c1').y), LAYOUT.LEVEL_GAP);
  // 层内居中：单层单节点应水平居中于 width/2
  assert.ok(Math.abs(pos.get('root').x - r.width / 2) < 1);
});

test('连线规则集：父→子贝塞尔；同层 rel 相邻直线/不相邻 75° 弦弧；summary 无线；单调向上', () => {
  const s = struct([
    node('root'),
    node('c1', { parentId: 'root' }),
    node('c2', { parentId: 'c1' }),
    node('fork', { branchingSourceId: 'c2', displayKind: 'branching' }),
    node('div', { parallelSourceId: 'c2', displayKind: 'parallel' }),
    node('div2', { parallelSourceId: 'c2', displayKind: 'parallel' }),
    node('sum', { summarySourceId: 'c2', displayKind: 'summary' }),
  ]);
  const r = treeLayout(s, 320);
  const pos = new Map(r.nodes.map((n) => [n.id, n]));
  for (const ln of r.lines) {
    const a = pos.get(ln.from), t = pos.get(ln.to);
    const rFrom = nodeRadius(a.kind);
    const rTo = nodeRadius(t.kind);
    const dFrom = Math.hypot(ln.t.x1 - a.x, ln.t.y1 - a.y);
    const dTo = Math.hypot(ln.t.x2 - t.x, ln.t.y2 - t.y);
    if (ln.type === 'flow') {
      // eR 切边=退到环半径处（无额外 gap）
      assert.ok(Math.abs(dFrom - rFrom) < 0.5, `from 切边：${ln.from} d=${dFrom} r=${rFrom}`);
      assert.ok(Math.abs(dTo - rTo) < 0.5, `to 切边：${ln.to} d=${dTo} r=${rTo}`);
    } else if (ln.type === 'stem') {
      // stem（summary↔source）=弦向切边直线：两端距离=环半径
      assert.ok(Math.abs(dFrom - rFrom) < 0.5 && Math.abs(dTo - rTo) < 0.5, `stem 切边：${ln.from}`);
    } else {
      // rel 边=圆心到圆心，环内段靠节点 fill 遮罩；渐变端点仍切边
      assert.ok(ln.d.startsWith(`M ${a.x} ${a.y}`), `rel 边应圆心起：${ln.type}`);
      assert.ok(Math.abs(dFrom - rFrom) < 0.5, `渐变切边仍环半径：${ln.from} d=${dFrom} r=${rFrom}`);
    }
    // 单调向上（用户「怎么还往下走了」防回归）：目标 y ≤ 源 y；stem 例外（summary 在源下方中点槽）
    if (ln.type !== 'stem') assert.ok(pos.get(ln.to).y <= pos.get(ln.from).y + 0.01, `边往下走：${ln.from}→${ln.to}`);
    if (ln.type === 'rel-line') assert.ok(Math.abs(ln.t.y1 - ln.t.y2) < 0.01, 'rel 直线应水平');
  }
  // 层内序 lv2=[fork, c2, div2, div, sum]（参照族序：branching 族 id 升序前置、
  // parallel 族 id 降序后置）：c2 相邻=fork/div2 直线；div 不相邻=弦弧
  assert.ok(r.lines.some((l) => l.type === 'flow' && l.from === 'root' && l.to === 'c1'));
  assert.ok(r.lines.some((l) => l.type === 'flow' && l.from === 'c1' && l.to === 'c2'));
  assert.ok(r.lines.some((l) => l.type === 'rel-line' && l.from === 'c2' && l.to === 'fork'), '相邻 rel=直线');
  assert.ok(r.lines.some((l) => l.type === 'rel-line' && l.from === 'c2' && l.to === 'div2'), 'parallel 降序族相邻=直线');
  assert.ok(r.lines.some((l) => l.type === 'rel-arc' && l.from === 'c2' && l.to === 'div'), '不相邻 rel=75° 弦弧');
  // summary 连线=stem；rel/flow 不含 summary
  const stem = r.lines.find((l) => l.type === 'stem');
  assert.ok(stem && stem.from === 'c2' && stem.to === 'sum', 'summary stem 边 c2→sum');
  assert.ok(!r.lines.some((l) => l.type !== 'stem' && (l.to === 'sum' || l.from === 'sum')), 'summary 无 rel/flow 线');
  assert.equal(r.lines.length, 6, 'root→c1→c2 + c2→fork/div/div2 + stem 六条边');
});

test('高亮集=桌面 eV 谱系：child/branch 上溯到根、parallel 加源即停、summary 卡=源子树', () => {
  const s = struct([
    node('root'),
    node('c1', { parentId: 'root' }),
    node('c2', { parentId: 'c1' }),
    node('fork', { branchingSourceId: 'c2' }),
    node('div', { parallelSourceId: 'c2' }),
  ]);
  const r = treeLayout(s, 320, 'c2');
  const flowRootC1 = r.lines.find((l) => l.type === 'flow' && l.from === 'root' && l.to === 'c1');
  const flowC1C2 = r.lines.find((l) => l.type === 'flow' && l.from === 'c1' && l.to === 'c2');
  const relFork = r.lines.find((l) => (l.type === 'rel-line' || l.type === 'rel-arc') && l.to === 'fork');
  assert.ok(flowRootC1 && flowC1C2, 'flow 边存在');
  assert.ok(flowRootC1.onPath && flowC1C2.onPath, '祖先链 flow 边点亮（eV 上溯到根）');
  assert.ok(relFork && relFork.onPath === false, 'fork 不在 c2 谱系上不点亮');
  // parallel 停爬：current=div → 集={div, c2}；rel c2→div 双端点亮；flow c1→c2 不点亮
  const r2 = treeLayout(s, 320, 'div');
  const relDiv = r2.lines.find((l) => (l.type === 'rel-line' || l.type === 'rel-arc') && l.to === 'div');
  const flowC1C2b = r2.lines.find((l) => l.type === 'flow' && l.from === 'c1' && l.to === 'c2');
  assert.ok(relDiv && relDiv.onPath === true, 'parallel 谱系={div,c2}：rel 边点亮');
  assert.ok(flowC1C2b && flowC1C2b.onPath === false, 'parallel 停爬：c1 不在集内');
  // summary 卡=current → 源子树全点亮
  const s3 = struct([
    node('root'),
    node('c1', { parentId: 'root' }),
    node('sum', { summarySourceId: 'c1' }),
  ]);
  const r3 = treeLayout(s3, 320, 'sum');
  // 桌面 eV summary 分支=源向下递归（不含向上到根）：集={sum, c1}
  assert.ok(r3.onPathIds.has('c1') && r3.onPathIds.has('sum') && !r3.onPathIds.has('root'), 'summary 卡高亮=源子树（源向下递归）');
});

test('孤儿节点兜底层 0；paneW 撑宽 svg', () => {
  const s = struct([node('root'), node('orphan', { parentId: 'missing' })]);
  const r = treeLayout(s, 320);
  const pos = new Map(r.nodes.map((n) => [n.id, n]));
  assert.equal(pos.get('orphan').y, pos.get('root').y);
  // 几何：svgWidth=最宽行间距+225 固定，与 paneW 无关；单层单节点居中 x=112.5
  const wide = treeLayout(struct([node('root')]), 900);
  assert.equal(wide.width, 225, 'svg 宽=0+225 固定');
  assert.ok(Math.abs(wide.nodes[0].x - 112.5) < 0.01, '单节点居中于固定宽');
});

test('连续 fork=u() 递归族序：最深层在前+相邻纯直线链', () => {
  const r = treeLayout(struct([
    node('root'),
    node('b1', { branchingSourceId: 'root', displayKind: 'branching' }),
    node('b2', { branchingSourceId: 'b1', displayKind: 'branching' }),
  ]), 320);
  assert.deepEqual(r.levels[0], ['b2', 'b1', 'root'], 'u() 最深层在前 [b2,b1,root]');
  assert.equal(r.lines.filter((l) => l.type === 'rel-line').length, 2, 'b2→b1、b1→root 相邻直线');
  assert.equal(r.lines.filter((l) => l.type === 'rel-arc').length, 0, '无假弦弧');
});
