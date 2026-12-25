// GENERATED — 勿手改。源=client/src/（仓库内唯一手工编辑面），命令=node tools/build-client.mjs
// dsh-tree-session client bundle：外壳 window.__ModuleLoader__.load({id:'dsh-tree-session', factory(require)}) 不变；
// React 仍从 factory 的 require 取（client/src/ui.js initReact 注入）。
// 改 client/src/ 源码后必须重新构建本文件（DSH 以 link: 装载仓库路径，产物必须在盘上）。
(() => {
  // client/src/ui.js
  var React = null;
  var h = null;
  var useState = null;
  var useEffect = null;
  var useMemo = null;
  var useCallback = null;
  var useRef = null;
  var useLayoutEffect = null;
  var MD_TEXT = null;
  var SHIMMER = null;
  var SPR_ICONS = null;
  var lateInits = [];
  function initReact(require2) {
    React = require2("react");
    h = React.createElement;
    ({ useState, useEffect, useMemo, useCallback, useRef, useLayoutEffect } = React);
    try {
      const up = require2("@deepseek-ai/dsh-client-ui-primitives/client");
      MD_TEXT = up && up.MarkdownText || null;
      SHIMMER = up && up.TextShimmer || null;
      SPR_ICONS = up || null;
    } catch {
      MD_TEXT = null;
      SHIMMER = null;
      SPR_ICONS = null;
    }
    for (const fn of lateInits) fn();
  }

  // client/src/constants.js
  var PANEL_KEY = "thought-tree";
  var PANEL_LABEL = "想法树";
  var VERSION = "0.18.5";

  // client/src/rpc.js
  function makeRpcCaller(connection) {
    return async function callRpc(endpoint, payload) {
      if (!connection || !connection.rpc || typeof connection.rpc.call !== "function") {
        throw new Error("connection.rpc 不可用——插件更新后可能需要重启 DSH 或刷新页面");
      }
      const outer = await connection.rpc.call("/api", "tree-session/" + endpoint, payload || {});
      if (!outer || outer.ok !== true) {
        const e = outer && outer.error || {};
        throw new Error(e.message || "RPC 传输失败：" + (e.code || "unknown"));
      }
      const reply = outer.value;
      if (!reply || reply.ok !== true) throw new Error(reply && reply.error || "RPC 调用失败");
      return reply.value;
    };
  }

  // client/src/env.js
  function setDiag(text) {
    try {
      console.debug("[dsh-tree-session]", text);
    } catch {
    }
    try {
      const rpc = sideAskEnv.rpc;
      if (typeof rpc === "function") rpc("diag", { text: "[dsh-tree-session] " + String(text) }).catch(() => {
      });
    } catch {
    }
  }
  function sidFrom(rs) {
    if (typeof rs === "function") {
      try {
        rs = rs();
      } catch {
        return null;
      }
    }
    if (rs && typeof rs.getSnapshot === "function") {
      try {
        rs = rs.getSnapshot();
      } catch {
        return null;
      }
    }
    if (rs && typeof rs === "object" && rs.current) rs = rs.current;
    if (rs && typeof rs === "object") {
      if (typeof rs.sessionId === "string") return rs.sessionId;
      if (rs.session && rs.session.header && typeof rs.session.header.id === "string") return rs.session.header.id;
      if (typeof rs.id === "string") return rs.id;
    }
    if (typeof rs === "string") return rs;
    return null;
  }
  var sideAskEnv = { rpc: null, getSession: null, showToast: null };
  var treeRefreshSubs = /* @__PURE__ */ new Set();
  var requestTreeRefresh = () => {
    for (const fn of treeRefreshSubs) {
      try {
        fn();
      } catch {
      }
    }
  };
  var sideAskToast = (text) => {
    try {
      const st = sideAskEnv.showToast;
      if (typeof st === "function") st(text);
    } catch {
    }
  };

  // client/src/rev-state.js
  function revShouldFetchStructure(hasCachedStructure, cachedRev, observedRev) {
    if (!hasCachedStructure) return true;
    if (!Number.isFinite(observedRev)) return true;
    if (!Number.isFinite(cachedRev)) return true;
    return observedRev !== cachedRev;
  }
  function revOfStructure(structure) {
    const rev = structure && structure.rev;
    return Number.isFinite(rev) ? rev : null;
  }
  function revOfTreeEntry(entry) {
    const rev = entry && entry.rev;
    return Number.isFinite(rev) ? rev : null;
  }
  function createRevState() {
    const structCache = /* @__PURE__ */ new Map();
    const structRev = /* @__PURE__ */ new Map();
    const observed = /* @__PURE__ */ new Map();
    return {
      structCache,
      structRev,
      observed,
      shouldFetchStructure(treeId, observedRev) {
        return revShouldFetchStructure(structCache.has(treeId), structRev.get(treeId), observedRev);
      },
      recordStructure(treeId, structure) {
        if (structure) {
          structCache.set(treeId, structure);
          const rev = revOfStructure(structure);
          if (rev === null) structRev.delete(treeId);
          else structRev.set(treeId, rev);
        } else {
          structCache.delete(treeId);
          structRev.delete(treeId);
        }
      },
      observeTreeRevs(list) {
        for (const e of list || []) {
          if (!e || typeof e.treeId !== "string") continue;
          const rev = revOfTreeEntry(e);
          if (rev !== null) observed.set(e.treeId, rev);
        }
      },
      getObservedRev(treeId) {
        const r = observed.get(treeId);
        return Number.isFinite(r) ? r : null;
      },
      invalidateRev(treeId) {
        structCache.delete(treeId);
        structRev.delete(treeId);
        observed.delete(treeId);
      },
      invalidateAllRev() {
        structCache.clear();
        structRev.clear();
        observed.clear();
      }
    };
  }

  // client/src/client-store.js
  var revState = createRevState();
  var TreeClientStore = {
    // 上一主视图会话跟踪（跨组件重挂载存活；面板未挂载期间的切换也能在重挂载后补处理）。
    prevSid: null,
    // 最后已知工作区：离开树会话去非树会话时 sel 变 null，注销调用须用离开前的工作区。
    lastWs: null,
    // 树归属预取缓存：sid → {treeId, workspace, nodeId}。openNode 跳转前写入（点卡的成员身份已知）；
    // 面板重建后同步读 → 帧 1 即成员态，不再等异步 tree-of-session 返回（根治「该对话不是树状思考模式」闪现）。
    selCache: /* @__PURE__ */ new Map(),
    // 已解析 sel 对象复用：sid → sel 对象。bumpSid 1.5s 轮询重渲染时同引用令 React bail out（不重渲染）。
    selObj: /* @__PURE__ */ new Map(),
    // 确证非成员负缓存：sid → 确证时刻（ms）。加 TTL——超期自动失效（会话后来成为树成员时
    // 不再被旧结论钉死）；手动刷新/rev 失效立即清。
    nonMember: /* @__PURE__ */ new Map(),
    NON_MEMBER_TTL_MS: 3e4,
    // 树结构缓存：treeId → structure（revState.structCache——rev 条件重拉共用同一 Map）。
    // 重建帧 1 用缓存画树（loadTree rpc 返回后刷新，陈旧兜底）。
    structCache: revState.structCache,
    // treeId → 缓存结构的 rev（rev 条件比对基准；list-trees 观测通道见 [REV] 段）。
    structRev: revState.structRev,
    // 画布视口记忆：treeId → {sl, st}。滚动/拖拽时存；重建帧 1 瞬时恢复上次视图。
    viewport: /* @__PURE__ */ new Map(),
    // 右栏 tab 补开的树清单缓存（ensureTreeTab 用）。随 list-trees 刷新失效（一次性会令
    // 新树永远不被识别 → 新树 tab 不自动补开）。
    treeCache: null,
    // ---- 负缓存（带 TTL）----
    isNonMember(sid) {
      const at = this.nonMember.get(sid);
      if (at === void 0) return false;
      if (Date.now() - at > this.NON_MEMBER_TTL_MS) {
        this.nonMember.delete(sid);
        return false;
      }
      return true;
    },
    markNonMember(sid) {
      this.nonMember.set(sid, Date.now());
    },
    clearNonMember() {
      this.nonMember.clear();
    },
    // ---- 成员 memo----
    // sid → true（仅记成员）。checkTreeMember 同步读（胶囊/按钮零延迟出）；miss 才走
    // tree-of-session rpc。只记 true 不记 false——false 易过时（会话内建树/成员变更）；
    // 非成员判定本不可见（胶囊不渲染），rpc 代价可接受。true 过时（删树）由
    // deleteTree 直清 memberMemo 清除（tree-panel.js）；点击兜底=host not_in_tree 拒绝。
    memberMemo: /* @__PURE__ */ new Map(),
    setMemberMemo(sid) {
      if (sid) this.memberMemo.set(sid, true);
    },
    getMemberMemo(sid) {
      return this.memberMemo.get(sid) === true;
    },
    // ---- rev 条件重拉（委托 [REV] 段 createRevState；纯函数化单测 client-rev.test.mjs）----
    shouldFetchStructure(treeId, observedRev) {
      return revState.shouldFetchStructure(treeId, observedRev);
    },
    recordStructure(treeId, structure) {
      revState.recordStructure(treeId, structure);
    },
    observeTreeRevs(list) {
      revState.observeTreeRevs(list);
    },
    getObservedRev(treeId) {
      return revState.getObservedRev(treeId);
    },
    // ---- 失效通道（宿主侧变化或 list-trees 刷新时调用）----
    invalidateTree(treeId) {
      revState.invalidateRev(treeId);
      this.viewport.delete(treeId);
    },
    invalidateTreeCache() {
      this.treeCache = null;
    }
    // list-trees 刷新 → 树清单缓存失效
  };

  // client/src/icons.js
  var TREE_ICON_GEO = {
    root: { x: 11.2, y: 18.3, r: 4 },
    kids: [
      { x: 4.6, y: 9.9, r: 2.9 },
      { x: 11.6, y: 4.6, r: 2.9 },
      { x: 19.2, y: 8.4, r: 2.9 }
    ],
    bows: [-1.2, 0.7, 1.2]
  };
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
  var TREE_ICON_EDGES = TREE_ICON_GEO.kids.map((k, i) => treeIconEdgeD(TREE_ICON_GEO.root, k, TREE_ICON_GEO.bows[i]));
  var TREE_ICON_INNER = `<circle cx="${TREE_ICON_GEO.root.x}" cy="${TREE_ICON_GEO.root.y}" r="${TREE_ICON_GEO.root.r}" fill="currentColor"/>` + TREE_ICON_EDGES.map((d) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.5"/>`).join("") + TREE_ICON_GEO.kids.map((k) => `<circle cx="${k.x}" cy="${k.y}" r="${k.r}" fill="none" stroke="currentColor" stroke-width="1.6"/>`).join("");
  function TreeIcon() {
    return h(
      "svg",
      {
        width: 16,
        height: 16,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.8,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": "true"
      },
      ...TREE_ICON_EDGES.map((d, i) => h("path", { key: "e" + i, d, fill: "none", stroke: "currentColor", strokeWidth: 1.5 })),
      h("circle", { key: "root", cx: TREE_ICON_GEO.root.x, cy: TREE_ICON_GEO.root.y, r: TREE_ICON_GEO.root.r, fill: "currentColor" }),
      ...TREE_ICON_GEO.kids.map((k, i) => h("circle", { key: "k" + i, cx: k.x, cy: k.y, r: k.r, fill: "none", stroke: "currentColor", strokeWidth: 1.6 }))
    );
  }
  function ActionBtn(props) {
    return h("button", {
      type: "button",
      title: props.title,
      className: "dsh-tree-act",
      disabled: props.disabled,
      onClick: (e) => {
        e.stopPropagation();
        props.onClick();
      }
    }, props.label);
  }

  // client/src/seed.js
  var SEED_PERSIST_PREFIX = "dsh.sidebar-right.v1.";
  function buildTreeTabSeed(kind, label) {
    return {
      layout: {
        nodes: { pane1: { kind: "pane", id: "pane1", host: "dock", tabs: ["tab1"], activeTabId: "tab1" } },
        tabs: { tab1: { id: "tab1", kind, contentId: "sidebar://" + kind, title: label } },
        rootId: "pane1",
        floats: [],
        activePaneId: "pane1",
        expanded: true,
        mode: "push"
      },
      minted: 1
    };
  }
  function seedLooksValid(seed) {
    try {
      const layout = seed && seed.layout;
      const minted = seed && seed.minted;
      if (!layout || typeof minted !== "number" || minted < 1) return false;
      const idOk = (id) => typeof id === "string" && /^(?:pane|tab)[1-9][0-9]*$/.test(id) && Number(id.replace(/^[a-z]+/, "")) <= minted;
      const pane = layout.nodes && layout.nodes[layout.rootId];
      if (!pane || pane.kind !== "pane" || pane.host !== "dock" || pane.id !== layout.rootId) return false;
      if (!layout.nodes[layout.activePaneId] || layout.nodes[layout.activePaneId] !== pane) return false;
      if (!Array.isArray(layout.floats) || layout.floats.length !== 0) return false;
      if (!Array.isArray(pane.tabs) || pane.tabs.length === 0 || !pane.tabs.includes(pane.activeTabId)) return false;
      const used = /* @__PURE__ */ new Set();
      for (const t of pane.tabs) {
        if (used.has(t)) return false;
        used.add(t);
        const rec = layout.tabs && layout.tabs[t];
        if (!rec || rec.id !== t || !idOk(t)) return false;
        if (rec.contentId !== "sidebar://" + rec.kind) return false;
      }
      if (used.size !== Object.keys(layout.tabs || {}).length) return false;
      if (layout.expanded !== true || layout.mode !== "push") return false;
      return true;
    } catch {
      return false;
    }
  }

  // client/src/dsh-adapter.js
  function seedTreeTabLayout(sid) {
    try {
      if (typeof localStorage === "undefined" || typeof sid !== "string" || !sid) return false;
      const key = SEED_PERSIST_PREFIX + sid;
      if (localStorage.getItem(key) !== null) return false;
      const seed = buildTreeTabSeed(PANEL_KEY, PANEL_LABEL);
      if (!seedLooksValid(seed)) return false;
      localStorage.setItem(key, JSON.stringify({ bySession: { [sid]: seed } }));
      return true;
    } catch {
      return false;
    }
  }
  var TREE_ROW_SEL = 'div[role="treeitem"][class*="_sessionRow"]';
  var TREE_ICON_ATTR = "data-dsh-tree-row";
  var TREE_THINK_ATTR = "data-dsh-tree-thinking";
  var TREE_GLYPH_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">${TREE_ICON_INNER}</svg>`;
  var TREE_ICON_CSS = `span[${TREE_ICON_ATTR}] { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 14px; height: 14px; margin-right: 3px; color: var(--dsw-alias-label-primary, #ffffff); }
span[${TREE_ICON_ATTR}][${TREE_THINK_ATTR}] { animation: dsh-tree-row-breathe 2.4s ease-in-out infinite; }
@keyframes dsh-tree-row-breathe { 0%, 100% { opacity: 0.4; } 50% { opacity: 1; } }`;
  function treeRowSessionId(row) {
    let fiber = null;
    for (const key of Object.keys(row)) {
      if (/^__reactFiber\$/.test(key)) {
        fiber = row[key];
        break;
      }
    }
    let cur = fiber;
    for (let d = 0; d < 8 && cur != null; d++) {
      if (typeof cur.key === "string" && cur.key) return cur.key;
      cur = cur.return;
    }
    return null;
  }
  function applyTreeRowMarkers(treeIds, thinkingSet) {
    let rows = [];
    try {
      rows = document.querySelectorAll(TREE_ROW_SEL);
    } catch {
      return;
    }
    for (const row of rows) {
      const sid = treeRowSessionId(row);
      const slot = row.querySelector('[class$="_slot"]');
      if (!slot) continue;
      const isTree = !!(sid && treeIds.has(sid));
      let cur = slot.querySelector(`span[${TREE_ICON_ATTR}]`);
      if (!isTree) {
        if (cur) cur.remove();
        continue;
      }
      if (!cur) {
        cur = document.createElement("span");
        cur.setAttribute(TREE_ICON_ATTR, "true");
        cur.setAttribute("aria-hidden", "true");
        cur.innerHTML = TREE_GLYPH_SVG;
        slot.prepend(cur);
      } else if (cur.innerHTML !== TREE_GLYPH_SVG) {
        cur.innerHTML = TREE_GLYPH_SVG;
      }
      if (thinkingSet.has(sid)) cur.setAttribute(TREE_THINK_ATTR, "true");
      else cur.removeAttribute(TREE_THINK_ATTR);
    }
  }
  var dshAdapter = {
    // 能力探测（各自独立求值；失败=该能力缺失，对应入口降级 no-op）。
    hasLocalStorage() {
      try {
        return typeof localStorage !== "undefined" && !!localStorage;
      } catch {
        return false;
      }
    },
    hasDocument() {
      try {
        return typeof document !== "undefined" && !!document;
      } catch {
        return false;
      }
    },
    // 右栏 tab 布局预写（localStorage 内部键）。存储不可用/键已存在 → false（回退事件驱动 openTabIn 路）。
    seedTabLayout(sid) {
      if (!this.hasLocalStorage()) return false;
      try {
        return seedTreeTabLayout(sid);
      } catch {
        return false;
      }
    },
    // 侧栏行标记样式注入（head <style>）。DOM 不可用 → null（降级：无行标记，不中断）。
    injectRowIconCss() {
      if (!this.hasDocument()) return null;
      try {
        const styleEl = document.createElement("style");
        styleEl.setAttribute("data-dsh-tree-row-icon", "true");
        styleEl.textContent = TREE_ICON_CSS;
        document.head.appendChild(styleEl);
        return styleEl;
      } catch {
        return null;
      }
    },
    // 侧栏行标记应用（DOM + React fiber）。类名/结构缺失 → 静默跳过（无标记，不中断轮询）。
    applyRowMarkers(treeIds, thinkingSet) {
      if (!this.hasDocument()) return;
      try {
        applyTreeRowMarkers(treeIds, thinkingSet);
      } catch {
      }
    }
  };

  // client/src/styles.js
  var CSS = [
    // ===== 浅色主题适配=====
    // 主题判据（DSH design-platform.css）：深色=body[data-ds-dark-theme]，浅色=body 无该属性。
    // 画布 SVG 的环/连线/Σ/光晕原为深色专属硬编码（近白 rgba(236,236,249,*)、白填充 #f4f6fa）；
    // 统一改走本组变量：ink-* = DSH label-primary 的透明度阶梯（深色近白 / 浅色近黑）；
    // accent = 业务蓝 token（浅色 #4176e6 / 深色 rgb(86,134,254)）；favorite 浅色压暗一档保白底可见。
    "body {",
    "  --dsh-tree-ink-35: color-mix(in srgb, var(--dsw-alias-label-primary) 35%, transparent);",
    "  --dsh-tree-ink-40: color-mix(in srgb, var(--dsw-alias-label-primary) 40%, transparent);",
    "  --dsh-tree-ink-50: color-mix(in srgb, var(--dsw-alias-label-primary) 50%, transparent);",
    "  --dsh-tree-ink-55: color-mix(in srgb, var(--dsw-alias-label-primary) 55%, transparent);",
    "  --dsh-tree-ink-75: color-mix(in srgb, var(--dsw-alias-label-primary) 75%, transparent);",
    "  --dsh-tree-ink-80: color-mix(in srgb, var(--dsw-alias-label-primary) 80%, transparent);",
    "  --dsh-tree-ink-90: color-mix(in srgb, var(--dsw-alias-label-primary) 90%, transparent);",
    "  --dsh-tree-accent: var(--dsw-alias-state-business-primary, rgb(65,118,230));",
    "  --dsh-tree-accent-55: color-mix(in srgb, var(--dsh-tree-accent) 55%, transparent);",
    "  --dsh-tree-accent-70: color-mix(in srgb, var(--dsh-tree-accent) 70%, transparent);",
    "  --dsh-tree-accent-85: color-mix(in srgb, var(--dsh-tree-accent) 85%, transparent);",
    "  --dsh-tree-favorite: #ca8a04;",
    "  --dsh-tree-fav-60: color-mix(in srgb, var(--dsh-tree-favorite) 60%, transparent);",
    "}",
    "body[data-ds-dark-theme] { --dsh-tree-favorite: #eab308; }",
    // 画布版：panel 不滚、画布自滚；顶部按钮（head/opbar）样式照旧不改
    // box-sizing:border-box 防 panel 的 padding 把 border-box 撑出宿主内容盒→宿主层出幻影滚动条
    ".dsh-tree-panel { position: relative; display: flex; flex-direction: column; height: 100%; box-sizing: border-box; overflow: hidden; padding: 8px 10px; font-size: 13px; color: inherit; }",
    // 悬浮层：顶部控件/消息行 absolute 悬浮于画布上不占高度；
    // 列 pointer-events none 放行空白、子元素恢复 auto（命中区与旧流式布局同带）。
    // 控件带渐变遮挡：
    // 悬浮列自带满宽底色（= 面板底 --dsw-alias-bg-base，像素采样与面板一致：深 21,21,23 / 浅 255,255,255），
    // 内容底以下留 24px 透明padding 做渐隐带：::before 底色自 calc(100% - 24px) 处起 24px 渐隐到 transparent
    // → 节点/连线从控件后经过时先被控件带盖住、再平滑淡入；画布仍是全高 absolute、不占布局高度。
    // :before 设 pointer-events:auto：被控件带完全遮住的节点不再「看不见却点得到」（列本身仍 none，子元素 auto）。
    ".dsh-tree-overlay { position: absolute; top: 0; left: 0; right: 0; z-index: 20; pointer-events: none; padding: 8px 10px 24px; }",
    '.dsh-tree-overlay::before { content: ""; position: absolute; inset: 0; z-index: -1; pointer-events: auto; background: linear-gradient(to bottom, var(--dsw-alias-bg-base) calc(100% - 24px), transparent 100%); }',
    ".dsh-tree-overlay > * { pointer-events: auto; }",
    ".dsh-tree-head { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 4px 0 8px; }",
    ".dsh-tree-title { font-weight: 600; font-size: 14px; }",
    ".dsh-tree-meta { font-size: 11px; opacity: 0.65; }",
    ".dsh-tree-msg { font-size: 12px; padding: 2px 0 6px; }",
    ".dsh-tree-msg-err { color: var(--dsw-alias-state-error-primary, #e5534b); }",
    ".dsh-tree-opbar { display: flex; gap: 6px; flex-wrap: wrap; justify-content: center; padding: 0 0 8px; border-bottom: 1px solid rgba(128,128,128,0.2); margin-bottom: 6px; }",
    ".dsh-tree-act { border: 1px solid transparent; background: transparent; cursor: pointer; font-size: 12px; padding: 2px 8px; border-radius: 6px; color: inherit; opacity: 0.8; }",
    // 临时卡开关 active 态（默认隐藏=off；开关 on 时高亮提示画布含临时节点）。
    ".dsh-tree-act-on { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); opacity: 1; }",
    ".dsh-tree-opbar .dsh-tree-act { border-color: rgba(128,128,128,0.35); }",
    ".dsh-tree-act:hover { opacity: 1; background: rgba(128,128,128,0.12); }",
    ".dsh-tree-act:disabled { opacity: 0.35; cursor: default; }",
    ".dsh-tree-danger { color: var(--dsw-alias-state-error-primary, #e5534b); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5534b) 50%, transparent); }",
    ".dsh-tree-empty { font-size: 12px; opacity: 0.6; padding: 8px 4px; }",
    // 画布=面板全高恒定（inset=panel padding）：悬浮层不再挤压它 → 尺寸恒定 → 不抖。
    ".dsh-tree-canvas-wrap { position: absolute; inset: 8px 10px; }",
    // 容器视觉规格：滚条隐藏（no-scrollbar）+ 拖拽平移光标 + mask 径向边缘渐隐
    //（mask-tree-edge-fade 的 radial 分量；organize 的 linear 分量不采用）
    ".dsh-tree-canvas-wrap:active { cursor: grabbing; }",
    ".dsh-tree-canvas-wrap::-webkit-scrollbar { display: none; }",
    // mask 边缘渐隐与状态过渡回滚；拖拽平移+3s 再居中+滚条隐藏保留
    ".dsh-tree-canvas-wrap { scrollbar-width: none; }",
    // overflow 挂 wrap 本体而非内层 canvas：RO 测 wrap、svg 也按 wrap 尺寸算；
    // 滚动容器=wrap 时 client 与测量同系（client 不含滚条）→ svg=client → 无自持溢出。
    // 旧结构（RO 测 wrap 外框、overflow 在内层 canvas client）恒差一个滚条宽→滚条出现即自持，刷新也复现。
    ".dsh-tree-canvas-wrap { overflow: auto; }",
    ".dsh-tree-canvas { width: 100%; height: 100%; }",
    ".dsh-tree-node { cursor: pointer; outline: none; }",
    // width: max-content：去 shrink-to-fit 夹持（可用宽=容器宽-left 随节点位置变 →
    // 同标题横向宽度时宽时窄，用户截图实证）；max-width 250 上限保留；超 svgbox 的溢出由
    // 布局两侧 +225 留边与居中 margin 吸收（实证 ≤15px，不进 wrap 裁剪区）。
    ".dsh-tree-hovercard { position: absolute; z-index: 30; transform: translateX(-50%); width: max-content; background: var(--dsw-alias-bg-layer-1, #1b1b1f); border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.12)); border-radius: 8px; padding: 8px 10px; font-size: 11px; line-height: 1.6; max-width: 250px; box-shadow: var(--dsw-elevation-prominent, 0 8px 24px rgba(0,0,0,0.5)); pointer-events: none; color: inherit; }",
    ".dsh-tree-menu { position: fixed; z-index: 45; background: var(--dsw-alias-bg-layer-1, #1b1b1f); border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.12)); border-radius: 8px; padding: 4px; min-width: 128px; box-shadow: var(--dsw-elevation-prominent, 0 8px 24px rgba(0,0,0,0.5)); }",
    ".dsh-tree-menu button { display: block; width: 100%; text-align: left; background: transparent; border: 0; color: inherit; font-size: 12px; padding: 5px 8px; border-radius: 6px; cursor: pointer; }",
    ".dsh-tree-menu button:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08)); }",
    ".dsh-tree-menu-sep { height: 1px; margin: 4px 6px; background: var(--dsw-alias-border-l2, rgba(255,255,255,0.12)); }",
    ".dsh-tree-rename-card { position: absolute; z-index: 32; transform: translateX(-50%); }",
    ".dsh-tree-rename { font-size: 12px; width: 140px; background: var(--dsw-alias-bg-layer-1, #1b1b1f); color: inherit; border: 1px solid var(--dsw-alias-border-l3, rgba(255,255,255,0.25)); border-radius: 6px; padding: 3px 6px; }",
    // 旁问：terms chip 条 + btw 式气泡栈
    // 小窗几何=composer 卡宽（--dsh-composer-card-max-width 居中，与主窗输入卡同宽）；
    // 面板风格借 btw 浮动面板语义（Apache-2.0 @michengai/dsh-btw：elevation-panel 阴影+8px 圆角+
    // bg-base 浮层+pill 动作按钮）；head 去分隔线（btw 头 inline）。
    //  样式对齐 btw 的 CSS（@michengai/dsh-btw lib/client.js 样式规则，
    // 类名映射 dsh-tree-btw-*；仅 actions button 因文字标签（非 28px 图标按钮）做尺寸适配，注释标明）。
    ".dsh-tree-btw-dock { display: flex; flex: none; flex-direction: column; gap: 6px; width: calc(100% - var(--dsh-composer-side-clearance, 0px) - var(--dsh-composer-side-clearance, 0px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px)); max-width: calc(var(--dsh-composer-card-max-width, 100%) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px)); margin: 0 auto; max-height: 440px; overflow: auto; padding: 2px 0 6px; box-sizing: border-box; letter-spacing: 0; }",
    ".dsh-tree-btw { background: var(--dsw-specific-menu); backdrop-filter: var(--dsw-menu-backdrop-filter); box-shadow: inset 0 0 0 0.5px var(--dsw-elevation-stroke-color), var(--dsw-elevation-panel); --dsw-elevation-stroke-color: var(--dsw-alias-border-l1); --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2); --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2); border: 0; border-radius: var(--dsw-radius-lg, 12px); color: var(--dsw-alias-label-primary); min-width: 0; flex-shrink: 0; font-size: 13px; line-height: 1.6; font-family: var(--dsw-font-family, inherit); letter-spacing: 0; overflow: hidden; }",
    ".dsh-tree-btw-head { display: flex; align-items: center; gap: 10px; padding: 4px 8px 4px 12px; min-height: 36px; box-sizing: border-box; }",
    //  标题淡灰。
    ".dsh-tree-btw-title { flex: 1; min-width: 0; overflow-wrap: anywhere; font-size: 13px; font-weight: 500; line-height: 24px; max-height: 72px; overflow: auto; color: var(--dsw-alias-label-tertiary); }",
    //  状态行内 span（head 行内对齐：line-height 24 同标题基线；三级色不抢眼）。
    ".dsh-tree-btw-state { display: flex; align-items: center; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 24px; flex: none; }",
    ".dsh-tree-btw-actions { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }",
    // btw 原文 button=28px 图标按钮；我们是文字标签（升格/复制/折叠/关闭），保留 btw 视觉 token，尺寸改 auto+padding。
    ".dsh-tree-btw-actions button { display: inline-flex; align-items: center; padding: 5px 10px; border: 0; border-radius: 999px; background: transparent; color: var(--dsw-alias-label-tertiary); cursor: pointer; flex: none; font-size: 12px; transition: background-color 120ms ease, color 120ms ease; }",
    ".dsh-tree-btw-actions button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }",
    ".dsh-tree-btw-actions button:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-label-primary)); outline-offset: -2px; }",
    //  升格：主按钮=升格为子卡（最高频放最外）；旁边紧凑省略号 → 上弹菜单给发散/分支。
    // 不用原生 select（系统选框风格与 DSH 不协调、▾ 会变成有效选项）；菜单挂 dock 层 fixed 弹出，
    // 避开气泡自身 backdrop-filter/overflow:hidden 的裁剪。
    ".dsh-tree-promote-group { display: inline-flex; align-items: center; flex: none; }",
    ".dsh-tree-btw-actions button.dsh-tree-promote-more { padding: 5px 6px; margin-left: -5px; min-width: 22px; justify-content: center; font-size: 14px; line-height: 1; letter-spacing: 1px; }",
    ".dsh-tree-menu.dsh-tree-promote-menu { width: 132px; box-sizing: border-box; z-index: 80; padding: 4px; border: 0; border-radius: 10px; background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #1b1b1f)); backdrop-filter: var(--dsw-menu-backdrop-filter); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l1), var(--dsw-elevation-panel); }",
    ".dsh-tree-menu.dsh-tree-promote-menu button { display: block; width: 100%; text-align: left; background: transparent; border: 0; color: var(--dsw-alias-label-primary); font-size: 12.5px; line-height: 20px; padding: 6px 10px; border-radius: 7px; cursor: pointer; white-space: nowrap; }",
    ".dsh-tree-menu.dsh-tree-promote-menu button:hover, .dsh-tree-menu.dsh-tree-promote-menu button:focus-visible { background: var(--dsw-alias-interactive-bg-hover); outline: none; }",
    ".dsh-tree-btw-body { padding: 0 12px 12px; max-height: 300px; overflow: auto; overflow-wrap: anywhere; font-size: 13px; line-height: 1.7; }",
    ".dsh-tree-btw-body--plain { white-space: pre-wrap; }",
    ".dsh-tree-btw-body > *:first-child { margin-top: 0; }",
    // 杀首块内边距泄漏（MarkdownText 根 div 内首个 p/ul/h 的 margin-top 清零），
    // 下缝由 body padding-top 8 确定化，不随答案首块类型漂移。
    ".dsh-tree-btw-body > *:first-child > *:first-child { margin-top: 0; }",
    ".dsh-tree-btw-body > *:last-child { margin-bottom: 0; }",
    ".dsh-tree-btw-body p { margin: 8px 0; }",
    ".dsh-tree-btw-body h1, .dsh-tree-btw-body h2, .dsh-tree-btw-body h3 { font-size: 15px; line-height: 1.5; margin: 12px 0 6px; font-weight: 600; }",
    ".dsh-tree-btw-body pre { max-width: 100%; overflow: auto; background: var(--dsw-alias-markdown-code-block); padding: 10px; border-radius: 8px; white-space: pre; font-size: 12px; }",
    ".dsh-tree-btw-body .katex-display { max-width: 100%; overflow: auto; }",
    // xrightarrow 条件标签裁顶修复：DSH 核心
    // markdown CSS `.markdown .katex-display{overflow:auto hidden}` 纵向 hidden——\xrightarrow
    // 条件标签悬于行盒上方超出盒顶被裁。核心规则不含 padding → 全局补顶部 headroom 无冲突
    // （比补核心包免升级重放；overflow-x:auto 的横向滚动保留）。
    ".katex-display { padding-top: 0.9em; }",
    ".dsh-tree-btw-body code { font-family: Consolas, monospace; font-size: 12px; }",
    //  旁问过程行（单行轮换：思考聚合行/工具组行）：几何照主窗 DisclosureRow/ReasoningRow token
    // （24px 行高 / 16px 图标盒 14px svg / 三级色常态 hover 二级 / 2×2 分隔点 / 流式右缘 48px 渐隐遮罩 /
    // 展开体 indent 22px 次级排版——ReasoningRow.module.css .thinkBody 同值）。
    // 间距归属：
    // 下缝归思考行 wrapper margin-bottom 12（确定性靠杀首块内泄漏规则）；上缝 4+标题内衬 4=8；body padding-top 回退 0。
    ".dsh-tree-spr { padding: 0 12px; margin: 4px 0 12px; }",
    ".dsh-tree-spr-row { display: flex; align-items: center; height: 24px; color: var(--dsw-alias-label-tertiary); font-size: 13px; min-width: 0; }",
    ".dsh-tree-spr-row.expandable { cursor: pointer; }",
    ".dsh-tree-spr-row:hover { color: var(--dsw-alias-label-secondary); }",
    ".dsh-tree-spr-lead { position: relative; flex: none; width: 16px; height: 16px; margin-right: 6px; display: inline-flex; align-items: center; justify-content: center; }",
    ".dsh-tree-spr-lead svg { width: 14px; height: 14px; }",
    ".dsh-tree-spr-idle { display: inline-flex; }",
    ".dsh-tree-spr-chev { display: none; position: absolute; inset: 0; margin: auto; }",
    ".dsh-tree-spr-row.expandable:hover .dsh-tree-spr-idle { display: none; }",
    ".dsh-tree-spr-row.expandable:hover .dsh-tree-spr-chev { display: inline-flex; }",
    ".dsh-tree-spr-title { font-weight: 400; line-height: 24px; flex: none; }",
    ".dsh-tree-spr-text { display: flex; align-items: center; min-width: 0; flex: 1 1 auto; overflow: hidden; }",
    ".dsh-tree-spr-sep { flex: none; width: 2px; height: 2px; margin: 0 8px; border-radius: 1px; background: currentColor; opacity: 0.85; }",
    ".dsh-tree-spr-summary { min-width: 0; overflow: hidden; flex: 1 1 auto; font-size: 13px; line-height: 20px; white-space: nowrap; text-overflow: ellipsis; }",
    ".dsh-tree-spr-summary.streaming { -webkit-mask-image: linear-gradient(to right, black calc(100% - 48px), transparent); mask-image: linear-gradient(to right, black calc(100% - 48px), transparent); text-overflow: clip; overflow: visible; }",
    // 展开体：主窗 .thinkBody padding 同值；小窗适配=内部滚动区（答案 body 同范式）；
    // 排版交给 MarkdownText variant=compact（tertiary 色/13px/20px），此处不覆写颜色字号。
    ".dsh-tree-spr-body { padding: 4px 0 4px 22px; max-height: 280px; overflow: auto; overflow-wrap: anywhere; }",
    // 右键菜单/胶囊条目：菜单容器由宿主 keyed surface 定位，组件只给行样式
    ".dsh-tree-sam { display: flex; flex-direction: column; gap: 2px; background: var(--dsw-alias-bg-layer-1, #1b1b1f); border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.12)); border-radius: 8px; padding: 4px; box-shadow: var(--dsw-elevation-prominent, 0 8px 24px rgba(0,0,0,0.5)); min-width: 128px; }",
    ".dsh-tree-sam-item { display: block; width: 100%; text-align: left; background: transparent; border: 0; color: inherit; font-size: 12px; padding: 5px 8px; border-radius: 6px; cursor: pointer; }",
    ".dsh-tree-sam-item:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08)); }",
    ".dsh-tree-sam-main { font-weight: 600; }",
    ".dsh-tree-sam-pill { border: 0; background: transparent; color: inherit; font-size: 12px; cursor: pointer; padding: 2px 6px; border-radius: 6px; }",
    ".dsh-tree-sam-pill:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08)); }",
    // dsh-term-patch：@@term@@ 标记术语样式=白字+虚线下划线常驻。
    // 特异性实证：单属性 (0,1,1) 与 DSH `.markdown a` (0,1,1) 同分，
    // DSH css module 注入晚 → 同分比顺序输：DSH 设的声明（color）归 DSH（蓝），DSH 不设的（underline/svg）归我方。
    // 双属性选择器 (0,2,1) 只靠特异性赢，与注入顺序无关。
    // 装饰三件套钉 longhand：color 钉 currentColor 防 DSH `.markdown a(:hover)` 的蓝 decoration-color 漏入
    // （用户截图实证 hover 蓝下划线）；hover 只留背景 tint、下划线零变化（「hover 不要额外下划线」）。
    'a[href][href^="https://dsh-term.local/t/"] { color: inherit; text-decoration-line: underline; text-decoration-style: dotted; text-decoration-color: currentColor; text-underline-offset: 3px; cursor: pointer; }',
    'a[href][href^="https://dsh-term.local/t/"]:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08)); text-decoration-line: underline; text-decoration-style: dotted; text-decoration-color: currentColor; }',
    // 隐藏 DSH link glyph 图标（标记术语不要链接图标）
    'a[href][href^="https://dsh-term.local/t/"] svg { display: none; }',
    // terms fence chip 条——unpatched 模式呈现面——
    // 每段「重点词」chip 条，点击=旁问临时卡。
    ".dsh-tree-terms { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 8px 0; padding: 8px 10px; border: 1px dashed var(--dsw-alias-border-l2, rgba(255,255,255,0.12)); border-radius: 8px; }",
    ".dsh-tree-terms-label { font-size: 11px; opacity: 0.6; margin-right: 2px; }",
    ".dsh-tree-term-chip { border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.18)); background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.04)); color: inherit; font-size: 12px; line-height: 1.4; padding: 2px 10px; border-radius: 999px; cursor: pointer; }",
    ".dsh-tree-term-chip:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08)); border-color: var(--dsw-alias-border-l3, rgba(255,255,255,0.3)); }"
  ].join("\n");

  // client/src/member-query.js
  function createMemberQueryCoalescer(fetchFn) {
    const inflight = /* @__PURE__ */ new Map();
    return {
      inflight,
      // 单测暴露（test/client-memberq.test.mjs 断言 settle 后清空）
      query(sid) {
        if (!sid) return Promise.resolve(null);
        const hit = inflight.get(sid);
        if (hit) return hit;
        const p = Promise.resolve().then(() => fetchFn(sid)).finally(() => {
          if (inflight.get(sid) === p) inflight.delete(sid);
        });
        inflight.set(sid, p);
        return p;
      }
    };
  }

  // client/src/sideask-runtime.js
  function createSideAskStore() {
    const items = [];
    const listeners = /* @__PURE__ */ new Set();
    const emit = () => {
      for (const l of Array.from(listeners)) {
        try {
          l();
        } catch {
        }
      }
    };
    return {
      list: () => items.slice(),
      subscribe(fn) {
        listeners.add(fn);
        return () => {
          listeners.delete(fn);
        };
      },
      add(bubble) {
        items.push(bubble);
        emit();
        return bubble;
      },
      update(id, patch) {
        const b = items.find((x) => x.id === id);
        if (b) {
          Object.assign(b, patch);
          emit();
        }
      },
      remove(id) {
        const i = items.findIndex((x) => x.id === id);
        if (i >= 0) {
          items.splice(i, 1);
          emit();
        }
      }
    };
  }
  var sideAskStore = createSideAskStore();
  var BUBBLE_MD_LABELS = { code: { copyLabel: "复制", copiedLabel: "已复制" }, footnotes: "脚注" };
  var memberQuery = createMemberQueryCoalescer(async (sid) => {
    const v = await sideAskEnv.rpc("tree-of-session", { sessionId: sid });
    if (v && v.nodeId) TreeClientStore.setMemberMemo(sid);
    return v || null;
  });
  async function checkTreeMember() {
    try {
      const gs = sideAskEnv.getSession;
      if (typeof gs !== "function" || typeof sideAskEnv.rpc !== "function") return true;
      const sid = sidFrom(gs());
      if (!sid) return true;
      if (TreeClientStore.getMemberMemo(sid)) return true;
      const v = await memberQuery.query(sid);
      return !!(v && v.nodeId);
    } catch {
      return true;
    }
  }
  function markedTermKind() {
    try {
      const sel = document.getSelection();
      if (!sel || sel.rangeCount === 0) return "selection";
      const node = sel.getRangeAt(0).startContainer;
      const el = node && node.nodeType === 3 ? node.parentElement : node;
      const anchor = el && typeof el.closest === "function" ? el.closest('a[href^="https://dsh-term.local/t/"]') : null;
      return anchor ? "term" : "selection";
    } catch {
      return "selection";
    }
  }
  async function sideAskRunner(text, kind) {
    const t = String(text ?? "").trim();
    if (!t) return;
    try {
      let sid = null;
      try {
        const gs = sideAskEnv.getSession;
        if (typeof gs === "function") sid = sidFrom(gs());
      } catch {
      }
      if (!sid) {
        sideAskToast("拿不到当前会话，请重试");
        return;
      }
      if (typeof sideAskEnv.rpc !== "function") {
        sideAskToast("RPC 通道未就绪，请重试");
        return;
      }
      const v = await sideAskEnv.rpc("side-ask/start", { sessionId: sid, sourceText: t, kind });
      if (v && v.existed) {
        sideAskToast(v.ephemeral === true ? `「${t}」已有临时卡，已复用（树面板「临时卡」开关可显其节点；关闭小窗即删）` : `「${t}」已有卡片，已复用（想法树面板可见）`);
        return;
      }
      sideAskStore.add({
        id: String(v.nodeId || t),
        nodeId: v.nodeId,
        sessionId: v.sessionId,
        workspace: v.workspace,
        treeId: v.treeId,
        title: t,
        ephemeral: v.ephemeral !== false,
        state: "answering",
        text: "",
        ownerSid: sid
        // 小窗按创建会话归属过滤（跨会话不跟窗）
      });
      requestTreeRefresh();
    } catch (e) {
      const msg = String(e && e.message || e);
      sideAskStore.add({ id: "err-" + Date.now(), nodeId: null, sessionId: null, workspace: null, treeId: null, title: t, ephemeral: false, state: "error", text: msg });
      sideAskToast(msg);
    }
  }
  function sideAskIconEl(name) {
    if (!SPR_ICONS) return null;
    const C = name === "think" ? SPR_ICONS.IconThinkOutlineRegular : name === "chevronUp" ? SPR_ICONS.IconChevronUpOutlineRegular : name === "chevronDown" ? SPR_ICONS.IconChevronDownOutlineRegular : null;
    return C ? h(C, null) : null;
  }
  function sideAskKindIconEl(kind) {
    if (!SPR_ICONS) return null;
    const C = kind === "search" ? SPR_ICONS.IconSearchOutlineRegular : kind === "read" || kind === "readImage" ? SPR_ICONS.IconBrowseOutlineRegular : kind === "edit" || kind === "write" ? SPR_ICONS.IconEditOutlineRegular : kind === "commands" ? SPR_ICONS.IconApiOutlineRegular : kind === "code" ? SPR_ICONS.IconCodeOutlineRegular : kind === "webSearch" || kind === "webFetch" ? SPR_ICONS.IconGlobeOutlineRegular : kind === "subagents" ? SPR_ICONS.IconAgentsOutlineRegular : kind === "plan" ? SPR_ICONS.IconPlanOutlineRegular : kind === "questions" ? SPR_ICONS.IconQuestionOutlineRegular : kind === "context" ? SPR_ICONS.IconContextInjectionOutlineRegular : SPR_ICONS.IconSparkleRegular;
    return C ? h(C, null) : null;
  }
  function memberMemoInit() {
    try {
      const gs = sideAskEnv.getSession;
      if (typeof gs !== "function") return null;
      const sid = sidFrom(gs());
      return sid && TreeClientStore.getMemberMemo(sid) ? true : null;
    } catch {
      return null;
    }
  }

  // client/src/layout.js
  var LAYOUT = {
    // 层距/行距/半径视觉规格（vertical z=14、root=1.2×z=16.8、
    // 行距 36.25、层距 80、svgWidth=最宽行+225）
    LEVEL_GAP: 80,
    X_GAP: 36.25,
    PAD: 18,
    LINE_GAP: 2,
    STROKE: 2,
    R: { root: 16.8, child: 14, fork: 14, divergent: 14, summary: 14 },
    OUTER_ROOT: 20.3
  };
  var KIND_LABEL = { root: "根", child: "子卡", fork: "分叉", divergent: "发散", summary: "总结" };
  function layoutKind(n) {
    if (!n) return "root";
    if (n.summarySourceId) return "summary";
    if (n.branchingSourceId) return "fork";
    if (n.parallelSourceId) return "divergent";
    if (n.parentId) return "child";
    return "root";
  }
  function nodeRadius(kind) {
    return kind === "summary" ? LAYOUT.R.child * 0.75 : LAYOUT.R[kind] || LAYOUT.R.child;
  }
  function evenDashArray(r, dash, gap) {
    const C = 2 * Math.PI * r;
    const p = dash + gap;
    const n = Math.max(1, Math.round(C / p));
    const seg = C / n;
    const d = seg * dash / p;
    return `${d.toFixed(2)} ${(seg - d).toFixed(2)}`;
  }
  var uGX = (p, q) => ({ u: (p.u + q.u) / 2, v: (p.v + q.v) / 2 });
  var uVX = (r0, a0, i0, o0, t) => {
    const i = 1 - t, o = i * i * i, l = 3 * i * i * t, s = 3 * i * t * t, c = t * t * t;
    return { u: o * r0.u + l * a0.u + s * i0.u + c * o0.u, v: o * r0.v + l * a0.v + s * i0.v + c * o0.v };
  };
  var uYX = (pts, obs) => {
    let n = Infinity;
    for (const [r0, a0, i0, o0] of [[pts[0], pts[1], pts[2], pts[3]], [pts[3], pts[4], pts[5], pts[6]]]) {
      for (let e = 1; e < 16; e++) {
        const l = uVX(r0, a0, i0, o0, e / 16);
        for (const ob of obs) n = Math.min(n, Math.hypot(l.u - ob.u, l.v - ob.v) - ob.r);
      }
    }
    return n;
  };
  var uXX = (src, tgt, rSrc, rTgt, obstacles) => {
    const o = LAYOUT.LEVEL_GAP / 2;
    const sv = (e) => ({ u: e.x, v: src.y - e.y });
    const cv = (e) => ({ x: e.u, y: src.y - e.v });
    const d = sv(src), u = sv(tgt);
    const m = { u: d.u, v: rSrc }, p = { u: u.u, v: u.v - rTgt };
    const h2 = { u: d.u, v: o }, f = { u: u.u, v: u.v - o };
    const g = uGX(m, h2), v = uGX(h2, f), x = uGX(f, p);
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
      if (Math.abs(n0) < t0) {
        const r0 = Math.sqrt(t0 * t0 - n0 * n0);
        I.push([e.u - r0, e.u + r0]);
      }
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
      (!z || s0 && !z.clear || s0 === z.clear && (c0 < z.score - 0.5 || Math.abs(c0 - z.score) <= 0.5 && d0 < z.tie)) && (z = { curve: o0, clear: s0, score: c0, tie: d0 });
    }
    const R = z.curve;
    return w(pts.map((e, idx) => ({ u: e.u + (R[idx].u - e.u) * C, v: e.v + (R[idx].v - e.v) * C })));
  };
  var uWW = (e) => `M ${e.start.x} ${e.start.y} C ${e.a1.x} ${e.a1.y} ${e.a2.x} ${e.a2.y} ${e.mid.x} ${e.mid.y} C ${e.b1.x} ${e.b1.y} ${e.b2.x} ${e.b2.y} ${e.end.x} ${e.end.y}`;
  function kindOfDisplay(n) {
    const k = n && n.displayKind;
    return k === "branching" ? "fork" : k === "parallel" ? "divergent" : k || layoutKind(n);
  }
  function treeLayout(structure, paneWidth, currentId, paneHeight) {
    const nodes = structure && Array.isArray(structure.nodes) ? structure.nodes.filter((n) => !!n) : [];
    if (!nodes.length) return { nodes: [], lines: [], width: 0, height: 0, levels: [] };
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const kindOf = (n) => {
      const k = n.displayKind || layoutKind(n);
      return k === "branching" ? "fork" : k === "parallel" ? "divergent" : k;
    };
    const relSource = (n) => n.summarySourceId || n.branchingSourceId || n.parallelSourceId || null;
    const levelOf = /* @__PURE__ */ new Map();
    for (const n of nodes) {
      if (!n.parentId && !n.parallelSourceId && !n.branchingSourceId) levelOf.set(n.id, 0);
    }
    let changed = true;
    let guard = 0;
    while (changed && guard++ < 64) {
      changed = false;
      for (const n of nodes) {
        if (levelOf.has(n.id)) continue;
        if (n.parentId && levelOf.has(n.parentId)) {
          levelOf.set(n.id, levelOf.get(n.parentId) + 1);
          changed = true;
          continue;
        }
        const relSrc = (n.parallelSourceId || n.branchingSourceId) && byId.get(n.parallelSourceId || n.branchingSourceId);
        if (relSrc && levelOf.has(relSrc.id)) {
          levelOf.set(n.id, levelOf.get(relSrc.id));
          changed = true;
        }
      }
    }
    for (const n of nodes) if (!levelOf.has(n.id)) levelOf.set(n.id, 0);
    const levels = [];
    const summaryNodes = [];
    for (const n of nodes) {
      if (n.summarySourceId) {
        summaryNodes.push(n);
        continue;
      }
      const L = levelOf.get(n.id);
      (levels[L] = levels[L] || []).push(n);
    }
    const rowOrder = (arr) => {
      const ids = new Set(arr.map((n) => n.id));
      const relSrcOf = (n) => n.parallelSourceId || n.branchingSourceId || null;
      const top = arr.filter((n) => {
        const s = relSrcOf(n);
        return !(s && ids.has(s));
      });
      const seen = /* @__PURE__ */ new Set();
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
      arr.forEach((n) => {
        if (!seen.has(n.id)) {
          seen.add(n.id);
          out.push(n);
        }
      });
      return out;
    };
    levels.forEach((arr, L) => {
      if (L > 0) {
        const prevIdx = new Map((levels[L - 1] || []).map((n, i) => [n.id, i]));
        arr.sort((x, y) => {
          const xi = x.parentId ? prevIdx.get(x.parentId) : void 0;
          const yi = y.parentId ? prevIdx.get(y.parentId) : void 0;
          return (xi !== void 0 ? xi : Number.MAX_SAFE_INTEGER) - (yi !== void 0 ? yi : Number.MAX_SAFE_INTEGER);
        });
      }
      const o = rowOrder(arr);
      arr.length = 0;
      arr.push(...o);
    });
    const PH = paneHeight || 0;
    const maxLevel = levels.length - 1;
    const maxRow = Math.max(1, ...levels.map((arr) => arr.length));
    const gap = LAYOUT.X_GAP;
    const height = maxLevel * LAYOUT.LEVEL_GAP + (PH > 0 ? PH : 0);
    const width = (maxRow - 1) * gap + 225;
    const pos = /* @__PURE__ */ new Map();
    const fY = (height - maxLevel * LAYOUT.LEVEL_GAP) / 2;
    levels.forEach((arr, L) => {
      const y = height - fY - L * LAYOUT.LEVEL_GAP;
      const start = (width - (arr.length - 1) * gap) / 2;
      arr.forEach((n, i) => pos.set(n.id, { x: start + i * gap, y }));
    });
    for (const s of summaryNodes) {
      const sp = pos.get(s.summarySourceId);
      if (sp) pos.set(s.id, { x: sp.x, y: sp.y + LAYOUT.LEVEL_GAP / 2 });
    }
    const nvObs = [];
    for (const s of summaryNodes) {
      const sp = pos.get(s.id);
      if (sp) nvObs.push({ x: sp.x, y: sp.y, r: nodeRadius("summary") });
    }
    const pathSet = /* @__PURE__ */ new Set();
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
            if (t.parallelSourceId) {
              const s = byId.get(t.parallelSourceId);
              if (s) pathSet.add(s.id);
              break;
            }
            const nxt = t.parentId || t.branchingSourceId;
            t = nxt ? byId.get(nxt) : null;
          }
        }
      }
    }
    const SIN75 = 0.9659258262890683;
    const lvlIdx = /* @__PURE__ */ new Map();
    levels.forEach((arr, L) => arr.forEach((n, i) => lvlIdx.set(n.id, i)));
    const edge = (pf, pt, kf, kt) => {
      const dx = pt.x - pf.x, dy = pt.y - pf.y;
      const d = Math.hypot(dx, dy) || 1;
      const ux = dx / d, uy = dy / d;
      const rf = nodeRadius(kf), rt = nodeRadius(kt);
      return { x1: pf.x + ux * rf, y1: pf.y + uy * rf, x2: pt.x - ux * rt, y2: pt.y - uy * rt };
    };
    const lines = [];
    for (const s of summaryNodes) {
      const src = byId.get(s.summarySourceId);
      const a = src && pos.get(src.id), b = pos.get(s.id);
      if (!a || !b) continue;
      const ro = nodeRadius(kindOf(src)), rl = nodeRadius("summary");
      const dx = b.x - a.x, dy = b.y - a.y, dd = Math.hypot(dx, dy);
      if (dd <= ro + rl) continue;
      const ux = dx / dd, uy = dy / dd;
      const st = { x1: a.x + ux * ro, y1: a.y + uy * ro, x2: b.x - ux * rl, y2: b.y - uy * rl };
      lines.push({
        type: "stem",
        from: src.id,
        to: s.id,
        t: st,
        onPath: pathSet.has(src.id) && pathSet.has(s.id),
        d: `M ${st.x1} ${st.y1} L ${st.x2} ${st.y2}`
      });
    }
    for (const n of nodes) {
      const kind = kindOf(n);
      if (kind === "summary") continue;
      const rel = n.parallelSourceId || n.branchingSourceId || null;
      const fromId = rel && byId.has(rel) ? rel : n.parentId && byId.has(n.parentId) ? n.parentId : null;
      if (!fromId) continue;
      const a = pos.get(fromId), b = pos.get(n.id);
      if (!a || !b) continue;
      const kf = kindOf(byId.get(fromId)), kt = kind;
      const t = edge(a, b, kf, kt);
      const sameRow = Math.abs(a.y - b.y) < 1;
      if (rel && sameRow) {
        const oi = lvlIdx.get(fromId), ci = lvlIdx.get(n.id);
        const adjacent = oi !== void 0 && ci !== void 0 && Math.abs(oi - ci) === 1;
        if (adjacent) {
          lines.push({ type: "rel-line", from: fromId, to: n.id, t, onPath: pathSet.has(fromId) && pathSet.has(n.id), d: `M ${a.x} ${a.y} L ${b.x} ${b.y}` });
        } else {
          const chord = Math.hypot(b.x - a.x, b.y - a.y);
          if (chord > 0) {
            const us = (1 - Math.cos(75 * Math.PI / 180)) / (2 * Math.sin(75 * Math.PI / 180));
            const ro = nodeRadius(kf), rl = nodeRadius(kt);
            const kx = (b.x - a.x) / chord, ky = (b.y - a.y) / chord;
            let r = chord * us;
            for (const o of nvObs) {
              const proj = (o.x - a.x) * kx + (o.y - a.y) * ky;
              const per = o.y - a.y;
              proj > ro && proj < chord - rl && per > 0 && (r = Math.min(r, per - o.r - 4));
            }
            let e = chord / (2 * SIN75);
            if (r < chord * us) e = (chord * chord / 4 + Math.max(r, 1) * Math.max(r, 1)) / (2 * Math.max(r, 1));
            const sweep = b.y > a.y ? 0 : 1;
            lines.push({ type: "rel-arc", from: fromId, to: n.id, t, onPath: pathSet.has(fromId) && pathSet.has(n.id), d: `M ${a.x} ${a.y} A ${e} ${e} 0 0 ${sweep} ${b.x} ${b.y}` });
          }
        }
      } else if (rel) {
        const chord = Math.hypot(b.x - a.x, b.y - a.y);
        if (chord > 0) {
          const qi = Math.min(40, Math.max(12, 0.22 * chord));
          const cx = (a.x + b.x) / 2 - (b.y - a.y) / chord * qi;
          const cy = (a.y + b.y) / 2 + (b.x - a.x) / chord * qi;
          lines.push({ type: "rel-arc", from: fromId, to: n.id, t, onPath: pathSet.has(fromId) && pathSet.has(n.id), d: `M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}` });
        }
      } else {
        const rf = nodeRadius(kf), rt = nodeRadius(kt);
        const tf = { x1: a.x, y1: a.y - rf, x2: b.x, y2: b.y + rt };
        const uXr = uXX(a, b, rf, rt, nvObs);
        lines.push({
          type: "flow",
          from: fromId,
          to: n.id,
          t: tf,
          onPath: pathSet.has(fromId) && pathSet.has(n.id),
          d: uWW(uXr)
        });
      }
    }
    return {
      nodes: nodes.map((n) => ({ id: n.id, kind: kindOf(n), x: pos.get(n.id).x, y: pos.get(n.id).y })),
      onPathIds: pathSet,
      lines,
      width,
      height,
      levels: levels.map((arr) => arr.map((n) => n.id))
    };
  }
  function treeViewportTarget(layout, currentNodeId, viewW, viewH) {
    const vw = Math.max(0, Number(viewW) || 0);
    const vh = Math.max(0, Number(viewH) || 0);
    const sw = Math.max(layout && layout.width || 0, vw);
    const sh = Math.max(layout && layout.height || 0, vh);
    const nodes = layout && layout.nodes || [];
    const n = currentNodeId ? nodes.find((x) => x.id === currentNodeId) : null;
    const rawLeft = n ? n.x - vw / 2 : (sw - vw) / 2;
    const rawTop = (layout && layout.height ? layout.height : sh) / 2 - vh / 2;
    return {
      left: Math.max(0, Math.min(sw - vw, rawLeft)),
      top: Math.max(0, Math.min(sh - vh, rawTop))
    };
  }

  // client/src/visibility.js
  function treeVisibleNodes(nodes, showEphemeral) {
    const list = Array.isArray(nodes) ? nodes : [];
    return showEphemeral ? list.slice() : list.filter((n) => n && n.ephemeral !== true);
  }
  function treeEphCount(nodes) {
    const list = Array.isArray(nodes) ? nodes : [];
    return list.filter((n) => n && n.ephemeral === true).length;
  }

  // client/src/components/tree-canvas.js
  function TreeCanvas(props) {
    const { layout, nodeById, currentNodeId, hoveredId, onHover, onOpen, onMenu, wrapRef, overlay } = props;
    const scrollRef = useRef(null);
    const pathSet = new Set(layout.onPathIds || []);
    const svg = h(
      "svg",
      { width: layout.width, height: layout.height, viewBox: `0 0 ${layout.width} ${layout.height}`, style: { display: "block", margin: "0 auto" } },
      h(
        "defs",
        null,
        layout.lines.map((ln, i) => h(
          "linearGradient",
          {
            key: "g" + i,
            id: `tg-${i}`,
            gradientUnits: "userSpaceOnUse",
            x1: ln.t.x1,
            y1: ln.t.y1,
            x2: ln.t.x2,
            y2: ln.t.y2
          },
          // eA.d 同款渐变；onPath（桌面 eV 谱系）stop0=1+主色
          h("stop", { offset: "0", stopOpacity: ln.onPath ? 1 : 0.95, style: { stopColor: ln.onPath ? "var(--dsw-alias-label-primary, #ececf9)" : "var(--dsw-alias-label-tertiary, #8f8f98)" } }),
          h("stop", { offset: "1", stopOpacity: 0.15, style: { stopColor: ln.onPath ? "var(--dsw-alias-label-primary, #ececf9)" : "var(--dsw-alias-label-tertiary, #8f8f98)" } })
        )),
        layout.nodes.filter((n) => n.kind === "fork").map((n) => h(
          "mask",
          { key: "m" + n.id, id: `tm-${n.id}` },
          h("rect", { x: n.x - 30, y: n.y - 30, width: 60, height: 60, fill: "#fff" }),
          h("line", { x1: n.x, y1: n.y - nodeRadius("fork") - 3, x2: n.x, y2: n.y + nodeRadius("fork") + 3, stroke: "#000", strokeWidth: 2.5, strokeLinecap: "round" })
        ))
      ),
      layout.lines.map((ln, i) => h("path", {
        key: "l" + i,
        d: ln.d,
        fill: "none",
        stroke: `url(#tg-${i})`,
        strokeWidth: ln.onPath ? 3 : 1.5,
        style: ln.onPath ? { filter: "drop-shadow(0 0 5px var(--dsh-tree-ink-50))" } : void 0
      })),
      layout.nodes.map((ln) => {
        const sn = nodeById.get(ln.id) || {};
        const r = nodeRadius(ln.kind);
        const cur = ln.id === currentNodeId;
        const hov = ln.id === hoveredId;
        const unread = !!sn.isUnread && !cur;
        const title = sn.title || ln.id;
        const onPathN = !cur && !hov && pathSet.has(ln.id);
        const eph = sn.ephemeral === true;
        const ringColor = cur ? "var(--dsw-alias-label-primary)" : hov ? "var(--dsh-tree-accent)" : eph ? "var(--dsh-tree-ink-35)" : onPathN ? "var(--dsh-tree-ink-90)" : ln.kind === "root" || ln.kind === "divergent" ? "var(--dsh-tree-ink-80)" : "var(--dsh-tree-ink-55)";
        const ringW = hov || onPathN ? 3 : 2;
        const glow = cur ? "drop-shadow(0 0 5px var(--dsh-tree-accent-85))" : hov ? "drop-shadow(0 0 4px var(--dsh-tree-accent-55))" : onPathN ? "drop-shadow(0 0 5px var(--dsh-tree-ink-50))" : null;
        const inner = [];
        inner.push(h("circle", { key: "hit", cx: ln.x, cy: ln.y, r: r + 2, fill: "transparent", pointerEvents: "all" }));
        if (ln.kind === "root") inner.push(h("circle", { key: "o", cx: ln.x, cy: ln.y, r: LAYOUT.OUTER_ROOT, fill: "none", stroke: "var(--dsh-tree-ink-40)", strokeWidth: 1 }));
        const core = [];
        core.push(h("circle", { key: "f0", cx: ln.x, cy: ln.y, r, fill: "var(--dsw-alias-bg-layer-1, #17171a)" }));
        if (cur) core.push(h("circle", { key: "f", cx: ln.x, cy: ln.y, r: r - 2.2, fill: "var(--dsw-alias-label-primary)" }));
        const ringEl = h("circle", {
          key: "r",
          cx: ln.x,
          cy: ln.y,
          r,
          fill: "none",
          stroke: ringColor,
          strokeWidth: ringW,
          // 等分虚线环：divergent=3:3.5 比、ephemeral=2:3 比，按周长整数节数等分反推。
          strokeDasharray: eph ? evenDashArray(r, 2, 3) : ln.kind === "divergent" ? evenDashArray(r, 3, 3.5) : void 0
        });
        core.push(ln.kind === "fork" ? h("g", { key: "rg", mask: `url(#tm-${ln.id})` }, ringEl) : ringEl);
        if (glow) inner.push(h("g", { key: "gw", style: { filter: glow } }, core));
        else inner.push(...core);
        if (ln.kind === "summary") inner.push(h("path", {
          key: "s",
          d: "M 4.25 -4.75 L -4.25 -4.75 L 0.6 0 L -4.25 4.75 L 4.25 4.75",
          transform: `translate(${ln.x},${ln.y})`,
          fill: "none",
          stroke: cur ? "var(--dsw-alias-bg-layer-1, #17171a)" : hov ? "var(--dsh-tree-accent)" : "var(--dsh-tree-ink-75)",
          strokeWidth: 1.5,
          strokeLinecap: "round",
          strokeLinejoin: "round"
        }));
        if (unread) {
          const d = (r + 6) / Math.SQRT2;
          inner.push(h("circle", { key: "h", cx: ln.x + d, cy: ln.y - d, r: 3.6, style: { fill: "var(--dsw-alias-bg-layer-1, #17171a)" } }));
          inner.push(h("circle", { key: "b", cx: ln.x + d, cy: ln.y - d, r: 2.4, fill: "var(--dsh-tree-accent)", style: { filter: "drop-shadow(0 0 2.5px var(--dsh-tree-accent-70))" } }));
        }
        if (sn.isFavorite) {
          const d = (r + 6) / Math.SQRT2;
          inner.push(h("circle", { key: "fav", cx: ln.x - d, cy: ln.y - d, r: 2.4, fill: "var(--dsh-tree-favorite)", style: { filter: "drop-shadow(0 0 2.5px var(--dsh-tree-fav-60))" } }));
        }
        return h("g", {
          key: ln.id,
          className: "dsh-tree-node",
          role: "button",
          tabIndex: 0,
          "aria-label": `${KIND_LABEL[ln.kind] || ln.kind}：${title}${eph ? "（临时卡）" : ""}${sn.isUnread ? "（未读）" : ""}${cur ? "（当前）" : ""}`,
          onClick: () => onOpen(ln.id),
          onKeyDown: (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onOpen(ln.id);
            }
          },
          onContextMenu: (e) => {
            e.preventDefault();
            e.stopPropagation();
            const wr = wrapRef && wrapRef.current ? wrapRef.current.getBoundingClientRect() : null;
            onMenu(ln.id, e.clientX, e.clientY);
          },
          onMouseEnter: () => onHover(ln.id),
          onMouseLeave: () => onHover(null),
          // 键盘焦点等价（a11y  parity）：聚焦也出悬停详情卡——「悬浮才显示详细信息」
          // 的键盘通路（合成 hover 不进本面板 React 面，CUA 自验走焦点路径）。
          onFocus: () => onHover(ln.id),
          onBlur: () => onHover(null)
        }, inner);
      })
    );
    return h(
      "div",
      { className: "dsh-tree-canvas", ref: scrollRef },
      h("div", {
        className: "dsh-tree-svgbox",
        style: { position: "relative", width: layout.width, height: layout.height, margin: "0 auto" }
      }, svg, overlay)
    );
  }

  // client/src/components/tree-context-menu.js
  function TreeContextMenu(props) {
    const { menu, node, structure, confirmDel, menuRef, onClose, onOpen, onMutate, onGenTitle, onRemove, onCreate, onRename, onAskDel, onLink, onUnlink, onSetActive, onDelTree } = props;
    const [pick, setPick] = useState(false);
    const [treeAsk, setTreeAsk] = useState(false);
    if (!node) return null;
    const kind = node.displayKind || layoutKind(node);
    const isRoot = kind === "root";
    const isDel = confirmDel === node.id;
    const items = [];
    items.push(h("button", { type: "button", key: "open", onClick: () => {
      onClose();
      onOpen(node.id);
    } }, "打开"));
    items.push(h("button", { type: "button", key: "active", onClick: () => {
      onClose();
      onSetActive(node.id);
    } }, "设活跃"));
    items.push(h("button", { type: "button", key: "rename", onClick: () => onRename(node.id) }, "重命名"));
    if (!isRoot) items.push(h("button", { type: "button", key: "title", onClick: () => {
      onClose();
      onGenTitle(node.id);
    } }, "AI 标题"));
    items.push(h("button", { type: "button", key: "fav", onClick: () => {
      onClose();
      onMutate(node.id, { isFavorite: !node.isFavorite });
    } }, node.isFavorite ? "取消收藏" : "收藏"));
    const linkedIds = structure && structure.links && structure.links[node.id] || [];
    const nodesArr = Array.isArray(structure && structure.nodes) ? structure.nodes : Object.values(structure && structure.nodes || {});
    const byId = new Map(nodesArr.filter((n) => n && n.id).map((n) => [n.id, n]));
    const titleOf = (id) => {
      const n = byId.get(id);
      return (n && n.title || id).slice(0, 18);
    };
    const cardLabel = (id) => {
      const n = byId.get(id);
      const t = n && n.title;
      if (!t) return id;
      return t.slice(0, 8) + (t.length > 8 ? "…" : "") + " " + id;
    };
    if (linkedIds.length) {
      items.push(h("div", { key: "sep-l", className: "dsh-tree-menu-sep" }));
      for (const t of linkedIds) {
        items.push(h("button", { type: "button", key: "ul" + t, onClick: () => {
          onClose();
          onUnlink(node.id, t);
        } }, "取消关联：" + titleOf(t)));
      }
    }
    items.push(h("button", { type: "button", key: "lk", onClick: () => setPick(true) }, "关联卡片…"));
    if (!isRoot) items.push(isDel ? h("button", { type: "button", key: "del", className: "dsh-tree-danger", onClick: () => {
      onClose();
      onRemove(node.id);
    } }, "确认删除（级联）") : h("button", { type: "button", key: "del", className: "dsh-tree-danger", onClick: () => onAskDel(node.id) }, "删除…"));
    if (isRoot && typeof onDelTree === "function") {
      items.push(treeAsk ? h("button", { type: "button", key: "deltree", className: "dsh-tree-danger", onClick: () => {
        onClose();
        onDelTree();
      } }, "确认删树（级联）") : h("button", { type: "button", key: "deltree", className: "dsh-tree-danger", onClick: () => setTreeAsk(true) }, "删树…"));
    }
    if (kind !== "summary") {
      items.push(h("div", { key: "sep", className: "dsh-tree-menu-sep" }));
      items.push(h("button", { type: "button", key: "cc", onClick: () => onCreate(node.id, "child") }, "创建子卡"));
      items.push(h("button", { type: "button", key: "cp", onClick: () => onCreate(node.id, "parallel") }, "创建发散"));
      items.push(h("button", { type: "button", key: "cb", onClick: () => onCreate(node.id, "branching") }, "创建分支"));
      items.push(h("button", { type: "button", key: "cs", onClick: () => onCreate(node.id, "summary") }, "创建总结"));
    }
    if (pick) {
      const others = nodesArr.filter((n) => n && n.id !== node.id);
      return h(
        "div",
        { className: "dsh-tree-menu", ref: menuRef, style: { left: menu.x, top: menu.y, maxHeight: 320, overflowY: "auto" } },
        h("button", { type: "button", key: "back", onClick: () => setPick(false) }, "← 返回"),
        ...others.map((n) => h("button", { type: "button", key: "lk" + n.id, onClick: () => {
          onClose();
          onLink(node.id, n.id);
        } }, cardLabel(n.id)))
      );
    }
    return h("div", { className: "dsh-tree-menu", ref: menuRef, style: { left: menu.x, top: menu.y } }, items);
  }

  // client/src/components/tree-panel.js
  function TreePanel(props) {
    const { rpc, navigate, remoteSession, getSession, log, slotProps, archivedProbe } = props || {};
    const [trees, setTrees] = useState([]);
    const [sel, setSel] = useState(null);
    const [treesReady, setTreesReady] = useState(false);
    const [phase, setPhase] = useState("idle");
    const [resolveTick, setResolveTick] = useState(0);
    useEffect(() => {
      const readSid = () => {
        try {
          return sidFrom(typeof getSession === "function" ? getSession() : remoteSession);
        } catch {
          return null;
        }
      };
      if (typeof log === "function") log("panel mount sid=" + String(readSid() || "null").slice(8, 16));
      return () => {
        if (typeof log === "function") log("panel unmount sid=" + String(readSid() || "null").slice(8, 16));
      };
    }, []);
    const [structure, setStructure] = useState(null);
    const [msg, setMsg] = useState("");
    const [err, setErr] = useState("");
    const [renaming, setRenaming] = useState(null);
    const [confirmDel, setConfirmDel] = useState(null);
    const [digestInfo, setDigestInfo] = useState(null);
    const sidRef = useRef(null);
    const [, bumpSid] = useState(0);
    useEffect(() => {
      const iv = setInterval(() => bumpSid((t) => t + 1), 1500);
      return () => clearInterval(iv);
    }, []);
    const currentSid = (() => {
      const rs = typeof getSession === "function" ? getSession() : remoteSession;
      return sidFrom(rs) || sidRef.current;
    })();
    if (currentSid) sidRef.current = currentSid;
    const flash = useCallback((text, isErr) => {
      setMsg(text || "");
      setErr(text && isErr ? text : "");
      if (text) setTimeout(() => setMsg(""), 4e3);
    }, []);
    const loadTrees = useCallback(async () => {
      try {
        const v = await rpc("list-trees", {});
        const list = Array.isArray(v && v.trees) ? v.trees : [];
        setTrees(list);
        setTreesReady(true);
        TreeClientStore.invalidateTreeCache();
        TreeClientStore.observeTreeRevs(list);
        if (!list.length) {
          const d = v && v.debug || {};
          flash(`list-trees 空：registryFound=${d.registryFound} workspaces=${(d.workspaces || []).length} scanErrors=${(d.scanErrors || []).length}`, true);
        }
        return list;
      } catch (e) {
        flash(String(e && e.message || e), true);
        return [];
      }
    }, [rpc, flash]);
    const deleteTree = useCallback(async () => {
      if (!sel) return;
      try {
        const memberSids = /* @__PURE__ */ new Set();
        try {
          if (structure && Array.isArray(structure.nodes)) {
            for (const n2 of structure.nodes) {
              if (n2 && typeof n2.sessionId === "string" && n2.sessionId) memberSids.add(n2.sessionId);
            }
            if (typeof structure.sessionId === "string" && structure.sessionId) memberSids.add(structure.sessionId);
          }
        } catch {
        }
        const v = await rpc("delete-tree", { workspace: sel.workspace, treeId: sel.treeId });
        setStructure(null);
        TreeClientStore.invalidateTree(sel.treeId);
        const removed = Array.isArray(v && v.removedSessions) ? v.removedSessions : [];
        for (const sid of removed) {
          if (typeof sid === "string" && sid) memberSids.add(sid);
        }
        memberSids.add(sel.treeId);
        for (const sid of memberSids) TreeClientStore.memberMemo.delete(sid);
        const n = Array.isArray(v && v.removedSessions) ? v.removedSessions.length : 0;
        flash(`树已删除：删除绑定会话 ${n} 个，根会话保留`);
        await loadTrees();
      } catch (e) {
        flash(String(e && e.message || e), true);
      }
    }, [rpc, sel, flash, loadTrees, structure]);
    const runDigestNow = useCallback(async () => {
      if (!sel) return;
      try {
        await rpc("run-digest", { workspace: sel.workspace, treeId: sel.treeId });
        flash("蒸馏完成（周期 digest/树记忆/项目记忆）");
      } catch (e) {
        flash(String(e && e.message || e), true);
      }
    }, [rpc, sel, flash]);
    const loadTree = useCallback(async (t, opts = {}) => {
      if (!t) {
        setStructure(null);
        return;
      }
      if (Number.isFinite(opts.rev) && !TreeClientStore.shouldFetchStructure(t.treeId, opts.rev)) {
        const cached = TreeClientStore.structCache.get(t.treeId);
        if (cached) {
          setStructure(cached);
          return;
        }
      }
      try {
        const v = await rpc("get-tree", { workspace: t.workspace, treeId: t.treeId });
        const s = v && v.structure ? v.structure : null;
        setStructure(s);
        TreeClientStore.recordStructure(t.treeId, s);
      } catch (e) {
        flash(String(e && e.message || e), true);
      }
    }, [rpc, flash]);
    useEffect(() => {
      void loadTrees();
    }, [loadTrees]);
    useEffect(() => {
      if (typeof log !== "function") return;
      const rsType = typeof remoteSession;
      const rsKeys = remoteSession && rsType === "object" ? Object.keys(remoteSession).slice(0, 10).join(",") : String(remoteSession);
      const spKeys = slotProps && typeof slotProps === "object" ? Object.keys(slotProps).slice(0, 10).join(",") : String(slotProps);
      log(`diag sid=${currentSid ? String(currentSid).slice(8, 16) : "null"} sel=${sel ? String(sel.treeId).slice(8, 16) : "null"} trees=${(trees || []).length} nodes=${structure ? (structure.nodes || []).length : "null"} rs=${rsType}[${rsKeys}] sp=[${spKeys}]`);
    }, [currentSid, sel, trees, structure, log, remoteSession]);
    useEffect(() => {
      const prev = TreeClientStore.prevSid;
      TreeClientStore.prevSid = currentSid || null;
      if (sel && sel.workspace) TreeClientStore.lastWs = sel.workspace;
      if (!prev || prev === currentSid) return;
      const ws = sel && sel.workspace || TreeClientStore.lastWs;
      if (!ws) return;
      rpc("release-card-session", { workspace: ws, sessionId: prev }).catch(() => {
      });
    }, [currentSid, sel, rpc]);
    const sweptWsRef = useRef(null);
    useEffect(() => {
      const ws = sel && sel.workspace;
      if (!ws || sweptWsRef.current === ws) return;
      sweptWsRef.current = ws;
      rpc("sweep-blank-card-sessions", { workspace: ws, currentSessionId: currentSid || null }).catch(() => {
      });
    }, [sel, rpc, currentSid]);
    useEffect(() => {
      if (!currentSid) {
        setSel(null);
        setPhase("idle");
        return;
      }
      const cached = TreeClientStore.selCache.get(currentSid);
      if (cached) {
        let t = TreeClientStore.selObj.get(currentSid);
        if (!t) {
          t = (trees || []).find((x) => x.treeId === cached.treeId) || { workspace: cached.workspace, treeId: cached.treeId, title: String(cached.treeId).slice(0, 12), workspaceTitle: cached.workspace };
          TreeClientStore.selObj.set(currentSid, t);
        }
        setSel(t);
        setPhase("member");
        TreeClientStore.setMemberMemo(currentSid);
        return;
      }
      if (!treesReady) {
        setPhase("resolving");
        return;
      }
      const root = (trees || []).find((x) => x.treeId === currentSid);
      if (root) {
        let t = TreeClientStore.selObj.get(currentSid);
        if (!t) {
          TreeClientStore.selObj.set(currentSid, root);
          t = root;
        }
        setSel(t);
        setPhase("member");
        TreeClientStore.setMemberMemo(currentSid);
        return;
      }
      if (TreeClientStore.isNonMember(currentSid)) {
        setSel(null);
        setPhase("nonmember");
        return;
      }
      setPhase("resolving");
      let cancelled = false;
      (async () => {
        try {
          let hit = null;
          try {
            hit = await memberQuery.query(currentSid);
          } catch {
            for (const t2 of trees || []) {
              try {
                const h2 = await rpc("node-of-session", { workspace: t2.workspace, sessionId: currentSid });
                if (h2 && h2.treeId) {
                  hit = { treeId: h2.treeId, workspace: t2.workspace, isRoot: h2.isRoot, nodeId: h2.nodeId };
                  break;
                }
              } catch {
              }
            }
          }
          if (cancelled) return;
          if (!hit || !hit.treeId) {
            TreeClientStore.markNonMember(currentSid);
            setSel(null);
            setPhase("nonmember");
            return;
          }
          const t = (trees || []).find((x) => x.treeId === hit.treeId) || { workspace: hit.workspace, treeId: hit.treeId, title: String(hit.treeId).slice(0, 12), workspaceTitle: hit.workspace };
          TreeClientStore.selObj.set(currentSid, t);
          if (typeof log === "function") log("member tree=" + String(hit.treeId).slice(8, 16) + " node=" + (hit.nodeId || "null"));
          setSel(t);
          setPhase("member");
          TreeClientStore.setMemberMemo(currentSid);
        } catch {
          if (!cancelled) setTimeout(() => setResolveTick((x) => x + 1), 2e3);
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [trees, treesReady, currentSid, rpc, log, resolveTick]);
    const [refreshTick, setRefreshTick] = useState(0);
    useEffect(() => {
      const fn = () => setRefreshTick((t) => t + 1);
      treeRefreshSubs.add(fn);
      return () => treeRefreshSubs.delete(fn);
    }, []);
    useEffect(() => {
      void loadTree(sel);
    }, [loadTree, sel, refreshTick]);
    useEffect(() => {
      if (!sel || !sel.treeId) return void 0;
      const treeId = sel.treeId;
      let probing = false;
      const iv = setInterval(() => {
        if (probing) return;
        probing = true;
        try {
          const observed = TreeClientStore.getObservedRev(treeId);
          if (observed === null) return;
          if (observed !== TreeClientStore.structRev.get(treeId)) {
            void loadTree(sel, { rev: observed });
          }
        } catch {
        } finally {
          probing = false;
        }
      }, 2e3);
      return () => clearInterval(iv);
    }, [sel, loadTree]);
    const refresh = useCallback(() => {
      TreeClientStore.clearNonMember();
      TreeClientStore.invalidateTreeCache();
      void loadTrees();
      void loadTree(sel, { force: true });
    }, [loadTrees, loadTree, sel]);
    useEffect(() => {
      if (!sel || !sel.treeId || structure) return;
      const cached = TreeClientStore.structCache.get(sel.treeId);
      if (cached) setStructure(cached);
    }, [sel, structure]);
    const currentNodeId = useMemo(() => {
      if (!structure || !currentSid) return null;
      const bySid = /* @__PURE__ */ new Map();
      for (const n of structure.nodes || []) if (n.sessionId) bySid.set(n.sessionId, n.id);
      return bySid.get(currentSid) || null;
    }, [structure, currentSid]);
    const createFrom = useCallback(async (nodeId, kind) => {
      if (!sel || !nodeId) return;
      try {
        const v = await rpc("create-node", { workspace: sel.workspace, treeId: sel.treeId, nodeId, kind });
        const title = v && v.node ? v.node.title : "?";
        flash(`已创建 ${kind === "child" ? "子卡" : kind === "parallel" ? "发散卡" : kind === "branching" ? "分支卡" : "总结卡"}：${title}${v && v.existed ? "（既有，已定位）" : ""}`);
        await loadTree(sel);
      } catch (e) {
        flash(String(e && e.message || e), true);
      }
    }, [rpc, sel, flash, loadTree]);
    const openNode = useCallback(async (nodeId) => {
      if (!sel || !nodeId) return;
      try {
        const v = await rpc("open-node", { workspace: sel.workspace, treeId: sel.treeId, nodeId, currentSessionId: currentSid });
        if (log) log("open-node " + nodeId + " → " + JSON.stringify(v && { sid: v.sessionId, self: v.selfHealed, attach: v.attach }));
        const sid = v && v.sessionId;
        if (log) log("nav sid=" + sid);
        if (sid) {
          TreeClientStore.selCache.set(sid, { treeId: sel.treeId, workspace: sel.workspace, nodeId });
          TreeClientStore.setMemberMemo(sid);
          navigate(sid);
        }
      } catch (e) {
        const m = String(e && e.message || e);
        if (log) log("openNode err " + m);
        flash(m, true);
      }
    }, [rpc, sel, flash, navigate]);
    const mutate = useCallback(async (nodeId, patch) => {
      if (!sel || !nodeId) return;
      try {
        await rpc("update-node", { workspace: sel.workspace, treeId: sel.treeId, nodeId, patch });
        await loadTree(sel);
      } catch (e) {
        flash(String(e && e.message || e), true);
      }
    }, [rpc, sel, flash, loadTree]);
    const setActive = useCallback(async (nodeId) => {
      if (!sel || !nodeId) return;
      try {
        await rpc("set-active", { workspace: sel.workspace, treeId: sel.treeId, nodeId });
        await loadTree(sel);
      } catch (e) {
        flash(String(e && e.message || e), true);
      }
    }, [rpc, sel, flash, loadTree]);
    const removeNode = useCallback(async (nodeId) => {
      if (!sel || !nodeId) return;
      try {
        await rpc("delete-node", { workspace: sel.workspace, treeId: sel.treeId, nodeId });
        setConfirmDel(null);
        flash("节点及后代已删除");
        await loadTree(sel);
      } catch (e) {
        flash(String(e && e.message || e), true);
      }
    }, [rpc, sel, flash, loadTree]);
    const linkCard = useCallback(async (nodeId, targetId, op) => {
      if (!sel || !nodeId || !targetId) return;
      try {
        await rpc(op === "unlink" ? "unlink-card" : "link-card", { workspace: sel.workspace, treeId: sel.treeId, nodeId, targetId });
        await loadTree(sel);
      } catch (e) {
        flash(String(e && e.message || e), true);
      }
    }, [rpc, sel, flash, loadTree]);
    const refreshDigestInfo = useCallback(async (ws) => {
      if (!ws) {
        setDigestInfo(null);
        return;
      }
      try {
        const v = await rpc("latest-digest", { workspace: ws });
        setDigestInfo(v || null);
      } catch {
        setDigestInfo(null);
      }
    }, [rpc]);
    useEffect(() => {
      if (sel && sel.workspace) void refreshDigestInfo(sel.workspace);
    }, [sel, refreshDigestInfo]);
    const genTitle = useCallback(async (nodeId) => {
      if (!sel || !sel.workspace || !sel.treeId) return;
      try {
        const r = await rpc("gen-card-title", { workspace: sel.workspace, treeId: sel.treeId, nodeId, force: true });
        if (r && r.ok) flash(`标题已更新：${r.title}（${r.via === "llm" ? "AI 生成" : "兜底截取"}）`);
        else if (r && r.reason === "no_content") flash("卡片还没有对话内容，无法生成标题", true);
        else if (r && r.reason === "root_not_allowed") flash("根节点标题走自动命名，不用 AI 生成", true);
        else flash(String(r && r.reason || "生成失败"), true);
        await loadTree(sel);
      } catch (e) {
        flash(String(e && e.message || e), true);
      }
    }, [rpc, sel, flash, loadTree]);
    const wrapRef = useRef(null);
    const [paneW, setPaneW] = useState(320);
    const [paneH, setPaneH] = useState(0);
    const roRef = useRef(null);
    const attachWrap = useCallback((el) => {
      wrapRef.current = el;
      if (roRef.current) {
        try {
          roRef.current.disconnect();
        } catch {
        }
        roRef.current = null;
      }
      if (!el) return;
      try {
        setPaneW(el.clientWidth || 320);
        setPaneH(el.clientHeight || 0);
      } catch {
      }
      if (typeof ResizeObserver !== "function") return;
      const ro = new ResizeObserver(() => {
        try {
          setPaneW(el.clientWidth || 320);
          setPaneH(el.clientHeight || 0);
        } catch {
        }
      });
      ro.observe(el);
      roRef.current = ro;
    }, []);
    const corrRef = useRef({ t: 0, n: 0 });
    useLayoutEffect(() => {
      const el = wrapRef.current;
      if (!el) return;
      const c = corrRef.current;
      const now = Date.now();
      if (now - c.t < 250 || c.n >= 8) return;
      const w = el.clientWidth || 320;
      const h2 = el.clientHeight || 0;
      if (w === paneW && h2 === paneH) return;
      c.t = now;
      c.n += 1;
      setPaneW(w);
      setPaneH(h2);
    });
    const [showEph, setShowEph] = useState(false);
    const [rootArchived, setRootArchived] = useState(false);
    const probeDiagRef = useRef(false);
    useEffect(() => {
      let stop = false;
      const tick = () => {
        try {
          const snap = typeof archivedProbe === "function" ? archivedProbe() : null;
          const nodesArr = structure && Array.isArray(structure.nodes) ? structure.nodes : Object.values(structure && structure.nodes || {});
          const rootNode = structure && structure.root ? nodesArr.find((n) => n && n.id === structure.root) : null;
          const rootSid = rootNode ? rootNode.sessionId : null;
          const arch = snap && Array.isArray(snap.archivedSessionIds) ? snap.archivedSessionIds : [];
          if (!stop) setRootArchived(!!(rootSid && arch.includes(rootSid)));
          if (!probeDiagRef.current) {
            probeDiagRef.current = true;
            setDiag("archived-probe " + (snap ? "ok archived=" + arch.length : "unavailable") + " rootSid=" + String(rootSid || "null").slice(8, 16));
          }
        } catch {
          if (!stop) setRootArchived(false);
        }
      };
      tick();
      const iv = setInterval(tick, 2e3);
      return () => {
        stop = true;
        clearInterval(iv);
      };
    }, [structure, archivedProbe]);
    const visStructure = useMemo(
      () => structure && !showEph ? { ...structure, nodes: treeVisibleNodes(structure.nodes, false) } : structure,
      [structure, showEph]
    );
    const ephCount = useMemo(() => treeEphCount(structure && structure.nodes), [structure]);
    const layout = useMemo(() => treeLayout(visStructure, paneW, currentNodeId, paneH), [visStructure, paneW, paneH, currentNodeId]);
    const panRef = useRef({ down: false, moved: false, sx: 0, sy: 0, sl: 0, st: 0 });
    const bRef = useRef(false);
    const recenterRef = useRef(null);
    const scrollCurrent = useCallback(() => {
      const el = wrapRef.current;
      if (!el || !currentNodeId) return;
      if (!layout.nodes.some((x) => x.id === currentNodeId)) return;
      bRef.current = true;
      try {
        const t = treeViewportTarget(layout, currentNodeId, el.clientWidth, el.clientHeight);
        el.scrollTo({ left: t.left, top: t.top, behavior: "smooth" });
      } catch {
      }
      setTimeout(() => {
        bRef.current = false;
      }, 500);
    }, [currentNodeId, layout]);
    const armRecenter = useCallback(() => {
      if (bRef.current) return;
      clearTimeout(recenterRef.current);
      recenterRef.current = setTimeout(scrollCurrent, 3e3);
    }, [scrollCurrent]);
    useEffect(() => {
      if (layout.nodes.length > 0) scrollCurrent();
    }, [currentNodeId, scrollCurrent, layout.nodes.length]);
    const restoredForRef = useRef(null);
    useLayoutEffect(() => {
      const treeId = sel && sel.treeId;
      if (!treeId || layout.nodes.length === 0 || !paneH) return;
      if (restoredForRef.current === treeId) return;
      const el = wrapRef.current;
      if (!el) return;
      const saved = TreeClientStore.viewport.get(treeId);
      const n0 = currentNodeId ? layout.nodes.find((x) => x.id === currentNodeId) : null;
      try {
        if (saved) {
          el.scrollLeft = Math.max(0, Math.min(saved.sl, el.scrollWidth - el.clientWidth));
          el.scrollTop = Math.max(0, Math.min(saved.st, el.scrollHeight - el.clientHeight));
        } else if (n0) {
          const t = treeViewportTarget(layout, currentNodeId, el.clientWidth, el.clientHeight);
          el.scrollLeft = Math.max(0, Math.min(t.left, el.scrollWidth - el.clientWidth));
          el.scrollTop = Math.max(0, Math.min(t.top, el.scrollHeight - el.clientHeight));
        }
        restoredForRef.current = treeId;
        if (typeof log === "function") log("viewport " + (saved ? "restored" : "centered") + " tree=" + String(treeId).slice(8, 16));
      } catch {
      }
    }, [sel, layout.nodes.length, currentNodeId, paneH, log]);
    const [hoveredId, setHoveredId] = useState(null);
    const [menu, setMenu] = useState(null);
    const nodeById = useMemo(() => {
      const m = /* @__PURE__ */ new Map();
      for (const n of structure && Array.isArray(structure.nodes) ? structure.nodes : []) m.set(n.id, n);
      return m;
    }, [structure]);
    const hoveredNode = hoveredId ? nodeById.get(hoveredId) : null;
    const hoveredPos = hoveredId ? layout.nodes.find((n) => n.id === hoveredId) : null;
    const clampMenu = (m) => {
      const w = typeof window !== "undefined" && window.innerWidth || 1200;
      const hh = typeof window !== "undefined" && window.innerHeight || 800;
      return Object.assign({}, m, {
        x: Math.max(0, Math.min(m.x, w - 160)),
        y: Math.max(0, Math.min(m.y, hh - 320))
      });
    };
    const menuRef = useRef(null);
    useEffect(() => {
      if (!menu) return void 0;
      const h2 = (e) => {
        if (e.button !== 0) return;
        if (menuRef.current && !menuRef.current.contains(e.target)) setMenu(null);
      };
      document.addEventListener("mousedown", h2, true);
      return () => document.removeEventListener("mousedown", h2, true);
    }, [menu]);
    return h(
      "div",
      { className: "dsh-tree-panel", "data-panel": PANEL_KEY },
      // 悬浮层：顶部控件与消息行不占画布布局高度——若它们异步逐个出现/消失会
      // 挤压 flex 画布容器恒变尺寸（画布高→svg 高/居中/滚动重算 = 重载/切换时画布剧烈抖）。
      // absolute 悬浮 + pointer-events 治理：列透明放行、子控件恢复可点，命中区与布局一致。
      h(
        "div",
        { className: "dsh-tree-overlay" },
        h(
          "div",
          { className: "dsh-tree-head" },
          h(TreeIcon),
          h("span", { className: "dsh-tree-title" }, PANEL_LABEL),
          // 树切换=根 session tab 切换：去掉树选择器，
          // 面板只显示当前会话（若为根）对应的树。
          h("button", { type: "button", className: "dsh-tree-act", title: "刷新树", onClick: refresh }, "刷新"),
          // 删树入口收敛根节点右键菜单（菜单内二次确认）。
          sel ? h("button", {
            type: "button",
            className: "dsh-tree-act" + (showEph ? " dsh-tree-act-on" : ""),
            title: showEph ? "隐藏临时卡（画布上的旁问临时节点；隐藏态卡片仍归旁问小窗管）" : "显示临时卡（画布上的旁问临时节点；显示态右键菜单可删）",
            onClick: () => setShowEph((v) => !v)
          }, `临时卡·${ephCount}`) : null,
          sel ? h("span", { className: "dsh-tree-meta" }, `${treeVisibleNodes(structure && structure.nodes, showEph).length} 节点`) : null
        ),
        digestInfo ? h("div", { className: "dsh-tree-msg", style: { opacity: 0.7 } }, `最新蒸馏：${digestInfo.title}（${digestInfo.createdAt}）`) : null,
        msg ? h("div", { className: "dsh-tree-msg" + (err ? " dsh-tree-msg-err" : "") }, msg) : null,
        // 基于当前会话的操作条。
        h(
          "div",
          { className: "dsh-tree-opbar" },
          h(ActionBtn, { label: "子卡", title: "创建子卡（depth+1，物化会话并跳转）", disabled: !currentNodeId, onClick: () => void createFrom(currentNodeId, "child") }),
          h(ActionBtn, { label: "发散", title: "创建发散卡（同源同层，不继承层级）", disabled: !currentNodeId, onClick: () => void createFrom(currentNodeId, "parallel") }),
          h(ActionBtn, { label: "分支", title: "创建分支卡（默认继承到源卡末条消息；START=首条前分叉不继承）", disabled: !currentNodeId, onClick: () => void createFrom(currentNodeId, "branching") }),
          h(ActionBtn, { label: "总结", title: "创建总结卡（每卡至多一个；总结卡不可派生）", disabled: !currentNodeId, onClick: () => void createFrom(currentNodeId, "summary") }),
          h(ActionBtn, { label: "蒸馏", title: "蒸馏树（digest 周期摘要+树记忆+项目记忆）", disabled: !sel, onClick: () => void runDigestNow() })
        ),
        // 归档横幅：根 session 归档=树归档（纯推导，client 读 workspace 快照）。
        sel && rootArchived ? h("div", { className: "dsh-tree-msg" }, "根 session 已归档，树归档：在 DSH 取消归档根 session 可恢复（归档期间画布隐藏）。") : null,
        // 真非成员会话（不属于任何树）：现有树列表（跳根 tab，发现性）。
        // 成员会话由 sel 派生（tree-of-session 反查）渲染整树，不走这里。
        // 新建树入口已移除。
        // 非树 session 开树 tab=居中一行字提示。
        // 确证非成员（phase）才画：resolving 期不画此句——节点切换不再闪一瞬非树文案。
        phase === "nonmember" ? h("div", { className: "dsh-tree-msg", style: { textAlign: "center" } }, "该对话不是树状思考模式。") : null,
        sel && layout.nodes.length === 0 ? h("div", { className: "dsh-tree-empty" }, "当前树为空。") : null
      ),
      // 画布：
      // 详细信息=悬停卡；操作=右键菜单；顶部按钮（head/opbar）暂不改。
      sel && !rootArchived && layout.nodes.length > 0 ? h(
        "div",
        {
          className: "dsh-tree-canvas-wrap",
          ref: attachWrap,
          // 视口记忆：滚动/拖拽即存位置（treeId 为键）；拖拽直赋 scrollLeft 也触发 scroll 事件。
          onScroll: (e) => {
            try {
              const tid = sel && sel.treeId;
              if (tid && e && e.target) TreeClientStore.viewport.set(tid, { sl: e.target.scrollLeft || 0, st: e.target.scrollTop || 0 });
            } catch {
            }
            armRecenter();
          },
          onMouseDown: (e) => {
            const el = wrapRef.current;
            if (!el) return;
            panRef.current = { down: true, moved: false, sx: e.pageX - el.offsetLeft, sy: e.pageY - el.offsetTop, sl: el.scrollLeft, st: el.scrollTop };
          },
          onMouseMove: (e) => {
            const p = panRef.current, el = wrapRef.current;
            if (!p.down || !el) return;
            e.preventDefault();
            const dx = e.pageX - el.offsetLeft - p.sx, dy = e.pageY - el.offsetTop - p.sy;
            if (Math.abs(dx) > 5 || Math.abs(dy) > 5) p.moved = true;
            el.scrollLeft = p.sl - dx;
            el.scrollTop = p.st - dy;
            armRecenter();
          },
          onMouseUp: () => {
            panRef.current.down = false;
          },
          onMouseLeave: () => {
            panRef.current.down = false;
          },
          onClickCapture: (e) => {
            if (panRef.current.moved) {
              e.stopPropagation();
              panRef.current.moved = false;
            }
          }
        },
        h(TreeCanvas, {
          layout,
          nodeById,
          currentNodeId,
          hoveredId,
          onHover: setHoveredId,
          onOpen: (id) => {
            setHoveredId(null);
            void openNode(id);
          },
          onMenu: (id, x, y) => setMenu({ nodeId: id, x, y }),
          wrapRef,
          // overlay（悬停卡/重命名浮卡）放滚动容器内：节点坐标=svg 空间，随内容滚动对齐
          overlay: h(
            React.Fragment,
            null,
            // 悬停详情卡（鼠标悬浮才显示详细信息）
            hoveredNode && hoveredPos && (!renaming || renaming.nodeId !== hoveredNode.id) ? h(
              "div",
              {
                className: "dsh-tree-hovercard",
                style: { left: hoveredPos.x, top: hoveredPos.y + nodeRadius(hoveredNode.displayKind || layoutKind(hoveredNode)) + 16 }
              },
              h("div", { style: { fontWeight: 600, fontSize: 12 } }, hoveredNode.title || hoveredNode.id),
              // Hover card shows only title + nature ( user ruling "no need for inherits-from-xxx"); source/state info all removed.
              h("div", { style: { opacity: 0.75 } }, KIND_LABEL[kindOfDisplay(hoveredNode)] || "")
            ) : null,
            // 重命名浮卡（原行内 input 迁到节点位）
            renaming && (() => {
              const p = layout.nodes.find((n) => n.id === renaming.nodeId);
              if (!p) return null;
              const commitRename = () => {
                const cur = (nodeById.get(renaming.nodeId) || {}).title;
                const next = renaming.value.trim() || cur;
                const patch = { title: next };
                if (next !== cur) patch.manual = true;
                void mutate(renaming.nodeId, patch);
                setRenaming(null);
              };
              return h(
                "div",
                { className: "dsh-tree-rename-card", style: { left: p.x, top: p.y + 14 } },
                h("input", {
                  autoFocus: true,
                  className: "dsh-tree-rename",
                  value: renaming.value,
                  onChange: (e) => setRenaming({ nodeId: renaming.nodeId, value: e.target.value }),
                  onClick: (e) => e.stopPropagation(),
                  onKeyDown: (e) => {
                    if (e.key === "Enter") {
                      commitRename();
                    }
                    if (e.key === "Escape") setRenaming(null);
                  },
                  onBlur: () => {
                    commitRename();
                  }
                })
              );
            })()
          )
        }),
        // 节点右键菜单（操作收口；veil 点击关闭）——**viewport fixed + z-45**（旧 wrap 内 absolute z-40
        // 被祖先 stacking context 压到 veil z-35 之下=点击被 veil 截的根因）：
        // 坐标=clientX/clientY 视口系（fixed）+ viewport clamp；z-45>veil z-35 跳出 wrap 祖先 context。
        menu ? h(TreeContextMenu, {
          menu: clampMenu(menu),
          node: nodeById.get(menu.nodeId),
          structure,
          confirmDel,
          menuRef,
          onClose: () => {
            setMenu(null);
            setConfirmDel(null);
          },
          onOpen: openNode,
          onMutate: mutate,
          onGenTitle: genTitle,
          onRemove: removeNode,
          onSetActive: setActive,
          onCreate: (id, kind) => {
            setMenu(null);
            void createFrom(id, kind);
          },
          onRename: (id) => {
            setMenu(null);
            setRenaming({ nodeId: id, value: (nodeById.get(id) || {}).title || "" });
          },
          onAskDel: (id) => setConfirmDel(id),
          onDelTree: () => {
            void deleteTree();
          },
          onLink: (id, t) => {
            setMenu(null);
            void linkCard(id, t, "link");
          },
          onUnlink: (id, t) => {
            setMenu(null);
            void linkCard(id, t, "unlink");
          }
        }) : null
      ) : null
    );
  }

  // client/src/components/tree-err-boundary.js
  var TreeErrBoundary = null;
  lateInits.push(() => {
    TreeErrBoundary = class TreeErrBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { err: null };
      }
      componentDidCatch(err) {
        try {
          this.setState({ err });
        } catch {
        }
      }
      render() {
        if (this.state.err) {
          return h(
            "div",
            { style: { color: "var(--dsw-alias-state-error-primary, #e5534b)", fontSize: 11, padding: 6, whiteSpace: "pre-wrap" } },
            "TreePanel render err: " + String(this.state.err && this.state.err.message || this.state.err)
          );
        }
        return this.props.children;
      }
    };
  });

  // client/src/sideask-process.js
  var SIDEASK_PROCESS_LABELS = {
    read: "已读取文件",
    readImage: "已读取图片",
    write: "已写入文件",
    search: "已搜索代码",
    edit: "修改了文件",
    commands: "执行了命令",
    code: "运行了代码",
    webSearch: "已搜索网页",
    webFetch: "已访问网页",
    subagents: "已协调子智能体",
    plan: "更新了计划",
    questions: "向用户提出了问题",
    tools: "已调用工具",
    thinking: "已完成分析"
  };
  function sideAskActivityKind(name) {
    const n = String(name || "");
    if (n === "read") return "read";
    if (n === "read_image") return "readImage";
    if (n === "grep" || n === "glob" || n.endsWith("_inspect")) return "search";
    if (n === "write") return "write";
    if (n === "edit" || n === "apply_patch") return "edit";
    if (["bash", "pwsh", "exec_command", "write_stdin"].includes(n) || n.startsWith("terminal_")) return "commands";
    if (n === "run_code" || n === "cua_run_code") return "code";
    if (n === "web_search") return "webSearch";
    if (n === "web_fetch") return "webFetch";
    if (n === "subagent" || n.startsWith("subagent_")) return "subagents";
    if (["todo_write", "create_goal", "update_goal", "get_goal"].includes(n)) return "plan";
    if (n === "ask_user_question" || n === "request_user_input") return "questions";
    return "tools";
  }
  function sideAskGroupTitle(names) {
    const counts = /* @__PURE__ */ new Map();
    for (const n of names || []) {
      const k = sideAskActivityKind(n);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    const labels = ranked.slice(0, 3).map(([k]) => SIDEASK_PROCESS_LABELS[k] || SIDEASK_PROCESS_LABELS.tools);
    const first = labels[0];
    if (first === void 0) return SIDEASK_PROCESS_LABELS.thinking;
    if (labels.length === 1) return first;
    const cont = (s) => s.charAt(0).toLowerCase() + s.slice(1);
    if (labels.length === 2) {
      const shared = first.startsWith("已") && labels[1].startsWith("已");
      return first + "并" + cont(shared ? labels[1].slice(1) : labels[1]);
    }
    const title = [first, ...labels.slice(1).map(cont)].join("，");
    return ranked.length > 3 ? title + "等" : title;
  }
  function sideAskStripSignature(text) {
    const t = String(text ?? "");
    if (t[0] !== "<") return t;
    const opening = "<signature>";
    if (opening.startsWith(t)) return "";
    if (!t.startsWith(opening)) return t;
    const closing = "</signature>";
    const end = t.indexOf(closing, opening.length);
    if (end === -1) return "";
    let start = end + closing.length;
    while (start < t.length) {
      if (t[start] === "\n") start++;
      else if (t[start] === "\r" && t[start + 1] === "\n") start += 2;
      else break;
    }
    return t.slice(start);
  }
  function sideAskFirstLine(text) {
    const i = text.indexOf("\n");
    return i === -1 ? text : text.slice(0, i);
  }
  function sideAskLatestParagraphFirstLine(text) {
    let summary = "";
    let paragraphStart = 0;
    const separator = /\r?\n(?:[\t ]*\r?\n)+/g;
    while (true) {
      const next = separator.exec(text);
      const paragraphEnd = next === null ? text.length : next.index + next[0].indexOf("\n");
      const newline = text.indexOf("\n", paragraphStart);
      if (newline !== -1 && newline <= paragraphEnd) {
        const candidate = text.slice(paragraphStart, newline).trim();
        if (candidate !== "") summary = candidate;
      }
      if (next === null) return summary;
      paragraphStart = next.index + next[0].length;
    }
  }
  function sideAskReasoningSummary(reasoning, running) {
    const t = sideAskStripSignature(reasoning).replaceAll("**", "");
    return running ? sideAskLatestParagraphFirstLine(t) : sideAskFirstLine(t);
  }
  function sideAskToolName(m) {
    const t = String(m && m.text || "");
    return t.startsWith("🔧 ") ? t.slice(2).trim() : t.trim();
  }
  function sideAskProcessView(msgs, answering) {
    const list = Array.isArray(msgs) ? msgs : [];
    const textOf = (m) => typeof m.text === "string" && m.text ? m.text : (Array.isArray(m.content) ? m.content : []).filter((p) => p && p.type === "text" && typeof p.text === "string").map((p) => p.text).join("\n");
    let lastToolIdx = -1;
    for (let i = 0; i < list.length; i++) {
      if (list[i] && list[i].role === "tool") lastToolIdx = i;
    }
    let finalText = "";
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (!m || m.role !== "assistant") continue;
      if (lastToolIdx !== -1 && i < lastToolIdx) continue;
      const t = textOf(m);
      if (t.trim()) finalText = t;
    }
    const stream = [];
    let group = null;
    const thinks = [];
    for (const m of list) {
      if (!m) continue;
      if (m.role === "tool") {
        if (!group) {
          group = { kind: "tools", names: [] };
          stream.push(group);
        }
        group.names.push(sideAskToolName(m));
      } else {
        group = null;
        if (m.role === "assistant") {
          const r = typeof m.reasoning === "string" ? m.reasoning : "";
          if (r.trim()) {
            stream.push({ kind: "think" });
            thinks.push(r);
          }
        }
      }
    }
    const aggregated = thinks.join("\n\n");
    let row = null;
    if (answering) {
      const last = stream[stream.length - 1];
      if (last && last.kind === "think") row = { kind: "think", reasoning: aggregated, streaming: true };
      else if (last) row = { kind: "tools", names: last.names.slice(), title: sideAskGroupTitle(last.names), streaming: true };
    } else {
      if (aggregated.trim()) row = { kind: "think", reasoning: aggregated, streaming: false };
      else {
        const groups = stream.filter((e) => e.kind === "tools");
        const g = groups[groups.length - 1];
        if (g) row = { kind: "tools", names: g.names.slice(), title: sideAskGroupTitle(g.names), streaming: false };
      }
    }
    return { finalText, row, aggregated };
  }
  function sideAskTopKind(names) {
    const counts = /* @__PURE__ */ new Map();
    for (const n of names || []) {
      const k = sideAskActivityKind(n);
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    let best = "tools";
    let bc = -1;
    for (const [k, c] of counts) if (c > bc) {
      bc = c;
      best = k;
    }
    return best;
  }

  // client/src/sideask-live.js
  function sideAskMergeView(logView, live, answering) {
    const log = logView || { finalText: "", row: null, aggregated: "" };
    const lv = live && typeof live === "object" ? live : null;
    if (!answering || !lv) return { finalText: log.finalText, row: log.row, aggregated: log.aggregated, liveActive: false };
    const liveReasoning = typeof lv.reasoning === "string" ? lv.reasoning.trim() : "";
    const liveText = typeof lv.text === "string" ? lv.text : "";
    const liveActive = Boolean(liveReasoning || liveText.trim());
    let row = log.row;
    if (liveReasoning) {
      const base = typeof log.aggregated === "string" ? log.aggregated : "";
      row = { kind: "think", reasoning: base ? base + "\n\n" + lv.reasoning : lv.reasoning, streaming: true };
    } else if (row && row.kind === "think") {
      row = { ...row, streaming: true };
    }
    const finalText = liveText.trim() ? liveText : log.finalText;
    return { finalText, row, aggregated: log.aggregated, liveActive };
  }

  // client/src/components/sideask-process-row.js
  function SideAskProcessRow({ row, thinkOpen, onToggleThink }) {
    const running = row.streaming === true;
    if (row.kind === "think") {
      const clean = sideAskStripSignature(row.reasoning);
      if (!clean.trim()) return null;
      const summary = sideAskReasoningSummary(row.reasoning, running);
      const titleEl2 = h("span", { className: "dsh-tree-spr-title" }, "思考");
      const summaryEl = !thinkOpen && summary ? [
        h("span", { className: "dsh-tree-spr-sep", "data-shimmer-decoration": "", "aria-hidden": true }),
        h("span", { className: "dsh-tree-spr-summary" + (running ? " streaming" : "") }, summary)
      ] : null;
      const textEl = SHIMMER ? h(SHIMMER, { active: running }, [titleEl2, summaryEl]) : h("span", { className: "dsh-tree-spr-text" }, [titleEl2, summaryEl]);
      return h(
        "div",
        { className: "dsh-tree-spr" },
        h(
          "div",
          {
            className: "dsh-tree-spr-row expandable",
            role: "button",
            "aria-expanded": thinkOpen,
            onClick: onToggleThink
          },
          h(
            "span",
            { className: "dsh-tree-spr-lead" },
            thinkOpen ? sideAskIconEl("chevronUp") : [
              h("span", { className: "dsh-tree-spr-idle" }, sideAskIconEl("think")),
              h("span", { className: "dsh-tree-spr-chev" }, sideAskIconEl("chevronDown"))
            ]
          ),
          textEl
        ),
        thinkOpen ? h(
          "div",
          { className: "dsh-tree-spr-body" },
          MD_TEXT ? h(MD_TEXT, { text: clean, streaming: running, labels: BUBBLE_MD_LABELS, variant: "compact" }) : h("span", { style: { whiteSpace: "pre-wrap" } }, clean)
        ) : null
      );
    }
    const titleEl = h("span", { className: "dsh-tree-spr-title" }, row.title);
    return h(
      "div",
      { className: "dsh-tree-spr" },
      h(
        "div",
        { className: "dsh-tree-spr-row" },
        h("span", { className: "dsh-tree-spr-lead" }, sideAskKindIconEl(sideAskTopKind(row.names))),
        SHIMMER ? h(SHIMMER, { active: running }, titleEl) : titleEl
      )
    );
  }

  // client/src/components/sideask-bubble.js
  function SideAskBubble({ bubble, store, rpc, onToast, navigate, onPromote, onOpenPromoteMenu }) {
    const [snap, setSnap] = useState({ msgs: [], turnEnded: false });
    const [state, setState] = useState(bubble.state || "answering");
    const collapsed = bubble.collapsed === true;
    const toggleCollapsed = () => store.update(bubble.id, { collapsed: !collapsed });
    const [thinkOpen, setThinkOpen] = useState(false);
    useEffect(() => {
      let stop = false;
      let emptyPolls = 0;
      const iv = setInterval(async () => {
        if (stop) return;
        try {
          const v = await rpc("get-session-messages", { sessionId: bubble.sessionId });
          let live = null;
          try {
            live = await rpc("sideask-live", { sessionId: bubble.sessionId });
          } catch {
            live = null;
          }
          if (stop) return;
          const msgs = Array.isArray(v && v.messages) ? v.messages : [];
          setSnap({ msgs, turnEnded: !!(v && v.turnEnded), live });
          const view2 = sideAskMergeView(sideAskProcessView(msgs, true), live, true);
          if (v && v.turnEnded) {
            setState(view2.finalText ? "done" : "error");
            clearInterval(iv);
            return;
          }
          if (view2.finalText || view2.row || view2.liveActive) emptyPolls = 0;
          else {
            emptyPolls += 1;
            if (emptyPolls >= 300) {
              setState("error");
              clearInterval(iv);
            }
          }
        } catch {
        }
      }, 350);
      return () => {
        stop = true;
        clearInterval(iv);
      };
    }, [bubble.sessionId]);
    const promote = async (kind = "child") => {
      if (typeof onPromote === "function") {
        await onPromote(kind);
        return;
      }
      try {
        await rpc("side-ask/promote", { workspace: bubble.workspace, treeId: bubble.treeId, nodeId: bubble.nodeId, kind });
        if (kind === "branch" && onToast) onToast("已升格为分支卡（仅拓扑变更；已物化卡不注入来源历史）");
        store.remove(bubble.id);
        requestTreeRefresh();
      } catch (e) {
        if (onToast) onToast(String(e && e.message || e));
      }
    };
    const close = async () => {
      if (bubble.ephemeral !== false && bubble.nodeId) {
        try {
          await rpc("side-ask/dispose", { workspace: bubble.workspace, treeId: bubble.treeId, nodeId: bubble.nodeId });
        } catch (e) {
          setDiag("sideask dispose err: " + String(e && e.message || e));
          store.update(bubble.id, { state: "error", text: "临时卡删除失败（可重试关闭）：" + String(e && e.message || e) });
          return;
        }
      }
      store.remove(bubble.id);
      requestTreeRefresh();
    };
    const view = sideAskMergeView(sideAskProcessView(snap.msgs, state === "answering"), snap.live, state === "answering");
    const finalText = view.finalText;
    const row = view.row;
    const stripped = (finalText || "").replace(/```terms\s*\n[\s\S]*?```/g, "").replace(/@@([^@\n]+)@@/gu, "$1");
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(stripped);
        if (onToast) onToast("答案已复制");
      } catch {
      }
    };
    return h(
      "div",
      { className: "dsh-tree-btw" },
      h(
        "div",
        { className: "dsh-tree-btw-head" },
        h("span", { className: "dsh-tree-btw-title", title: bubble.title }, bubble.title || "旁问"),
        // 状态文字让位过程行：有过程行时行本身传达活动（扫光），head 只在
        // 空窗（无任何过程事件）或错误态显示（行内对齐基线不变）。
        state === "error" || state === "answering" && !row ? h("span", { className: "dsh-tree-btw-state" }, state === "answering" ? "回答中…" : "删除失败（可重试关闭）") : null,
        h(
          "div",
          { className: "dsh-tree-btw-actions" },
          bubble.ephemeral !== false ? h(
            "span",
            { className: "dsh-tree-promote-group" },
            h("button", { className: "dsh-tree-act", type: "button", onClick: () => promote("child"), title: "升格为当前节点的子卡" }, "升格为子卡"),
            h("button", {
              className: "dsh-tree-act dsh-tree-promote-more",
              type: "button",
              title: "更多升格方式",
              "aria-label": "更多升格方式",
              "aria-haspopup": "menu",
              onClick: (e) => {
                if (typeof onOpenPromoteMenu === "function") onOpenPromoteMenu(e.currentTarget, bubble);
              }
            }, "⋯")
          ) : null,
          h("button", { className: "dsh-tree-act", type: "button", onClick: copy, title: "复制答案" }, "复制"),
          h("button", { className: "dsh-tree-act", type: "button", onClick: toggleCollapsed, title: collapsed ? "展开" : "折叠" }, collapsed ? "展开" : "折叠"),
          //  关闭语义只给临时卡（=删临时 session+节点）与错误窗（无节点，只隐藏）；
          // 升格后卡小窗无关闭/删除（升格即窗隐去+树面板访问节点继续对话，删除走树面板）。
          //  手误丢 '关闭' child 致空胶囊已补（教训：括号修复类编辑 children 完整保留）。
          bubble.ephemeral !== false || !bubble.nodeId ? h("button", { className: "dsh-tree-act dsh-tree-danger", type: "button", onClick: close, title: bubble.ephemeral !== false ? "关闭并删除临时卡" : "关闭窗口" }, "关闭") : null
        )
      ),
      //  过程行（单行轮换：思考聚合行/工具组行）+ 正文=最终回复；不可用回落纯文本 pre-wrap。
      collapsed ? null : h(
        "div",
        null,
        row ? h(SideAskProcessRow, { row, thinkOpen, onToggleThink: () => setThinkOpen((v) => !v) }) : null,
        h(
          "div",
          { className: "dsh-tree-btw-body" + (MD_TEXT ? "" : " dsh-tree-btw-body--plain") },
          MD_TEXT && stripped ? h(MD_TEXT, { text: stripped, streaming: state === "answering" && view.liveActive === true, labels: BUBBLE_MD_LABELS, textInteractionSource: true }) : stripped || (state === "answering" && !row ? "等待回答…" : "")
        )
      )
    );
  }

  // client/src/components/sideask-dock.js
  function SideAskDock({ store, rpc, onToast, getSession, navigate }) {
    const [, bump] = useState(0);
    useEffect(() => store.subscribe(() => bump((t) => t + 1)), [store]);
    const [promoteMenu, setPromoteMenu] = useState(null);
    useEffect(() => {
      if (!promoteMenu) return void 0;
      const el = document.createElement("div");
      el.className = "dsh-tree-menu dsh-tree-promote-menu";
      el.setAttribute("role", "menu");
      el.style.position = "fixed";
      const mkItem = (label, kind) => {
        const b = document.createElement("button");
        b.type = "button";
        b.setAttribute("role", "menuitem");
        b.textContent = label;
        b.addEventListener("click", (ev) => {
          ev.stopPropagation();
          void promoteTo(promoteMenu.bubble, kind);
        });
        return b;
      };
      el.append(mkItem("升格为发散卡", "divergent"), mkItem("升格为分支卡", "branch"));
      document.body.append(el);
      const r = promoteMenu.rect;
      const w = el.offsetWidth || 132;
      const h2 = el.offsetHeight || 68;
      const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
      const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), Math.max(8, vw - w - 8));
      const top = Math.max(8, r.top - h2 - 6);
      el.style.left = left + "px";
      el.style.top = top + "px";
      const onDown = (e) => {
        if (el.contains(e.target)) return;
        setPromoteMenu(null);
      };
      const onKey = (e) => {
        if (e && e.key === "Escape") setPromoteMenu(null);
      };
      const close = () => setPromoteMenu(null);
      document.addEventListener("mousedown", onDown, true);
      document.addEventListener("keydown", onKey, true);
      window.addEventListener("resize", close);
      window.addEventListener("scroll", close, true);
      return () => {
        try {
          el.remove();
        } catch {
        }
        document.removeEventListener("mousedown", onDown, true);
        document.removeEventListener("keydown", onKey, true);
        window.removeEventListener("resize", close);
        window.removeEventListener("scroll", close, true);
      };
    }, [promoteMenu]);
    const promoteTo = async (bubble, kind) => {
      setPromoteMenu(null);
      if (!bubble) return;
      try {
        await rpc("side-ask/promote", { workspace: bubble.workspace, treeId: bubble.treeId, nodeId: bubble.nodeId, kind });
        if (kind === "branch" && onToast) onToast("已升格为分支卡（仅拓扑变更；已物化卡不注入来源历史）");
        store.remove(bubble.id);
        requestTreeRefresh();
      } catch (e) {
        if (onToast) onToast(String(e && e.message || e));
      }
    };
    const openPromoteMenu = (anchor, bubble) => {
      if (!anchor || !bubble) return;
      const r = anchor.getBoundingClientRect();
      setPromoteMenu((prev) => prev && prev.bubble && prev.bubble.id === bubble.id ? null : { bubble, rect: { left: r.left, right: r.right, top: r.top, width: r.width, height: r.height } });
    };
    const [, bumpSid] = useState(0);
    const [sidReady, setSidReady] = useState(false);
    useEffect(() => {
      const iv = setInterval(() => bumpSid((t) => t + 1), sidReady ? 1500 : 300);
      return () => clearInterval(iv);
    }, [sidReady]);
    useEffect(() => {
      try {
        for (const b of store.list()) store.update(b.id, { collapsed: true });
      } catch {
      }
    }, []);
    let curSid = null;
    try {
      curSid = sidFrom(typeof getSession === "function" ? getSession() : void 0);
    } catch {
    }
    useEffect(() => {
      if (curSid) setSidReady(true);
    }, [curSid]);
    const [syncTick, setSyncTick] = useState(0);
    useEffect(() => {
      const fn = () => setSyncTick((t) => t + 1);
      treeRefreshSubs.add(fn);
      return () => treeRefreshSubs.delete(fn);
    }, []);
    useEffect(() => {
      setDiag("sideask reconcile effect curSid=" + curSid);
      if (!curSid) return void 0;
      let stop = false;
      (async () => {
        try {
          const t = await memberQuery.query(curSid);
          if (stop) return;
          if (!t || !t.treeId) {
            for (const b of store.list()) if (b.nodeId) store.remove(b.id);
            return;
          }
          const g = await rpc("get-tree", { workspace: t.workspace, treeId: t.treeId });
          if (stop) return;
          const nodes = g && g.structure && g.structure.nodes || [];
          const n = await rpc("node-of-session", { workspace: t.workspace, sessionId: curSid });
          if (stop) return;
          const rootNd = nodes.find((x) => x && x.kind === "root");
          const curNid = n && n.nodeId || (n && n.isRoot && rootNd ? rootNd.id : null);
          const eph = nodes.filter((x) => x && x.ephemeral === true && curNid && x.parallelSourceId === curNid);
          setDiag("sideask reconcile curNid=" + curNid + " eph=" + eph.map((x) => x.id).join(",") + " store=" + store.list().map((b) => b.id).join(","));
          const have = new Map(store.list().map((b) => [b.nodeId, b]));
          for (const nd of eph) {
            if (!have.has(nd.id)) {
              store.add({
                id: String(nd.id),
                nodeId: nd.id,
                sessionId: nd.sessionId || null,
                workspace: t.workspace,
                treeId: t.treeId,
                title: String(nd.title || "").replace(/^旁问 · /, ""),
                ephemeral: true,
                state: "answering",
                text: "",
                collapsed: true
              });
            } else if (have.get(nd.id).sessionId !== (nd.sessionId || null)) {
              store.update(have.get(nd.id).id, { sessionId: nd.sessionId || null });
            }
          }
          for (const b of store.list()) {
            if (b.nodeId && !eph.some((nd) => nd.id === b.nodeId)) store.remove(b.id);
          }
        } catch {
          if (!stop) setTimeout(() => setSyncTick((t) => t + 1), 3e3);
        }
      })();
      return () => {
        stop = true;
      };
    }, [curSid, syncTick]);
    const items = store.list();
    if (!items.length) return null;
    return h(
      "div",
      { className: "dsh-tree-btw-dock" },
      items.map((b) => h(SideAskBubble, {
        key: b.id,
        bubble: b,
        store,
        rpc,
        onToast,
        navigate,
        onPromote: (kind) => promoteTo(b, kind),
        onOpenPromoteMenu: openPromoteMenu
      }))
    );
  }

  // client/src/components/tree-sideask-menu.js
  function TreeSideAskMenu({ readText, dismiss, clearSelection }) {
    const [member, setMember] = useState(memberMemoInit);
    useEffect(() => {
      let off = false;
      void checkTreeMember().then((m) => {
        if (!off) setMember(m);
      });
      return () => {
        off = true;
      };
    }, []);
    const ask = () => {
      const text = typeof readText === "function" ? readText() : null;
      if (text === null || !String(text).trim()) {
        if (typeof dismiss === "function") dismiss();
        return;
      }
      const kind = markedTermKind();
      if (typeof clearSelection === "function") clearSelection();
      if (typeof dismiss === "function") dismiss();
      void sideAskRunner(text, kind);
    };
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(String((typeof readText === "function" ? readText() : "") || ""));
        sideAskToast("已复制");
      } catch {
      }
      if (typeof dismiss === "function") dismiss();
    };
    return h(
      "div",
      { className: "dsh-tree-sam" },
      h("button", {
        type: "button",
        className: "dsh-tree-sam-item dsh-tree-sam-main",
        disabled: member === false,
        onPointerDown: (e) => e.preventDefault(),
        onClick: ask,
        title: member === false ? "旁问仅树状思考模式可用" : "建临时卡并自动旁问（选区落在行内代码内按词处理）"
      }, "旁问 · 临时卡"),
      h("button", { type: "button", className: "dsh-tree-sam-item", onPointerDown: (e) => e.preventDefault(), onClick: copy, title: "复制选区" }, "复制")
    );
  }

  // client/src/components/tree-sideask-pill.js
  function TreeSideAskPillAction({ readText, clearSelection, dismiss }) {
    const [member, setMember] = useState(memberMemoInit);
    useEffect(() => {
      let off = false;
      void checkTreeMember().then((m) => {
        if (!off) setMember(m);
      });
      return () => {
        off = true;
      };
    }, []);
    if (member !== true) return null;
    const ask = () => {
      const text = typeof readText === "function" ? readText() : null;
      if (text === null || !String(text).trim()) {
        if (typeof dismiss === "function") dismiss();
        return;
      }
      const kind = markedTermKind();
      if (typeof clearSelection === "function") clearSelection();
      if (typeof dismiss === "function") dismiss();
      void sideAskRunner(text, kind);
    };
    return h("button", { type: "button", className: "dsh-tree-sam-pill", onPointerDown: (e) => e.preventDefault(), onClick: ask, title: "旁问：对选区建临时卡并自动提问" }, "旁问");
  }

  // client/src/terms.js
  function parseTerms(code) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const rawLine of String(code ?? "").split(/\r?\n/)) {
      let t = rawLine.trim();
      if (!t) continue;
      t = t.replace(/^@@\s*([\s\S]+?)\s*@@$/u, "$1").replace(/^==\s*([\s\S]+?)\s*==$/u, "$1").trim();
      if (!t || t.length > 60) continue;
      if (seen.has(t)) continue;
      seen.add(t);
      out.push(t);
      if (out.length >= 12) break;
    }
    return out;
  }

  // client/src/components/tree-terms-fence.js
  function TreeTermsFence({ code, streaming, children }) {
    if (streaming) return children;
    const terms = parseTerms(code);
    if (!terms.length) return children;
    return h(
      "div",
      { className: "dsh-tree-terms" },
      h("span", { className: "dsh-tree-terms-label" }, "重点词"),
      terms.map((t) => h("button", {
        key: t,
        type: "button",
        className: "dsh-tree-term-chip",
        onPointerDown: (e) => e.preventDefault(),
        onClick: () => void sideAskRunner(t, "term"),
        title: `旁问：为「${t}」建临时卡并自动提问`
      }, t))
    );
  }

  // client/src/components/tree-settings.js
  var DOMAIN_LEVELS = ["入门", "基础", "进阶", "专业"];
  var EFFORT_SLOTS = ["default", "off", "low", "medium", "high", "max"];
  var COGNITIVE_DOMAINS = [
    ["math", "数学"],
    ["cs", "计算机科学"],
    ["software", "软件开发"],
    ["ai", "人工智能"],
    ["physics", "物理学"],
    ["chemistry", "化学"],
    ["biology", "生命科学"],
    ["astronomy", "天文学"],
    ["earth", "地球与环境科学"],
    ["engineering", "工程技术"],
    ["health", "医学与健康"],
    ["psychology", "心理学"],
    ["philosophy", "哲学与宗教"],
    ["history", "历史学"],
    ["society", "社会与政治"],
    ["economics", "经济与金融"],
    ["business", "商业与管理"],
    ["law", "法学"],
    ["language", "语言"],
    ["literature", "文学"],
    ["arts", "艺术"],
    ["education", "教育与学习"],
    ["entertainment", "文娱与体育"],
    ["life", "生活与职场"],
    ["general", "综合"]
  ];
  function TreeSettingsSection(props) {
    const scope = props && props.scope;
    const [snap, setSnap] = useState(null);
    const [bg, setBg] = useState("");
    const [levels, setLevels] = useState({});
    const [effort, setEffort] = useState("default");
    const [mode, setMode] = useState("host");
    const [titleAuto, setTitleAuto] = useState(true);
    const [cProv, setCProv] = useState("");
    const [cModel, setCModel] = useState("");
    const [slots, setSlots] = useState(EFFORT_SLOTS);
    useEffect(() => {
      let stop = false;
      (async () => {
        try {
          const rpc = sideAskEnv.rpc;
          if (typeof rpc !== "function") return;
          const v = await rpc("sideask-effort-slots", {});
          if (stop || !v || !Array.isArray(v.slots) || !v.slots.length) return;
          setSlots(v.slots);
        } catch {
        }
      })();
      return () => {
        stop = true;
      };
    }, []);
    const [msg, setMsg] = useState("");
    const [saving, setSaving] = useState(false);
    useEffect(() => {
      if (!scope || typeof scope.subscribe !== "function") {
        setSnap(null);
        return void 0;
      }
      try {
        setSnap(scope.getSnapshot());
      } catch {
      }
      let un = null;
      try {
        un = scope.subscribe(() => {
          try {
            setSnap(scope.getSnapshot());
          } catch {
          }
        });
      } catch {
      }
      return () => {
        try {
          un && un();
        } catch {
        }
      };
    }, [scope]);
    useEffect(() => {
      if (!snap) return;
      const val = snap.value && typeof snap.value === "object" ? snap.value : {};
      setBg(typeof val.userBackground === "string" ? val.userBackground : "");
      const cl = val.cognitiveLevels && typeof val.cognitiveLevels === "object" ? val.cognitiveLevels : {};
      const next = {};
      for (const [id, lv] of Object.entries(cl)) {
        const i = DOMAIN_LEVELS.indexOf(lv);
        if (i >= 0) next[id] = i + 1;
      }
      setLevels(next);
      setEffort(typeof val.sideAskEffort === "string" && val.sideAskEffort ? val.sideAskEffort : "default");
      setMode(typeof val.treeAgentMode === "string" && val.treeAgentMode ? val.treeAgentMode : "host");
      setTitleAuto(typeof val.cardTitleAuto === "boolean" ? val.cardTitleAuto : true);
      setCProv(typeof val.consultProvider === "string" ? val.consultProvider : "");
      setCModel(typeof val.consultModel === "string" ? val.consultModel : "");
    }, [snap]);
    const save = useCallback(async () => {
      if (saving) return;
      setSaving(true);
      try {
        const cl = {};
        for (const [id, i] of Object.entries(levels)) {
          const name = DOMAIN_LEVELS[Number(i) - 1];
          if (name) cl[id] = name;
        }
        const pairs = [
          ["userBackground", bg.trim()],
          ["cognitiveLevels", cl],
          ["sideAskEffort", effort],
          ["treeAgentMode", mode],
          ["cardTitleAuto", titleAuto],
          ["consultProvider", cProv.trim()],
          ["consultModel", cModel.trim()]
        ];
        let res = { ok: false, error: "rpc 不可用" };
        try {
          const r = sideAskEnv.rpc;
          if (typeof r !== "function") throw new Error("rpc 不可用");
          res = await r("tree-settings-save", { values: Object.fromEntries(pairs) });
        } catch (e) {
          res = { ok: false, error: String(e && e.message || e) };
        }
        setDiag("settings save rpc => " + JSON.stringify(res));
        setMsg(res && res.ok ? "已保存 ✓ 即时生效（下次会话组装读 live 配置，无需重启）" : `保存被拒：${String(res && res.error || "")}`);
      } catch (e) {
        setMsg("保存失败：" + String(e && e.message || e));
      } finally {
        setSaving(false);
      }
    }, [bg, levels, saving, effort, mode, titleAuto, cProv, cModel]);
    const writable = !snap || snap.writable !== false;
    const inputStyle = { width: "100%", boxSizing: "border-box", background: "rgba(127,127,127,0.08)", border: "1px solid rgba(127,127,127,0.25)", borderRadius: 6, color: "inherit", padding: "6px 8px", fontSize: 13 };
    const rowStyle = { display: "flex", alignItems: "center", gap: 8, padding: "2px 0" };
    return h(
      "div",
      { style: { display: "flex", flexDirection: "column", gap: 10, maxWidth: 760 } },
      // 内容头部树图标
      h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: 8 } },
        h(TreeIcon),
        h("span", { style: { fontSize: 14, fontWeight: 600 } }, "想法树")
      ),
      h("div", { style: { fontSize: 13, opacity: 0.75 } }, "树模式会话的认知画像：决定 agent 可以默认用户已经知道什么（默认值、以对话为准）。未设置的领域不注入、agent 会从直观图景讲起。领域清单=25 个通用认知领域；档位 4 档。保存后即时生效（无需重启）。"),
      !writable ? h("div", { style: { fontSize: 12, color: "var(--dsw-alias-state-error-primary, #e5534b)" } }, "当前连接为只读（设置写入仅限本机回环连接）。") : null,
      h("div", { style: { fontSize: 13, fontWeight: 600 } }, "各知识领域认知水平（slider 拖动=设置；「清除」=该域不记录）"),
      h(
        "div",
        { style: { maxHeight: 380, overflowY: "auto", display: "flex", flexDirection: "column", gap: 2, paddingRight: 6 } },
        COGNITIVE_DOMAINS.map(([id, label]) => {
          const cur = levels[id];
          return h(
            "div",
            { key: id, style: rowStyle },
            h("span", { style: { width: "9em", flex: "0 0 auto", fontSize: 12 } }, label),
            h("input", {
              type: "range",
              min: 1,
              max: 4,
              step: 1,
              value: cur || 1,
              disabled: saving,
              onChange: (e) => setLevels(Object.assign({}, levels, { [id]: Number(e.target.value) })),
              style: { flex: "1 1 auto", accentColor: "currentColor", opacity: cur === void 0 ? 0.45 : 1 }
            }),
            h("span", { style: { width: "3.5em", flex: "0 0 auto", fontSize: 12, opacity: cur === void 0 ? 0.5 : 0.9 } }, cur ? DOMAIN_LEVELS[cur - 1] : "未设置"),
            h("button", {
              type: "button",
              disabled: cur === void 0 || saving,
              title: cur === void 0 ? "该域当前未设置" : "清除该域记录（回落到不注入）",
              onClick: () => {
                const n = Object.assign({}, levels);
                delete n[id];
                setLevels(n);
              },
              style: { fontSize: 11, padding: "2px 6px", cursor: cur === void 0 ? "default" : "pointer" }
            }, "清除")
          );
        })
      ),
      h(
        "div",
        null,
        h("div", { style: { fontSize: 13, fontWeight: 600, marginBottom: 4 } }, "背景信息（学历/专业领域等）"),
        h("input", { type: "text", value: bg, onChange: (e) => setBg(e.target.value), disabled: !writable || saving, placeholder: "例：后端工程师，五年经验", style: inputStyle })
      ),
      //  旁问与插件设置。
      h("div", { style: { fontSize: 13, fontWeight: 600, marginTop: 6 } }, "旁问与插件设置"),
      h(
        "div",
        { style: rowStyle },
        h("span", { style: { width: "9em", flex: "0 0 auto", fontSize: 12 } }, "旁问思考强度"),
        h("input", {
          type: "range",
          min: 0,
          max: slots.length - 1,
          step: 1,
          value: Math.max(0, slots.indexOf(effort)),
          disabled: saving,
          onChange: (e) => setEffort(slots[Number(e.target.value)] || "default"),
          style: { flex: "1 1 auto", accentColor: "currentColor" }
        }),
        h("span", { style: { width: "5em", flex: "0 0 auto", fontSize: 12, opacity: 0.9 } }, slots.includes(effort) ? effort : "default")
      ),
      h("div", { style: { fontSize: 12, opacity: 0.6 } }, `模型/供应商继承主窗选择；档位列表=当前模型支持档位（${slots.join("/")}）；default=跟模型默认档（主窗强度不继承）。保存后即时生效（旁问子会话物化时写 reasoningEffort，不支持档位 host 侧回退 default）。`),
      h(
        "div",
        { style: rowStyle },
        h("span", { style: { width: "9em", flex: "0 0 auto", fontSize: 12 } }, "树会话 mode 人设"),
        h(
          "select",
          { value: mode, disabled: saving, onChange: (e) => setMode(e.target.value), style: Object.assign({}, inputStyle, { width: "auto" }) },
          ["host", "analyst", "concise", "comprehensive"].map((m) => h("option", { key: m, value: m }, m))
        )
      ),
      h(
        "div",
        { style: rowStyle },
        h("span", { style: { width: "9em", flex: "0 0 auto", fontSize: 12 } }, "卡片标题自动生成"),
        h("input", { type: "checkbox", checked: titleAuto, disabled: saving, onChange: (e) => setTitleAuto(e.target.checked) })
      ),
      h(
        "div",
        { style: rowStyle },
        h("span", { style: { width: "9em", flex: "0 0 auto", fontSize: 12 } }, "analyst 路由"),
        h("input", { type: "text", value: cProv, onChange: (e) => setCProv(e.target.value), disabled: saving, placeholder: "provider", style: Object.assign({}, inputStyle, { width: "12em" }) }),
        h("input", { type: "text", value: cModel, onChange: (e) => setCModel(e.target.value), disabled: saving, placeholder: "model", style: Object.assign({}, inputStyle, { width: "16em" }) })
      ),
      h(
        "div",
        { style: { display: "flex", gap: 8, alignItems: "center" } },
        h("button", { type: "button", disabled: !writable || saving, onClick: () => void save(), style: Object.assign({}, inputStyle, { width: "auto", cursor: saving ? "default" : "pointer" }) }, saving ? "保存中…" : "保存"),
        msg ? h("span", { style: { fontSize: 12, opacity: 0.8 } }, msg) : null
      )
    );
  }

  // client/src/apply.js
  function createClientModule() {
    return {
      // ===== 以下为原 client.js L2698-3175 整段搬移（GENERATED 区域由 tools/build-client.mjs 校验一致性）=====
      inject: ["slots", "connection", "remote.session"],
      apply(ctx) {
        let conn;
        try {
          conn = ctx.connection;
        } catch {
          conn = void 0;
        }
        if (!conn && ctx && typeof ctx.get === "function") {
          try {
            conn = ctx.get("connection");
          } catch {
            conn = void 0;
          }
        }
        const rpc = makeRpcCaller(conn);
        let openSessionFn = null;
        try {
          if (typeof ctx.inject === "function") {
            ctx.inject(["uiWorkspace"], (wctx) => {
              wctx.effect(() => {
                openSessionFn = (target) => wctx.uiWorkspace.openSession(target);
                return () => {
                  openSessionFn = null;
                };
              }, "dsh-tree-session: 卡片跳转");
            });
          }
        } catch {
        }
        let layoutSvc;
        try {
          layoutSvc = ctx.layout;
        } catch {
          layoutSvc = void 0;
        }
        let sidebarRightSvc = null;
        const dbgLog = (s) => {
          try {
            console.debug("[dsh-tree]", String(s));
          } catch {
          }
          try {
            void Promise.resolve(rpc("diag", { text: String(s) })).catch(() => {
            });
          } catch {
          }
        };
        let layoutFn = null;
        try {
          if (typeof ctx.inject === "function") {
            ctx.inject(["layout"], (lctx) => {
              lctx.effect(() => {
                layoutFn = (id) => lctx.layout.selectPanel(id);
                return () => {
                  layoutFn = null;
                };
              }, "dsh-tree-session: 面板切换");
            });
          }
        } catch {
        }
        const getRemoteSession = () => {
          try {
            return ctx.remote && ctx.remote.session;
          } catch {
            return void 0;
          }
        };
        const getSession = () => {
          const rs = getRemoteSession();
          if (sidFrom(rs)) return rs;
          try {
            const svc = ctx.get("sessions");
            const listSvc = svc && (svc.list || svc.summaries);
            const snap = listSvc && typeof listSvc.getSnapshot === "function" ? listSvc.getSnapshot() : listSvc;
            const byId = snap && snap.byId;
            if (byId) {
              for (const id of Object.keys(byId)) {
                const s = byId[id];
                if (s && s.retainedBy && (s.retainedBy.mainView || 0) > 0) return { sessionId: id };
              }
            }
          } catch {
          }
          return rs;
        };
        let remoteSession;
        try {
          remoteSession = getRemoteSession();
        } catch {
          remoteSession = void 0;
        }
        function showToast(text) {
          try {
            const el = document.createElement("div");
            el.textContent = "dsh-tree: " + text;
            el.style.cssText = "position:fixed;bottom:8px;left:8px;z-index:9999;font-size:12px;color:var(--dsw-alias-toast-label, #ffffff);background:var(--dsw-alias-toast-bg, rgba(0,0,0,0.65));padding:4px 8px;border-radius:6px;box-shadow:var(--dsw-elevation-panel, 0 4px 16px rgba(0,0,0,0.25));";
            document.body.append(el);
            setTimeout(() => {
              try {
                el.remove();
              } catch {
              }
            }, 4e3);
          } catch {
          }
        }
        sideAskEnv.rpc = rpc;
        sideAskEnv.getSession = getSession;
        sideAskEnv.showToast = showToast;
        const archivedProbe = () => {
          try {
            const svc = (typeof ctx.get === "function" ? ctx.get("workspaces") : null) || ctx.workspaces || null;
            const listSvc = svc && svc.list;
            const snap = listSvc && typeof listSvc.getSnapshot === "function" ? listSvc.getSnapshot() : null;
            return snap && Array.isArray(snap.archivedSessionIds) ? { archivedSessionIds: snap.archivedSessionIds } : null;
          } catch {
            return null;
          }
        };
        const navigate = (sessionId) => {
          dbgLog("navigate " + sessionId + " openFn=" + (typeof openSessionFn === "function"));
          try {
            const seeded = dshAdapter.seedTabLayout(sessionId);
            dbgLog("nav-seed " + String(sessionId).slice(8, 16) + " " + (seeded ? "seeded" : "skip"));
          } catch {
          }
          try {
            const sess = ctx.get ? ctx.get("sessions") : void 0;
            if (sess && typeof sess.retain === "function") {
              sess.retain(sessionId, { source: "gateway" });
              dbgLog("retain(gateway) ok " + sessionId);
            } else {
              dbgLog("retain(gateway) skip: sessions svc/retain missing");
            }
          } catch (e) {
            dbgLog("retain(gateway) THROW " + String(e && e.message || e));
          }
          if (typeof openSessionFn !== "function") {
            setNavError();
            dbgLog("navigate: openSessionFn missing");
            return;
          }
          try {
            openSessionFn(sessionId);
            dbgLog("openSession OK " + sessionId);
          } catch (e) {
            dbgLog("openSession THROW " + String(e && e.message || e));
            showToast("openSession err: " + String(e && e.message || e));
          }
          setTimeout(() => {
            try {
              let cur = null;
              try {
                cur = sidFrom(getSession());
              } catch {
                cur = null;
              }
              if (cur && cur !== sessionId) {
                dbgLog("openSession retry skip: 当前会话已切至 " + String(cur).slice(8, 16) + "（非目标 " + String(sessionId).slice(8, 16) + "）");
                return;
              }
              if (typeof openSessionFn === "function") {
                openSessionFn(sessionId);
                dbgLog("openSession retry OK " + sessionId);
              }
            } catch (e) {
              dbgLog("openSession retry THROW " + String(e && e.message || e));
              showToast("openSession retry err: " + String(e && e.message || e));
            }
          }, 900);
          try {
            const l = layoutFn || layoutSvc;
            if (l && typeof l.selectPanel === "function") l.selectPanel("conversation");
          } catch {
          }
          void ensureTreeTab(sessionId);
        };
        const sidOf = (rs) => sidFrom(rs);
        let lastSid = null;
        let tabIntentSid = null;
        let tabRetryTimer = null;
        let tabArmTs = 0;
        const tabConfirm = (sid) => {
          try {
            if (sidebarRightSvc && typeof sidebarRightSvc.tabsIn === "function") {
              const tabs = sidebarRightSvc.tabsIn(sid) || [];
              return tabs.some((t) => t && t.kind === PANEL_KEY);
            }
          } catch {
          }
          return false;
        };
        const flushTabIntent = () => {
          const sid = tabIntentSid;
          if (!sid) return true;
          if (tabConfirm(sid)) {
            dbgLog("tab-open " + String(sid).slice(8, 16) + " +" + (Date.now() - tabArmTs) + "ms");
            tabIntentSid = null;
            return true;
          }
          try {
            if (sidebarRightSvc && typeof sidebarRightSvc.openTabIn === "function") sidebarRightSvc.openTabIn(sid, PANEL_KEY);
          } catch {
          }
          return false;
        };
        const clearTabRetry = () => {
          if (tabRetryTimer) {
            clearInterval(tabRetryTimer);
            tabRetryTimer = null;
          }
        };
        const armTabOpener = (sid) => {
          if (!sid) return;
          tabIntentSid = sid;
          tabArmTs = Date.now();
          flushTabIntent();
          clearTabRetry();
          let tries = 0;
          tabRetryTimer = setInterval(() => {
            tries += 1;
            if (flushTabIntent() || tries >= 25) clearTabRetry();
          }, 120);
        };
        const ensureTreeTab = async (sid) => {
          if (TreeClientStore.selCache.has(sid)) {
            armTabOpener(sid);
            return;
          }
          try {
            if (!TreeClientStore.treeCache) {
              const v = await rpc("list-trees", {});
              TreeClientStore.treeCache = Array.isArray(v && v.trees) ? v.trees : [];
            }
            for (const t of TreeClientStore.treeCache) {
              try {
                const hit = await rpc("node-of-session", { workspace: t.workspace, sessionId: sid });
                if (hit) {
                  armTabOpener(sid);
                  return;
                }
              } catch {
              }
            }
          } catch {
          }
        };
        const watchSid = () => {
          const sid = sidOf(getSession());
          if (sid && sid !== lastSid) {
            lastSid = sid;
            void ensureTreeTab(sid);
          }
        };
        const ivSid = setInterval(watchSid, 1500);
        try {
          if (typeof ctx.effect === "function") ctx.effect(() => () => {
            clearInterval(ivSid);
            clearTabRetry();
          });
        } catch {
        }
        watchSid();
        let navErrEl = null;
        function setNavError() {
          try {
            if (!navErrEl) {
              navErrEl = document.createElement("div");
              navErrEl.textContent = "dsh-tree-session: uiWorkspace 未就绪——刷新页面后重试";
              navErrEl.style.cssText = "position:fixed;bottom:8px;left:8px;z-index:9999;font-size:12px;color:var(--dsw-alias-state-error-primary, #e5534b);background:var(--dsw-alias-bg-layer-1, transparent);padding:4px 8px;border-radius:6px;";
              document.body.append(navErrEl);
              setTimeout(() => {
                try {
                  navErrEl.remove();
                } catch {
                }
                navErrEl = null;
              }, 5e3);
            }
          } catch {
          }
        }
        try {
          if (typeof ctx.inject === "function") {
            ctx.inject(["sidebarRightTabs", "slots", "sidebarRight"], (rctx) => {
              const a = [];
              try {
                sidebarRightSvc = rctx.sidebarRight || null;
                const svc = rctx.sidebarRightTabs || (ctx.get ? ctx.get("sidebarRightTabs") : void 0);
                setDiag("diag:inject hasSvc=" + !!(svc && typeof svc.register === "function"));
                if (svc && typeof svc.register === "function") {
                  const dispose = svc.register({
                    id: PANEL_KEY,
                    kind: PANEL_KEY,
                    title: () => PANEL_LABEL,
                    // 契约：title/description 必须是 thunk（GuideBody 调 entry.description?.()；
                    // 传字符串会让 guide 体抛错整栏空白——「开始 tab 空白」根因）。
                    guide: [{ id: PANEL_KEY, order: 30, title: () => PANEL_LABEL, description: () => "想法树卡片流：节点标题 + 连线层级 + 树操作", icon: TreeIcon }]
                  });
                  if (typeof dispose === "function") a.push(dispose);
                  setDiag("diag:registered");
                  try {
                    const inv = sidebarRightSvc && sidebarRightSvc.openTabs;
                    if (inv && typeof inv.subscribe === "function") {
                      const un = inv.subscribe(() => {
                        try {
                          flushTabIntent();
                        } catch {
                        }
                      });
                      a.push(() => {
                        try {
                          un();
                        } catch {
                        }
                      });
                    }
                  } catch {
                  }
                  try {
                    const rsvc = rctx.sidebarRight || (ctx.get ? ctx.get("sidebarRight") : void 0);
                    if (rsvc && typeof rsvc.openTab === "function") {
                      setTimeout(() => {
                        try {
                          rsvc.openTab(PANEL_KEY);
                          setDiag("diag:autoopen ok");
                        } catch (e) {
                          setDiag("diag:autoopen err " + String(e && e.message || e));
                        }
                      }, 800);
                    } else setDiag("diag:nor openTab svc");
                  } catch {
                  }
                }
                a.push(rctx.slots.inject("sidebar.right.pane.tab", () => rctx.slots.register({
                  name: "sidebar.right.pane.tab",
                  key: PANEL_KEY
                }, (slotProps) => h(TreeErrBoundary, null, h(TreePanel, { rpc, navigate, remoteSession, getSession, log: dbgLog, slotProps, archivedProbe })))));
                a.push(rctx.slots.inject("sidebar.right.pane.tab.title", () => rctx.slots.register({
                  name: "sidebar.right.pane.tab.title",
                  key: PANEL_KEY
                }, () => h(TreeErrBoundary, null, h("span", {
                  // 不加粗：与文件 tab 同字重。
                  style: { display: "inline-flex", alignItems: "center", gap: 6 }
                }, h(TreeIcon), PANEL_LABEL)))));
              } catch (e) {
                setDiag("diag:err " + String(e && e.message || e));
                dbgLog("RERR " + String(e && e.message || e));
              }
              return () => {
                for (const d of a) {
                  try {
                    d?.();
                  } catch {
                  }
                }
              };
            });
          }
        } catch {
        }
        ctx.slots.inject("main", () => ctx.slots.register({
          name: "main",
          key: PANEL_KEY
        }, () => h(TreePanel, { rpc, navigate, remoteSession, getSession, log: dbgLog, archivedProbe })));
        try {
          if (typeof ctx.effect === "function") {
            ctx.effect(() => {
              const onClick = (ev) => {
                try {
                  const t = ev.target;
                  const el = t && (t.nodeType === 3 ? t.parentElement : t);
                  const a = el && typeof el.closest === "function" ? el.closest('a[href^="https://dsh-term.local/t/"]') : null;
                  if (!a) return;
                  ev.preventDefault();
                  ev.stopPropagation();
                  let term = "";
                  try {
                    term = decodeURIComponent(String(a.getAttribute("href") || "").slice("https://dsh-term.local/t/".length));
                  } catch {
                    term = "";
                  }
                  if (!term) return;
                  try {
                    document.getSelection()?.removeAllRanges();
                  } catch {
                  }
                  void sideAskRunner(term, "term");
                } catch {
                }
              };
              document.addEventListener("click", onClick, true);
              return () => document.removeEventListener("click", onClick, true);
            });
          }
        } catch {
        }
        const diagReg = (name, fn) => {
          try {
            fn();
          } catch (e) {
            setDiag("sideask reg " + name + " err " + String(e && e.message || e));
          }
        };
        diagReg("interactions", () => {
          const reg = (u) => {
            if (u && u.interactions && typeof u.interactions.register === "function") {
              u.interactions.register({
                id: "tree-sideask-menu",
                onInteraction(request) {
                  if (!request || request.trigger !== "contextmenu") return;
                  if (typeof request.readText !== "function" || request.readText() === null) return;
                  if (typeof request.preventDefault === "function") request.preventDefault();
                  if (typeof request.open === "function") request.open();
                }
              });
              return true;
            }
            return false;
          };
          const uc = (typeof ctx.get === "function" ? ctx.get("uiConversation") : void 0) || ctx.uiConversation;
          if (reg(uc)) return;
          setDiag("sideask: uiConversation late-inject");
          if (typeof ctx.inject === "function") {
            ctx.inject(["uiConversation"], (rctx) => {
              reg(rctx.uiConversation || rctx.get && rctx.get("uiConversation"));
            });
          }
        });
        diagReg("menu", () => ctx.slots.inject("conversation.chat.text-interaction", () => ctx.slots.register({
          name: "conversation.chat.text-interaction",
          key: "tree-sideask",
          order: 20
        }, (props) => h(TreeErrBoundary, null, h(TreeSideAskMenu, props || {})))));
        diagReg("pill", () => ctx.slots.inject("conversation.chat.selection-actions", () => ctx.slots.register({
          name: "conversation.chat.selection-actions",
          id: "tree-sideask-pill",
          order: 120
        }, (props) => h(TreeErrBoundary, null, h(TreeSideAskPillAction, props || {})))));
        diagReg("fence", () => ctx.slots.inject("conversation.chat.markdown.fence", () => ctx.slots.register({
          name: "conversation.chat.markdown.fence",
          id: "tree-terms",
          key: "terms",
          order: 10
        }, (props) => h(TreeErrBoundary, null, h(TreeTermsFence, props || {})))));
        diagReg("dock", () => ctx.slots.inject("conversation.input.dock", () => ctx.slots.register({
          name: "conversation.input.dock",
          id: "tree-sideask",
          order: -40
        }, () => h(TreeErrBoundary, null, h(SideAskDock, { store: sideAskStore, rpc, onToast: sideAskToast, getSession, navigate })))));
        try {
          const styleEl = dshAdapter.injectRowIconCss();
          const poll = setInterval(async () => {
            try {
              const [trees, think] = await Promise.all([rpc("list-trees", {}), rpc("tree-thinking", {})]);
              const ids = new Set((trees && trees.trees || []).map((t) => t.treeId));
              dshAdapter.applyRowMarkers(ids, new Set(think && think.thinking || []));
              TreeClientStore.observeTreeRevs(trees && trees.trees || []);
            } catch {
            }
          }, 2e3);
          const stopRow = () => {
            clearInterval(poll);
            try {
              if (styleEl) styleEl.remove();
            } catch {
            }
          };
          if (typeof ctx.effect === "function") ctx.effect(() => stopRow);
        } catch {
        }
        try {
          const NS_SLOT = "dsh-tree-session";
          const NS_SCOPE = "tree-session";
          let scope = null;
          try {
            const svc = ctx.get && ctx.get("settingsScope");
            if (svc && typeof svc.bind === "function") scope = svc.bind({ namespace: NS_SCOPE });
          } catch {
          }
          const mount = (sc) => {
            ctx.slots.register({
              name: "settings.section",
              id: NS_SLOT,
              order: 36,
              label: () => "想法树",
              // 插件全设置归想法树入口（认知画像+旁问强度+插件设置）
              inject: () => ({ scope: sc })
            }, (p) => h(TreeSettingsSection, p));
          };
          if (scope) {
            ctx.slots.inject("settings.section", () => mount(scope));
          } else {
            let attempts = 0;
            const iv = setInterval(() => {
              attempts += 1;
              let forms = null;
              try {
                forms = ctx.get && ctx.get("configForms");
              } catch {
              }
              if (forms && typeof forms.get === "function") {
                try {
                  const sc = forms.get(NS_SCOPE);
                  if (sc && typeof sc.getSnapshot === "function") {
                    clearInterval(iv);
                    ctx.slots.inject("settings.section", () => mount(sc));
                  }
                } catch {
                }
              }
              if (attempts >= 75) clearInterval(iv);
            }, 400);
            try {
              if (typeof ctx.effect === "function") ctx.effect(() => () => clearInterval(iv));
            } catch {
            }
          }
        } catch {
        }
        try {
          const mountSettingsIcon = () => {
            ctx.slots.register({ name: "settings.section.icon", id: "dsh-tree-session", order: 36 }, () => h(TreeIcon));
          };
          ctx.slots.inject("settings.section.icon", () => mountSettingsIcon());
        } catch {
        }
        const style = document.createElement("style");
        style.dataset.plugin = "dsh-tree-session";
        style.textContent = CSS;
        document.head.append(style);
        try {
          if (typeof ctx.effect === "function") {
            ctx.effect(() => () => {
              try {
                style.remove();
              } catch {
              }
            });
          }
        } catch {
        }
        try {
          window.__dshTreeSession = { version: VERSION, panelKey: PANEL_KEY };
        } catch {
        }
      }
    };
  }

  // client/src/index.js
  window.__ModuleLoader__.load({
    id: "dsh-tree-session",
    factory(require2) {
      initReact(require2);
      return createClientModule();
    }
  });
})();
