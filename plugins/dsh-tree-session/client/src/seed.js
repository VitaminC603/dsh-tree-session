// src/seed.js — 想法树 tab 首访布局预写纯函数。
// 仅纯函数；localStorage 侵入部分（seedTreeTabLayout）归 dsh-adapter.js。
// 单测 test/switch-smooth.test.mjs 直接 import 本模块。


    // [SEED-BEGIN] 想法树 tab 首访布局预写（纯函数；test/switch-smooth.test.mjs 抽取测试）。
    // 背景：DSH 右栏 tab 按会话隔离——每会话布局独立持久化 localStorage（dsh.sidebar-right.v1.<sessionId>；
    // ui-sidebar-right/persistence.ts）。首访会话无布局 → 节点切换时想法树 tab 消失、再 openTab 重开（强关重开）。
    // 修：从未有过布局的会话预写「最小合法布局」（单 dock pane + 想法树页面 tab + expanded），重建帧 1 即带 tab。
    // 安全边界：仅键不存在时写（绝不动用户已有布局）；格式镜像 DSH 校验规则——validateReferences
    // （persistence.ts）：id 形如 ^pane|^tab[1-9][0-9]*$ 且数字部 ≤ minted、引用图完整、activeTabId ∈ pane.tabs、
    // 每 tab 恰被引用一次；DSH id 分配器 counting(minted)（stores.ts）自 minted+1 起发 → minted=1 与 pane1/tab1 不撞；
    // contentId=sidebar://<kind> 是页面 tab（非 transient content tab，restore 存活）。
    // DSH 改格式（键版本变化 / 校验拒绝 → clearSidebarLayout）时写入自动失效或被弃，回退事件驱动 openTabIn。
    const SEED_PERSIST_PREFIX = 'dsh.sidebar-right.v1.';
    function buildTreeTabSeed(kind, label) {
      return {
        layout: {
          nodes: { pane1: { kind: 'pane', id: 'pane1', host: 'dock', tabs: ['tab1'], activeTabId: 'tab1' } },
          tabs: { tab1: { id: 'tab1', kind: kind, contentId: 'sidebar://' + kind, title: label } },
          rootId: 'pane1', floats: [], activePaneId: 'pane1', expanded: true, mode: 'push',
        },
        minted: 1,
      };
    }
    // DSH validateReferences 硬约束镜像（只校种子能构造的部分；校验不过即放弃写入）。
    function seedLooksValid(seed) {
      try {
        const layout = seed && seed.layout;
        const minted = seed && seed.minted;
        if (!layout || typeof minted !== 'number' || minted < 1) return false;
        const idOk = (id) => typeof id === 'string' && /^(?:pane|tab)[1-9][0-9]*$/.test(id) && Number(id.replace(/^[a-z]+/, '')) <= minted;
        const pane = layout.nodes && layout.nodes[layout.rootId];
        if (!pane || pane.kind !== 'pane' || pane.host !== 'dock' || pane.id !== layout.rootId) return false;
        if (!layout.nodes[layout.activePaneId] || layout.nodes[layout.activePaneId] !== pane) return false;
        if (!Array.isArray(layout.floats) || layout.floats.length !== 0) return false;
        if (!Array.isArray(pane.tabs) || pane.tabs.length === 0 || !pane.tabs.includes(pane.activeTabId)) return false;
        const used = new Set();
        for (const t of pane.tabs) {
          if (used.has(t)) return false;
          used.add(t);
          const rec = layout.tabs && layout.tabs[t];
          if (!rec || rec.id !== t || !idOk(t)) return false;
          if (rec.contentId !== 'sidebar://' + rec.kind) return false; // 页面 tab（非 transient content tab）
        }
        if (used.size !== Object.keys(layout.tabs || {}).length) return false;
        if (layout.expanded !== true || layout.mode !== 'push') return false;
        return true;
      } catch { return false; }
    }
    // [SEED-END]
export { SEED_PERSIST_PREFIX, buildTreeTabSeed, seedLooksValid };
