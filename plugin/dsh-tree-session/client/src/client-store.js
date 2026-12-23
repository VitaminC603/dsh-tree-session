// src/client-store.js — TreeClientStore 模块级树客户端状态收口。
// rev 状态经 createRevState 组合（rev-state.js）。

import { createRevState } from './rev-state.js';

    // ===== ：TreeClientStore——模块级树客户端状态收口 =====
    // 游离模块级缓存（无上限、无 TTL、无宿主变更失效通道）会致跨会话/跨树泄漏、
    // 新树 tab 不自动补开、非成员负缓存永不失效。收口：单一 TreeClientStore 持有全部缓存（键控），
    // 提供失效通道（invalidate*）+ 负缓存 TTL；
    // 产品逻辑只经 store 访问，不再直接摸游离变量。rev 条件重拉状态经
    // createRevState 组合（structCache/structRev/观测通道；判定委托 [REV] 段纯函数，单测覆盖）。
    const revState = createRevState();
    const TreeClientStore = {
      // 上一主视图会话跟踪（跨组件重挂载存活；面板未挂载期间的切换也能在重挂载后补处理）。
      prevSid: null,
      // 最后已知工作区：离开树会话去非树会话时 sel 变 null，注销调用须用离开前的工作区。
      lastWs: null,
      // 树归属预取缓存：sid → {treeId, workspace, nodeId}。openNode 跳转前写入（点卡的成员身份已知）；
      // 面板重建后同步读 → 帧 1 即成员态，不再等异步 tree-of-session 返回（根治「该对话不是树状思考模式」闪现）。
      selCache: new Map(),
      // 已解析 sel 对象复用：sid → sel 对象。bumpSid 1.5s 轮询重渲染时同引用令 React bail out（不重渲染）。
      selObj: new Map(),
      // 确证非成员负缓存：sid → 确证时刻（ms）。加 TTL——超期自动失效（会话后来成为树成员时
      // 不再被旧结论钉死）；手动刷新/rev 失效立即清。
      nonMember: new Map(),
      NON_MEMBER_TTL_MS: 30000,
      // 树结构缓存：treeId → structure（revState.structCache——rev 条件重拉共用同一 Map）。
      // 重建帧 1 用缓存画树（loadTree rpc 返回后刷新，陈旧兜底）。
      structCache: revState.structCache,
      // treeId → 缓存结构的 rev（rev 条件比对基准；list-trees 观测通道见 [REV] 段）。
      structRev: revState.structRev,
      // 画布视口记忆：treeId → {sl, st}。滚动/拖拽时存；重建帧 1 瞬时恢复上次视图。
      viewport: new Map(),
      // 右栏 tab 补开的树清单缓存（ensureTreeTab 用）。随 list-trees 刷新失效（一次性会令
      // 新树永远不被识别 → 新树 tab 不自动补开）。
      treeCache: null,

      // ---- 负缓存（带 TTL）----
      isNonMember(sid) {
        const at = this.nonMember.get(sid);
        if (at === undefined) return false;
        if (Date.now() - at > this.NON_MEMBER_TTL_MS) { this.nonMember.delete(sid); return false; } // TTL 过期
        return true;
      },
      markNonMember(sid) { this.nonMember.set(sid, Date.now()); },
      clearNonMember() { this.nonMember.clear(); },

      // ---- 成员 memo----
      // sid → true（仅记成员）。checkTreeMember 同步读（胶囊/按钮零延迟出）；miss 才走
      // tree-of-session rpc。只记 true 不记 false——false 易过时（会话内建树/成员变更）；
      // 非成员判定本不可见（胶囊不渲染），rpc 代价可接受。true 过时（删树）由
      // deleteTree 直清 memberMemo 清除（tree-panel.js）；点击兜底=host not_in_tree 拒绝。
      memberMemo: new Map(),
      setMemberMemo(sid) { if (sid) this.memberMemo.set(sid, true); },
      getMemberMemo(sid) { return this.memberMemo.get(sid) === true; },

      // ---- rev 条件重拉（委托 [REV] 段 createRevState；纯函数化单测 client-rev.test.mjs）----
      shouldFetchStructure(treeId, observedRev) { return revState.shouldFetchStructure(treeId, observedRev); },
      recordStructure(treeId, structure) { revState.recordStructure(treeId, structure); },
      observeTreeRevs(list) { revState.observeTreeRevs(list); },
      getObservedRev(treeId) { return revState.getObservedRev(treeId); },

      // ---- 失效通道（宿主侧变化或 list-trees 刷新时调用）----
      invalidateTree(treeId) { revState.invalidateRev(treeId); this.viewport.delete(treeId); },
      invalidateTreeCache() { this.treeCache = null; }, // list-trees 刷新 → 树清单缓存失效
    };
export { revState, TreeClientStore };
