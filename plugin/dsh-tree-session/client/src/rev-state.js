// src/rev-state.js — rev 条件重拉决策层。
// 纯函数+状态工厂；单测 test/client-rev.test.mjs 直接 import 本模块。


    // ===== ：rev 条件重拉——纯函数决策层 =====
    // DSH 无树变更推送通道（EVENT-CONTRACT ：只有轮询）→ 形态=「2s 轻量 rev 探测 +
    // 条件拉取」：host list-trees 每树携带 rev（store.listTreesInWorkspace）；client 把每次
    // list-trees 轮询（apply 级行标记轮询 + 面板 loadTrees/手动刷新）的 rev 记入观测通道；
    // 面板 2s 纯内存比对当前树观测 rev vs 缓存结构 rev——变了才发 get-tree（rev 未变不重拉
    // 结构/不重渲染）。本段纯函数化：单测 test/client-rev.test.mjs 按标记抽取 eval。
    // [REV-BEGIN]
    // 是否重拉结构：无缓存 → 拉；观测 rev 不可观测（旧 host/清单条目无 rev）→ 照旧拉（兼容）；
    // 缓存无 rev（旧结构）→ 拉一次对齐；rev 不同 → 拉；rev 相同 → 跳过。
    function revShouldFetchStructure(hasCachedStructure, cachedRev, observedRev) {
      if (!hasCachedStructure) return true;
      if (!Number.isFinite(observedRev)) return true;
      if (!Number.isFinite(cachedRev)) return true;
      return observedRev !== cachedRev;
    }
    // 从 structure（get-tree 返回）取有限 rev；缺失/非法 → null（缓存无 rev）。
    function revOfStructure(structure) {
      const rev = structure && structure.rev;
      return Number.isFinite(rev) ? rev : null;
    }
    // 从 list-trees 条目取有限 rev；缺失/非法 → null（不可观测）。
    function revOfTreeEntry(entry) {
      const rev = entry && entry.rev;
      return Number.isFinite(rev) ? rev : null;
    }
    // rev 条件重拉状态工厂（TreeClientStore 组合；纯函数化——单测可建实例验证委托/失效逻辑）。
    function createRevState() {
      const structCache = new Map(); // treeId → structure（get-tree 缓存；帧 1 种子渲染共用）
      const structRev = new Map();   // treeId → 缓存结构的 rev（rev 条件比对基准）
      const observed = new Map();    // treeId → list-trees 观测到的 rev（探测通道；轮询写入）
      return {
        structCache, structRev, observed,
        shouldFetchStructure(treeId, observedRev) {
          return revShouldFetchStructure(structCache.has(treeId), structRev.get(treeId), observedRev);
        },
        recordStructure(treeId, structure) {
          if (structure) {
            structCache.set(treeId, structure);
            const rev = revOfStructure(structure);
            if (rev === null) structRev.delete(treeId); else structRev.set(treeId, rev);
          } else {
            structCache.delete(treeId);
            structRev.delete(treeId);
          }
        },
        observeTreeRevs(list) {
          for (const e of list || []) {
            if (!e || typeof e.treeId !== 'string') continue;
            const rev = revOfTreeEntry(e);
            if (rev !== null) observed.set(e.treeId, rev);
          }
        },
        getObservedRev(treeId) {
          const r = observed.get(treeId);
          return Number.isFinite(r) ? r : null;
        },
        invalidateRev(treeId) { structCache.delete(treeId); structRev.delete(treeId); observed.delete(treeId); },
        invalidateAllRev() { structCache.clear(); structRev.clear(); observed.clear(); },
      };
    }
    // [REV-END]
export { revShouldFetchStructure, revOfStructure, revOfTreeEntry, createRevState };
