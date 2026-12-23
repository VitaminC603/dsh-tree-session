// src/components/tree-panel.js — 主面板（main slot keyed；物理拆分；原 client.js L721-1388 整段搬移）。
// 注：TreeErrBoundary（原 L531-541）已独立为 components/tree-err-boundary.js（class 定义走 lateInits 延迟注册）。

import { React, h, useState, useEffect, useMemo, useCallback, useRef, useLayoutEffect } from '../ui.js';
import { PANEL_KEY, PANEL_LABEL } from '../constants.js';
import { treeLayout, treeViewportTarget, nodeRadius, layoutKind, kindOfDisplay, KIND_LABEL } from '../layout.js';
import { treeVisibleNodes, treeEphCount } from '../visibility.js';
import { TreeClientStore } from '../client-store.js';
import { TreeIcon, ActionBtn } from '../icons.js';
import { sidFrom, treeRefreshSubs, setDiag } from '../env.js';
import { memberQuery } from '../sideask-runtime.js';
import { TreeCanvas } from './tree-canvas.js';
import { TreeContextMenu } from './tree-context-menu.js';

    function TreePanel(props) {
      const { rpc, navigate, remoteSession, getSession, log, slotProps, archivedProbe } = props || {};
      const [trees, setTrees] = useState([]);
      const [sel, setSel] = useState(null); // {workspace, treeId, title, workspaceTitle}
      const [treesReady, setTreesReady] = useState(false); // list-trees 至少回来过一次（树清单未加载前不下非成员结论）
      // 树归属三态：idle（无会话）/ resolving（未知——不画非成员兜底）/ member / nonmember（确证）。
      const [phase, setPhase] = useState('idle');
      const [resolveTick, setResolveTick] = useState(0); // rpc 失败重试 tick（resolving 态一次失败不睡死）
      // 挂载/卸载时刻诊断（定位用户切换时右栏空白一帧的间隙：挂载前空=DSH seat 交换间隙，
      // 挂载后空=面板自身首帧态）。只留痕不渲染（诊断不进 UI 决定）。
      // sid 在挂载/卸载时刻实时读 getSession()——若依赖 effect 首渲染的
      // currentSid（此时 getSession 未就绪=null），「panel mount sid=」会恒 null。
      useEffect(() => {
        const readSid = () => { try { return sidFrom(typeof getSession === 'function' ? getSession() : remoteSession); } catch { return null; } };
        if (typeof log === 'function') log('panel mount sid=' + String(readSid() || 'null').slice(8, 16));
        return () => { if (typeof log === 'function') log('panel unmount sid=' + String(readSid() || 'null').slice(8, 16)); };
        // 挂载/卸载单次插桩，故意空依赖
      }, []);
      const [structure, setStructure] = useState(null);
      const [msg, setMsg] = useState('');
      const [err, setErr] = useState('');
      const [renaming, setRenaming] = useState(null); // {nodeId, value}
      const [confirmDel, setConfirmDel] = useState(null);
      // 蒸馏元信息（最新 digest，挂载/切树刷新）。蒸馏触发面=agent 工具 tree_digest + 自动化任务
      // 。
      const [digestInfo, setDigestInfo] = useState(null);
      const sidRef = useRef(null);

      // 当前会话 id：lazy getSession() 读（ctx.remote.session 异步挂载，一次性捕获会 undefined，
      //  实证 rs=undefined）；轮询 re-render 跟随会话切换。
      const [, bumpSid] = useState(0);
      useEffect(() => {
        const iv = setInterval(() => bumpSid((t) => t + 1), 1500);
        return () => clearInterval(iv);
      }, []);
      const currentSid = (() => {
        const rs = typeof getSession === 'function' ? getSession() : remoteSession;
        return sidFrom(rs) || sidRef.current;
      })();
      // 同步 sidRef——getSession() 瞬时 undefined 时 currentSid 兜底回最近已知 sid
      //（sidRef 从未赋值则兜底恒 null）。
      if (currentSid) sidRef.current = currentSid;

      const flash = useCallback((text, isErr) => {
        setMsg(text || '');
        setErr(text && isErr ? text : '');
        if (text) setTimeout(() => setMsg(''), 4000);
      }, []);

      const loadTrees = useCallback(async () => {
        try {
          const v = await rpc('list-trees', {});
          const list = Array.isArray(v && v.trees) ? v.trees : [];
          setTrees(list);
          setTreesReady(true);
          // list-trees 刷新 → 失效 ensureTreeTab 的树清单缓存（新树能被识别/补开 tab）。
          TreeClientStore.invalidateTreeCache();
          // list-trees 观测通道——记录各树 rev（2s rev 探测的数据源；纯内存）。
          TreeClientStore.observeTreeRevs(list);
          if (!list.length) {
            const d = (v && v.debug) || {};
            flash(`list-trees 空：registryFound=${d.registryFound} workspaces=${(d.workspaces || []).length} scanErrors=${(d.scanErrors || []).length}`, true);
          }
          return list;
        } catch (e) {
          flash(String((e && e.message) || e), true);
          return [];
        }
      }, [rpc, flash]);

      // 管理动作回树 UI——建卡四型+蒸馏回操作条。
      // 位置须在 flash/loadTrees 之后（useCallback 依赖数组求值撞 TDZ 会致面板 render err）。
      // 删树入口收敛根节点右键菜单（菜单内二次确认）。
      const deleteTree = useCallback(async () => {
        if (!sel) return;
        try {
          // ②：收集被删树的成员 sid（structure 节点 sessionId + 根会话；
          // memberMemo 全清会致跨树过度失效——其它树成员胶囊被误清需等 rpc 重预热）。
          const memberSids = new Set();
          try {
            if (structure && Array.isArray(structure.nodes)) {
              for (const n of structure.nodes) { if (n && typeof n.sessionId === 'string' && n.sessionId) memberSids.add(n.sessionId); }
              if (typeof structure.sessionId === 'string' && structure.sessionId) memberSids.add(structure.sessionId); // 根会话（树入口）
            }
          } catch { /* structure 不可用 → removedSessions 兜底 */ }
          const v = await rpc('delete-tree', { workspace: sel.workspace, treeId: sel.treeId });
          setStructure(null);
          // 删树后失效该树结构缓存+rev+观测（树可被根会话重建复用 treeId；陈旧
          // 缓存结构会让帧 1 种子渲染闪旧树）。
          TreeClientStore.invalidateTree(sel.treeId);
          // ②：memberMemo 按被删树的成员 sid 清（跨树不过度失效）。来源=structure
          // 成员 + delete-tree 响应 removedSessions（host 侧被删绑定会话权威集）+ sel.treeId
          // （根树形态 treeId=sessionId：删树后根会话成员身份过时）。陈旧 true 的兜底=
          // 点击 host not_in_tree 拒绝（语义不变）。
          const removed = Array.isArray(v && v.removedSessions) ? v.removedSessions : [];
          for (const sid of removed) { if (typeof sid === 'string' && sid) memberSids.add(sid); }
          memberSids.add(sel.treeId);
          for (const sid of memberSids) TreeClientStore.memberMemo.delete(sid);
          const n = Array.isArray(v && v.removedSessions) ? v.removedSessions.length : 0;
          flash(`树已删除：删除绑定会话 ${n} 个，根会话保留`);
          await loadTrees(); // 树没了 → sel 派生为 null → 非成员态
        } catch (e) { flash(String((e && e.message) || e), true); }
      }, [rpc, sel, flash, loadTrees, structure]);
      const runDigestNow = useCallback(async () => {
        if (!sel) return;
        try {
          await rpc('run-digest', { workspace: sel.workspace, treeId: sel.treeId });
          flash('蒸馏完成（周期 digest/树记忆/项目记忆）');
        } catch (e) { flash(String((e && e.message) || e), true); }
      }, [rpc, sel, flash]);

      const loadTree = useCallback(async (t, opts = {}) => {
        if (!t) { setStructure(null); return; }
        // rev 条件重拉——仅 2s 探测通道传 opts.rev（list-trees 观测 rev）：
        // 观测 rev == 缓存结构 rev → 跳过 get-tree（不重拉结构；缓存渲染，同引用 React
        // bail out=不重渲染）。sel 切换/refreshTick/force 路径照旧拉（显式事件——sel 条目
        // rev 可能是陈旧缓存值，条件判定会漏掉本地变更；手动刷新=显式意图 force）。
        if (Number.isFinite(opts.rev) && !TreeClientStore.shouldFetchStructure(t.treeId, opts.rev)) {
          const cached = TreeClientStore.structCache.get(t.treeId);
          if (cached) { setStructure(cached); return; }
        }
        try {
          const v = await rpc('get-tree', { workspace: t.workspace, treeId: t.treeId });
          const s = v && v.structure ? v.structure : null;
          setStructure(s);
          // 结构缓存：面板重建帧 1 用缓存画树（不再「空画布→突然弹出」）；刷新覆盖回写，陈旧有兜底。
          // 经 TreeClientStore.structCache（带失效通道）。recordStructure 同步记结构 rev
          //（rev 条件重拉的比对基准；get-tree 返回的 rev 与本地缓存比对）。
          TreeClientStore.recordStructure(t.treeId, s);
        } catch (e) {
          flash(String((e && e.message) || e), true);
        }
      }, [rpc, flash]);

      useEffect(() => { void loadTrees(); }, [loadTrees]);
      // 诊断：当前会话/树归属解析（面板 dbg 行可见）。
      useEffect(() => {
        if (typeof log !== 'function') return;
        const rsType = typeof remoteSession;
        const rsKeys = remoteSession && rsType === 'object' ? Object.keys(remoteSession).slice(0, 10).join(',') : String(remoteSession);
        const spKeys = slotProps && typeof slotProps === 'object' ? Object.keys(slotProps).slice(0, 10).join(',') : String(slotProps);
        log(`diag sid=${currentSid ? String(currentSid).slice(8, 16) : 'null'} sel=${sel ? String(sel.treeId).slice(8, 16) : 'null'} trees=${(trees || []).length} nodes=${structure ? (structure.nodes || []).length : 'null'} rs=${rsType}[${rsKeys}] sp=[${spKeys}]`);
      }, [currentSid, sel, trees, structure, log, remoteSession]);
      // 空白复用保护·离开时注销：
      // 主视图会话切换时把「刚离开」的会话交 host 复查——host 侧须命中非根树节点（卡片会话）
      // 且仍空白才 detachSession 注销登记（退出 startSession blank 复用池：blank+登记+未归档，
      // navigation.ts createInWorkspace）；普通空白草稿不受影响。注销发生在视图已不在该会话时，
      // 不破坏打开中的视图。模块级 prev 跟踪（__treePrevSid），不新增 hook。
      useEffect(() => {
        const prev = TreeClientStore.prevSid;
        TreeClientStore.prevSid = currentSid || null;
        if (sel && sel.workspace) TreeClientStore.lastWs = sel.workspace;
        if (!prev || prev === currentSid) return;
        const ws = (sel && sel.workspace) || TreeClientStore.lastWs; // 离开到非树会话时 sel=null，用最后已知工作区
        if (!ws) return;
        rpc('release-card-session', { workspace: ws, sessionId: prev }).catch(() => { /* 静默 */ });
      }, [currentSid, sel, rpc]);
      // 空白复用保护·面板挂载清扫：触发器加载前/面板未挂载期间遗留的空白卡片会话仍登记在
      // 复用池。面板挂载时每工作区跑一次
      // sweep（host 侧：非根节点会话 ≠ 当前 && 仍空白 → 注销登记）。
      const sweptWsRef = useRef(null);
      useEffect(() => {
        const ws = sel && sel.workspace;
        if (!ws || sweptWsRef.current === ws) return;
        sweptWsRef.current = ws;
        rpc('sweep-blank-card-sessions', { workspace: ws, currentSessionId: currentSid || null }).catch(() => { /* 静默 */ });
      }, [sel, rpc, currentSid]);
      // 树归属三态：确证非成员才画「该对话不是树状思考模式。」兜底；resolving 期画布区留空
      // （sel=null 初值会被当解析中非成员 → 每次切换闪一瞬非树文案）。
      // 解析顺序：openNode 预取缓存（帧 1）→ 根命中（treeId===根会话 id）→ host tree-of-session 反查；
      // rpc 失败停在 resolving 重试，不拿失败当结论。树切换=根 session tab 切换。
      useEffect(() => {
        if (!currentSid) { setSel(null); setPhase('idle'); return; }
        // 快路①：预取缓存（跳转前已写入成员身份）→ 帧 1 即成员态。
        const cached = TreeClientStore.selCache.get(currentSid);
        if (cached) {
          let t = TreeClientStore.selObj.get(currentSid);
          if (!t) {
            t = (trees || []).find((x) => x.treeId === cached.treeId)
              || { workspace: cached.workspace, treeId: cached.treeId, title: String(cached.treeId).slice(0, 12), workspaceTitle: cached.workspace };
            TreeClientStore.selObj.set(currentSid, t);
          }
          setSel(t); setPhase('member');
          TreeClientStore.setMemberMemo(currentSid); // 快路①成员确认 → memo（胶囊零延迟源）
          return;
        }
        if (!treesReady) { setPhase('resolving'); return; } // 树清单未加载：resolving（不画兜底、不下结论）
        // 快路②：根命中。
        const root = (trees || []).find((x) => x.treeId === currentSid);
        if (root) {
          let t = TreeClientStore.selObj.get(currentSid);
          if (!t) { TreeClientStore.selObj.set(currentSid, root); t = root; }
          setSel(t); setPhase('member');
          TreeClientStore.setMemberMemo(currentSid); // 快路②根命中 → memo
          return;
        }
        // 负缓存（带 TTL）：确证非成员 → TTL 内不重查（手动刷新/rev 失效清空）。
        if (TreeClientStore.isNonMember(currentSid)) { setSel(null); setPhase('nonmember'); return; }
        setPhase('resolving');
        let cancelled = false;
        (async () => {
          try {
            let hit = null;
            try {
              // 改走 memberQuery 合并（同 sid 在途与 dock/胶囊路共享
              // 一条 rpc；fetchFn 经 sideAskEnv.rpc=本路 rpc prop 同一函数（apply 回填早于 slot
              // 注册），命中写 memberMemo 与本路下方 setMemberMemo 同值幂等）。rejection 落入
              // catch → 旧 host 兼容 node-of-session 反查回退语义不变。
              hit = await memberQuery.query(currentSid);
            } catch {
              // 旧 host 兼容（tree-of-session 未注册）：遍历树用既有 node-of-session 反查
              for (const t of (trees || [])) {
                try {
                  const h2 = await rpc('node-of-session', { workspace: t.workspace, sessionId: currentSid });
                  if (h2 && h2.treeId) {
                    hit = { treeId: h2.treeId, workspace: t.workspace, isRoot: h2.isRoot, nodeId: h2.nodeId };
                    break;
                  }
                } catch { /* ignore */ }
              }
            }
            if (cancelled) return;
            if (!hit || !hit.treeId) {
              TreeClientStore.markNonMember(currentSid);
              setSel(null); setPhase('nonmember');
              return;
            }
            const t = (trees || []).find((x) => x.treeId === hit.treeId)
              || { workspace: hit.workspace, treeId: hit.treeId, title: String(hit.treeId).slice(0, 12), workspaceTitle: hit.workspace };
            TreeClientStore.selObj.set(currentSid, t);
            if (typeof log === 'function') log('member tree=' + String(hit.treeId).slice(8, 16) + ' node=' + (hit.nodeId || 'null'));
            setSel(t); setPhase('member');
            TreeClientStore.setMemberMemo(currentSid); // 异步反查命中 → memo
          } catch {
            // rpc 失败：停在 resolving，2s 后重试（不拿失败当结论）。
            if (!cancelled) setTimeout(() => setResolveTick((x) => x + 1), 2000);
          }
        })();
        return () => { cancelled = true; };
      }, [trees, treesReady, currentSid, rpc, log, resolveTick]);
      //  树刷新广播订阅：旁问变更（建卡/升格/关窗）→ tick+1 → loadTree 重跑（原地流畅更新）。
      const [refreshTick, setRefreshTick] = useState(0);
      useEffect(() => {
        const fn = () => setRefreshTick((t) => t + 1);
        treeRefreshSubs.add(fn);
        return () => treeRefreshSubs.delete(fn);
      }, []);
      useEffect(() => { void loadTree(sel); }, [loadTree, sel, refreshTick]);

      // 2s 轻量 rev 探测——DSH 无树变更推送通道（EVENT-CONTRACT ），
      // 探测通道=list-trees 轮询的 rev 观测（apply 级行标记轮询 + 本面板 loadTrees/手动刷新
      // 写入 TreeClientStore 观测通道）。本 interval 纯内存比对（零 rpc）：当前树观测 rev
      // ≠ 缓存结构 rev → 条件重拉（loadTree 内部 shouldFetchStructure 判定）；rev 未变 →
      // 什么都不做（不重拉结构/不重渲染）。探测失败静默（下轮重试）。
      useEffect(() => {
        if (!sel || !sel.treeId) return undefined;
        const treeId = sel.treeId;
        let probing = false;
        const iv = setInterval(() => {
          if (probing) return;
          probing = true;
          try {
            const observed = TreeClientStore.getObservedRev(treeId);
            if (observed === null) return; // 观测通道未就绪（旧 host 无 rev/轮询未跑）→ 不判定
            if (observed !== TreeClientStore.structRev.get(treeId)) {
              void loadTree(sel, { rev: observed }); // rev 变化 → 条件重拉
            }
          } catch { /* 探测失败静默 */ } finally { probing = false; }
        }, 2000);
        return () => clearInterval(iv);
      }, [sel, loadTree]);

      const refresh = useCallback(() => {
        // 手动刷新清非成员负缓存 + 树清单缓存（ensureTreeTab 的 treeCache 随 list-trees 刷新失效）。
        // 手动刷新=显式意图 → force 重拉结构（rev 条件判定只约束 2s 探测通道）。
        TreeClientStore.clearNonMember();
        TreeClientStore.invalidateTreeCache();
        void loadTrees(); void loadTree(sel, { force: true });
      }, [loadTrees, loadTree, sel]);
      // 结构缓存：sel 定下后 structure 仍空 → 帧 1 用缓存种子（loadTree rpc 返回后刷新，陈旧兜底）。
      useEffect(() => {
        if (!sel || !sel.treeId || structure) return;
        const cached = TreeClientStore.structCache.get(sel.treeId);
        if (cached) setStructure(cached);
      }, [sel, structure]);

      // 当前会话所在节点（反查）。当前会话不在任何树 → null（不回退 activeNodeId，
      // 避免把树操作误作用到别的树/造成「只有一棵树」观感）。
      const currentNodeId = useMemo(() => {
        if (!structure || !currentSid) return null;
        const bySid = new Map();
        for (const n of (structure.nodes || [])) if (n.sessionId) bySid.set(n.sessionId, n.id);
        return bySid.get(currentSid) || null;
      }, [structure, currentSid]);

      // 卡片标题单一触发者=auto-context
      // 回合流水线（host，turn/end 后）或用户手动「AI标题」按钮（gen-card-title force:true）。
      // 多触发源（open-node/auto-context/客户端轮询）会致重复 LLM 调用与标题覆盖竞态。

      const createFrom = useCallback(async (nodeId, kind) => {
        if (!sel || !nodeId) return;
        try {
          const v = await rpc('create-node', { workspace: sel.workspace, treeId: sel.treeId, nodeId, kind });
          const title = v && v.node ? v.node.title : '?';
          flash(`已创建 ${kind === 'child' ? '子卡' : kind === 'parallel' ? '发散卡' : kind === 'branching' ? '分支卡' : '总结卡'}：${title}${v && v.existed ? '（既有，已定位）' : ''}`);
          await loadTree(sel);
        } catch (e) { flash(String((e && e.message) || e), true); }
      }, [rpc, sel, flash, loadTree]);

      // 点卡跳转：host open-node 返回会话 id（未绑定则 host 物化子代理形态会话）→ navigate。
      const openNode = useCallback(async (nodeId) => {
        if (!sel || !nodeId) return;
        try {
          const v = await rpc('open-node', { workspace: sel.workspace, treeId: sel.treeId, nodeId, currentSessionId: currentSid });
          if (log) log('open-node ' + nodeId + ' → ' + JSON.stringify(v && { sid: v.sessionId, self: v.selfHealed, attach: v.attach }));
          const sid = v && v.sessionId;
          if (log) log('nav sid=' + sid);
          if (sid) {
            // 预取：跳转前把目标会话的树归属写入缓存 → 面板重建帧 1 即成员态
            // （不再等异步 tree-of-session 返回才画树，根治「非树状思考」文案闪现）。
            TreeClientStore.selCache.set(sid, { treeId: sel.treeId, workspace: sel.workspace, nodeId });
            TreeClientStore.setMemberMemo(sid); // 目标会话成员身份已知 → memo
            navigate(sid);
          }
        } catch (e) {
          const m = String((e && e.message) || e);
          if (log) log('openNode err ' + m);
          flash(m, true);
        }
      }, [rpc, sel, flash, navigate]);

      const mutate = useCallback(async (nodeId, patch) => {
        if (!sel || !nodeId) return;
        try {
          await rpc('update-node', { workspace: sel.workspace, treeId: sel.treeId, nodeId, patch });
          await loadTree(sel);
        } catch (e) { flash(String((e && e.message) || e), true); }
      }, [rpc, sel, flash, loadTree]);

      // 设活跃=手动设树焦点不跳转（activeNodeId）：正确端点 set-active（api:693）；
      // 旧接线 update-node 空 patch 对 activeNodeId 无操作=空转按钮
      const setActive = useCallback(async (nodeId) => {
        if (!sel || !nodeId) return;
        try {
          await rpc('set-active', { workspace: sel.workspace, treeId: sel.treeId, nodeId });
          await loadTree(sel);
        } catch (e) { flash(String((e && e.message) || e), true); }
      }, [rpc, sel, flash, loadTree]);

      const removeNode = useCallback(async (nodeId) => {
        if (!sel || !nodeId) return;
        try {
          await rpc('delete-node', { workspace: sel.workspace, treeId: sel.treeId, nodeId });
          setConfirmDel(null);
          flash('节点及后代已删除');
          await loadTree(sel);
        } catch (e) { flash(String((e && e.message) || e), true); }
      }, [rpc, sel, flash, loadTree]);

      // 手动 links 增删：api link-card/unlink-card 同语义
      const linkCard = useCallback(async (nodeId, targetId, op) => {
        if (!sel || !nodeId || !targetId) return;
        try {
          await rpc(op === 'unlink' ? 'unlink-card' : 'link-card', { workspace: sel.workspace, treeId: sel.treeId, nodeId, targetId });
          await loadTree(sel);
        } catch (e) { flash(String((e && e.message) || e), true); }
      }, [rpc, sel, flash, loadTree]);

      // 蒸馏元信息（最新 digest，挂载/切树刷新）。触发面=tree_digest 工具/自动化任务/dock 条蒸馏按钮。
      const refreshDigestInfo = useCallback(async (ws) => {
        if (!ws) { setDigestInfo(null); return; }
        try {
          const v = await rpc('latest-digest', { workspace: ws });
          setDigestInfo(v || null);
        } catch { setDigestInfo(null); }
      }, [rpc]);
      useEffect(() => {
        if (sel && sel.workspace) void refreshDigestInfo(sel.workspace);
      }, [sel, refreshDigestInfo]);

      // 卡片标题 AI 生成——只做 tree 节点标题。
      // 手动按钮=显式意图 force:true（可覆盖手动命名；titleManual 门只挡 open-node 自动路径）。
      const genTitle = useCallback(async (nodeId) => {
        if (!sel || !sel.workspace || !sel.treeId) return;
        try {
          const r = await rpc('gen-card-title', { workspace: sel.workspace, treeId: sel.treeId, nodeId, force: true });
          if (r && r.ok) flash(`标题已更新：${r.title}（${r.via === 'llm' ? 'AI 生成' : '兜底截取'}）`);
          else if (r && r.reason === 'no_content') flash('卡片还没有对话内容，无法生成标题', true);
          else if (r && r.reason === 'root_not_allowed') flash('根节点标题走自动命名，不用 AI 生成', true);
          else flash(String((r && r.reason) || '生成失败'), true);
          await loadTree(sel);
        } catch (e) { flash(String((e && e.message) || e), true); }
      }, [rpc, sel, flash, loadTree]);

      // 画布：布局纯函数 + 容器宽（ResizeObserver）+ hover/菜单态
      const wrapRef = useRef(null);
      const [paneW, setPaneW] = useState(320);
      const [paneH, setPaneH] = useState(0);
      // callback ref 挂 ResizeObserver：旧 useEffect([]) 在挂载时
      // canvas-wrap 尚未渲染（sel 异步）→ wrapRef.current=null → RO 永不挂 → paneW/paneH 冻在默认值。
      const roRef = useRef(null);
      const attachWrap = useCallback((el) => {
        wrapRef.current = el;
        if (roRef.current) { try { roRef.current.disconnect(); } catch { /* ignore */ } roRef.current = null; }
        if (!el) return;
        try { setPaneW(el.clientWidth || 320); setPaneH(el.clientHeight || 0); } catch { /* ignore */ }
        if (typeof ResizeObserver !== 'function') return;
        const ro = new ResizeObserver(() => { try { setPaneW(el.clientWidth || 320); setPaneH(el.clientHeight || 0); } catch { /* ignore */ } });
        ro.observe(el);
        roRef.current = ro;
      }, []);
      // 复测收敛：会话切换/HMR 后 RO 可能不再触发，paneW/paneH 冻旧值→横滚残留。
      // 无依赖 useLayoutEffect 裸 setState 会撞滚动条反馈振荡→React #185 更新风暴（实证）；
      // 故加护栏：≥250ms 限流 + 每挂载最多 8 次修正，振荡时自动 bail 不再烧渲染。
      const corrRef = useRef({ t: 0, n: 0 });
      useLayoutEffect(() => {
        const el = wrapRef.current;
        if (!el) return;
        const c = corrRef.current;
        const now = Date.now();
        if (now - c.t < 250 || c.n >= 8) return;
        const w = el.clientWidth || 320;
        const h = el.clientHeight || 0;
        if (w === paneW && h === paneH) return;
        c.t = now; c.n += 1;
        setPaneW(w); setPaneH(h);
      });
      // 临时节点默认隐藏 + 面板「临时卡」开关（画布默认干净；隐藏态临时卡仍归
      // 旁问小窗管，数据层不变——ephemeral 节点=盘上真源，画布渲染纯展示层）。
      const [showEph, setShowEph] = useState(false);
      // 树归档纯推导：根 session ∈ workspace 快照 archivedSessionIds → 树归档（client 读快照，树侧不存状态）。
      // archivedProbe 经 apply（持有 ctx）以 prop 传入——模块作用域组件拿不到 ctx；nodes 是数组、
      // 字符串 id 下标恒 undefined，根 sessionId 经数组 find 取。
      // 契约：ctx.workspaces.list.getSnapshot().archivedSessionIds（dsh-client-ui-workspace 同范式）。
      // diag 收敛为每组件生命周期一次——rev 驱动的 structure 变化使 effect 重跑，
      // ref 守卫跨重跑避免 diag 重发（横幅判定与 2s 轮询完全不动；重挂载=新生命周期=新 diag）。
      const [rootArchived, setRootArchived] = useState(false);
      const probeDiagRef = useRef(false);
      useEffect(() => {
        let stop = false;
        const tick = () => {
          try {
            const snap = typeof archivedProbe === 'function' ? archivedProbe() : null;
            const nodesArr = structure && Array.isArray(structure.nodes)
              ? structure.nodes
              : Object.values((structure && structure.nodes) || {});
            const rootNode = structure && structure.root
              ? nodesArr.find((n) => n && n.id === structure.root)
              : null;
            const rootSid = rootNode ? rootNode.sessionId : null;
            const arch = snap && Array.isArray(snap.archivedSessionIds) ? snap.archivedSessionIds : [];
            if (!stop) setRootArchived(!!(rootSid && arch.includes(rootSid)));
            if (!probeDiagRef.current) {
              probeDiagRef.current = true;
              setDiag('archived-probe ' + (snap ? 'ok archived=' + arch.length : 'unavailable')
                + ' rootSid=' + String(rootSid || 'null').slice(8, 16));
            }
          } catch { if (!stop) setRootArchived(false); }
        };
        tick();
        const iv = setInterval(tick, 2000);
        return () => { stop = true; clearInterval(iv); };
      }, [structure, archivedProbe]);
      const visStructure = useMemo(
        () => (structure && !showEph ? { ...structure, nodes: treeVisibleNodes(structure.nodes, false) } : structure),
        [structure, showEph],
      );
      const ephCount = useMemo(() => treeEphCount(structure && structure.nodes), [structure]);
      const layout = useMemo(() => treeLayout(visStructure, paneW, currentNodeId, paneH), [visStructure, paneW, paneH, currentNodeId]);
      // 容器交互照通用形态：
      // 拖拽平移（mousedown/mousemove 滚 scrollLeft/Top + 5px 阈值 onClickCapture 抑制误点）
      // + 滚动结束后 3s 再居中 + b flag 程序滚动期抑制再居中
      // 注：必须位于 layout 声明之后（scrollCurrent deps 引用 layout，前置=TDZ ReferenceError）
      const panRef = useRef({ down: false, moved: false, sx: 0, sy: 0, sl: 0, st: 0 });
      const bRef = useRef(false);
      const recenterRef = useRef(null);
      const scrollCurrent = useCallback(() => {
        const el = wrapRef.current;
        if (!el || !currentNodeId) return;
        if (!layout.nodes.some((x) => x.id === currentNodeId)) return;
        bRef.current = true;
        // y=整棵树居中（treeViewportTarget），x=当前节点居中。
        try {
          const t = treeViewportTarget(layout, currentNodeId, el.clientWidth, el.clientHeight);
          el.scrollTo({ left: t.left, top: t.top, behavior: 'smooth' });
        } catch { /* ignore */ }
        setTimeout(() => { bRef.current = false; }, 500);
      }, [currentNodeId, layout]);
      const armRecenter = useCallback(() => {
        if (bRef.current) return;
        clearTimeout(recenterRef.current);
        recenterRef.current = setTimeout(scrollCurrent, 3000);
      }, [scrollCurrent]);
      useEffect(() => {
        if (layout.nodes.length > 0) scrollCurrent();
      }, [currentNodeId, scrollCurrent, layout.nodes.length]);
      // 视口记忆：面板重建帧 1 瞬时恢复上次视图位置（treeId 为键；同树=同内容几何=视觉无缝），
      // 随后 scrollCurrent 从恢复位平滑平移到新节点居中 = 「从旧视角平移到位」（用户预期），不是从角落飞入。
      // 首访某棵树（无记忆）→ 瞬时居中（无动画），同样避免角落飞入。容器几何未测出（attachWrap/RO）时跳过等下次触发。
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
            // 首访瞬时定位：x 当前节点居中、y 整棵树居中（同 scrollCurrent 口径）。
            const t = treeViewportTarget(layout, currentNodeId, el.clientWidth, el.clientHeight);
            el.scrollLeft = Math.max(0, Math.min(t.left, el.scrollWidth - el.clientWidth));
            el.scrollTop = Math.max(0, Math.min(t.top, el.scrollHeight - el.clientHeight));
          }
          restoredForRef.current = treeId;
          if (typeof log === 'function') log('viewport ' + (saved ? 'restored' : 'centered') + ' tree=' + String(treeId).slice(8, 16));
        } catch { /* 几何未就绪；下次触发重试 */ }
      }, [sel, layout.nodes.length, currentNodeId, paneH, log]);
      const [hoveredId, setHoveredId] = useState(null);
      const [menu, setMenu] = useState(null); // {nodeId, x, y}（wrap 内坐标）
      const nodeById = useMemo(() => {
        const m = new Map();
        for (const n of (structure && Array.isArray(structure.nodes) ? structure.nodes : [])) m.set(n.id, n);
        return m;
      }, [structure]);
      const hoveredNode = hoveredId ? nodeById.get(hoveredId) : null;
      const hoveredPos = hoveredId ? layout.nodes.find((n) => n.id === hoveredId) : null;

      // 右键菜单坐标 clamp（viewport fixed 定位；菜单估宽 160/高 320）
      const clampMenu = (m) => {
        const w = (typeof window !== 'undefined' && window.innerWidth) || 1200;
        const hh = (typeof window !== 'undefined' && window.innerHeight) || 800;
        return Object.assign({}, m, {
          x: Math.max(0, Math.min(m.x, w - 160)),
          y: Math.max(0, Math.min(m.y, hh - 320)),
        });
      };
      // 菜单外点击关闭：veil 遮罩与菜单 z-index/stacking context
      // 互坑（菜单可见但点击被 veil 截=点任何菜单项即关且动作不执行）——废 veil，改 document 级
      // mousedown（capture）判 menuRef.contains 关菜单；无遮罩元素=无截击问题。
      const menuRef = useRef(null);
      useEffect(() => {
        if (!menu) return undefined;
        const h = (e) => {
          // 只响应左键：右键 mousedown 可能晚于 contextmenu 到达（合成事件序），
          // 不 guard 会把刚开的菜单立刻关掉。
          if (e.button !== 0) return;
          if (menuRef.current && !menuRef.current.contains(e.target)) setMenu(null);
        };
        document.addEventListener('mousedown', h, true);
        return () => document.removeEventListener('mousedown', h, true);
      }, [menu]);
      return h('div', { className: 'dsh-tree-panel', 'data-panel': PANEL_KEY },
        // 悬浮层：顶部控件与消息行不占画布布局高度——若它们异步逐个出现/消失会
        // 挤压 flex 画布容器恒变尺寸（画布高→svg 高/居中/滚动重算 = 重载/切换时画布剧烈抖）。
        // absolute 悬浮 + pointer-events 治理：列透明放行、子控件恢复可点，命中区与布局一致。
        h('div', { className: 'dsh-tree-overlay' },
          h('div', { className: 'dsh-tree-head' },
            h(TreeIcon),
            h('span', { className: 'dsh-tree-title' }, PANEL_LABEL),
            // 树切换=根 session tab 切换：去掉树选择器，
            // 面板只显示当前会话（若为根）对应的树。
            h('button', { type: 'button', className: 'dsh-tree-act', title: '刷新树', onClick: refresh }, '刷新'),
            // 删树入口收敛根节点右键菜单（菜单内二次确认）。
            sel ? h('button', {
              type: 'button',
              className: 'dsh-tree-act' + (showEph ? ' dsh-tree-act-on' : ''),
              title: showEph
                ? '隐藏临时卡（画布上的旁问临时节点；隐藏态卡片仍归旁问小窗管）'
                : '显示临时卡（画布上的旁问临时节点；显示态右键菜单可删）',
              onClick: () => setShowEph((v) => !v),
            }, `临时卡·${ephCount}`) : null,
            sel ? h('span', { className: 'dsh-tree-meta' }, `${treeVisibleNodes(structure && structure.nodes, showEph).length} 节点`) : null,
          ),
          digestInfo ? h('div', { className: 'dsh-tree-msg', style: { opacity: 0.7 } }, `最新蒸馏：${digestInfo.title}（${digestInfo.createdAt}）`) : null,
          msg ? h('div', { className: 'dsh-tree-msg' + (err ? ' dsh-tree-msg-err' : '') }, msg) : null,
          // 基于当前会话的操作条。
          h('div', { className: 'dsh-tree-opbar' },
            h(ActionBtn, { label: '子卡', title: '创建子卡（depth+1，物化会话并跳转）', disabled: !currentNodeId, onClick: () => void createFrom(currentNodeId, 'child') }),
            h(ActionBtn, { label: '发散', title: '创建发散卡（同源同层，不继承层级）', disabled: !currentNodeId, onClick: () => void createFrom(currentNodeId, 'parallel') }),
            h(ActionBtn, { label: '分支', title: '创建分支卡（默认继承到源卡末条消息；START=首条前分叉不继承）', disabled: !currentNodeId, onClick: () => void createFrom(currentNodeId, 'branching') }),
            h(ActionBtn, { label: '总结', title: '创建总结卡（每卡至多一个；总结卡不可派生）', disabled: !currentNodeId, onClick: () => void createFrom(currentNodeId, 'summary') }),
            h(ActionBtn, { label: '蒸馏', title: '蒸馏树（digest 周期摘要+树记忆+项目记忆）', disabled: !sel, onClick: () => void runDigestNow() }),
          ),
          // 归档横幅：根 session 归档=树归档（纯推导，client 读 workspace 快照）。
          sel && rootArchived ? h('div', { className: 'dsh-tree-msg' }, '根 session 已归档，树归档：在 DSH 取消归档根 session 可恢复（归档期间画布隐藏）。') : null,
          // 真非成员会话（不属于任何树）：现有树列表（跳根 tab，发现性）。
          // 成员会话由 sel 派生（tree-of-session 反查）渲染整树，不走这里。
          // 新建树入口已移除。
          // 非树 session 开树 tab=居中一行字提示。
          // 确证非成员（phase）才画：resolving 期不画此句——节点切换不再闪一瞬非树文案。
          phase === 'nonmember' ? h('div', { className: 'dsh-tree-msg', style: { textAlign: 'center' } }, '该对话不是树状思考模式。') : null,
          sel && layout.nodes.length === 0 ? h('div', { className: 'dsh-tree-empty' }, '当前树为空。') : null,
        ),
        // 画布：
        // 详细信息=悬停卡；操作=右键菜单；顶部按钮（head/opbar）暂不改。
        sel && !rootArchived && layout.nodes.length > 0 ? h('div', {
          className: 'dsh-tree-canvas-wrap', ref: attachWrap,
          // 视口记忆：滚动/拖拽即存位置（treeId 为键）；拖拽直赋 scrollLeft 也触发 scroll 事件。
          onScroll: (e) => {
            try {
              const tid = sel && sel.treeId;
              if (tid && e && e.target) TreeClientStore.viewport.set(tid, { sl: e.target.scrollLeft || 0, st: e.target.scrollTop || 0 });
            } catch { /* ignore */ }
            armRecenter();
          },
          onMouseDown: (e) => {
            const el = wrapRef.current; if (!el) return;
            panRef.current = { down: true, moved: false, sx: e.pageX - el.offsetLeft, sy: e.pageY - el.offsetTop, sl: el.scrollLeft, st: el.scrollTop };
          },
          onMouseMove: (e) => {
            const p = panRef.current, el = wrapRef.current;
            if (!p.down || !el) return;
            e.preventDefault();
            const dx = (e.pageX - el.offsetLeft) - p.sx, dy = (e.pageY - el.offsetTop) - p.sy;
            if (Math.abs(dx) > 5 || Math.abs(dy) > 5) p.moved = true;
            el.scrollLeft = p.sl - dx; el.scrollTop = p.st - dy;
            armRecenter();
          },
          onMouseUp: () => { panRef.current.down = false; },
          onMouseLeave: () => { panRef.current.down = false; },
          onClickCapture: (e) => { if (panRef.current.moved) { e.stopPropagation(); panRef.current.moved = false; } },
        },
          h(TreeCanvas, {
            layout, nodeById, currentNodeId, hoveredId,
            onHover: setHoveredId,
            onOpen: (id) => { setHoveredId(null); void openNode(id); },
            onMenu: (id, x, y) => setMenu({ nodeId: id, x, y }),
            wrapRef,
            // overlay（悬停卡/重命名浮卡）放滚动容器内：节点坐标=svg 空间，随内容滚动对齐
            overlay: h(React.Fragment, null,
          // 悬停详情卡（鼠标悬浮才显示详细信息）
          hoveredNode && hoveredPos && (!renaming || renaming.nodeId !== hoveredNode.id)
            ? h('div', {
                className: 'dsh-tree-hovercard',
                style: { left: hoveredPos.x, top: hoveredPos.y + nodeRadius(hoveredNode.displayKind || layoutKind(hoveredNode)) + 16 },
              },
                h('div', { style: { fontWeight: 600, fontSize: 12 } }, hoveredNode.title || hoveredNode.id),
                // Hover card shows only title + nature ( user ruling "no need for inherits-from-xxx"); source/state info all removed.
                h('div', { style: { opacity: 0.75 } }, KIND_LABEL[kindOfDisplay(hoveredNode)] || ''),
              )
            : null,
          // 重命名浮卡（原行内 input 迁到节点位）
          renaming && (() => {
            const p = layout.nodes.find((n) => n.id === renaming.nodeId);
            if (!p) return null;
            // GUI 重命名=显式手动命名意图——patch.manual:true
            //（updateNode 的 titleManual 不再由 title patch 隐含置位）。仅标题真实变化才带
            // manual（onBlur 同名触发=no-op，不置 manual——与旧「title!==现值才置」语义一致）。
            const commitRename = () => {
              const cur = (nodeById.get(renaming.nodeId) || {}).title;
              const next = renaming.value.trim() || cur;
              const patch = { title: next };
              if (next !== cur) patch.manual = true;
              void mutate(renaming.nodeId, patch);
              setRenaming(null);
            };
            return h('div', { className: 'dsh-tree-rename-card', style: { left: p.x, top: p.y + 14 } },
              h('input', {
                autoFocus: true,
                className: 'dsh-tree-rename',
                value: renaming.value,
                onChange: (e) => setRenaming({ nodeId: renaming.nodeId, value: e.target.value }),
                onClick: (e) => e.stopPropagation(),
                onKeyDown: (e) => {
                  if (e.key === 'Enter') { commitRename(); }
                  if (e.key === 'Escape') setRenaming(null);
                },
                onBlur: () => { commitRename(); },
              })
            );
          })(),
            ),
          }),
          // 节点右键菜单（操作收口；veil 点击关闭）——**viewport fixed + z-45**（旧 wrap 内 absolute z-40
          // 被祖先 stacking context 压到 veil z-35 之下=点击被 veil 截的根因）：
          // 坐标=clientX/clientY 视口系（fixed）+ viewport clamp；z-45>veil z-35 跳出 wrap 祖先 context。
          menu ? h(TreeContextMenu, {
            menu: clampMenu(menu), node: nodeById.get(menu.nodeId), structure, confirmDel, menuRef,
            onClose: () => { setMenu(null); setConfirmDel(null); },
            onOpen: openNode, onMutate: mutate, onGenTitle: genTitle, onRemove: removeNode, onSetActive: setActive,
            onCreate: (id, kind) => { setMenu(null); void createFrom(id, kind); },
            onRename: (id) => { setMenu(null); setRenaming({ nodeId: id, value: (nodeById.get(id) || {}).title || '' }); },
            onAskDel: (id) => setConfirmDel(id),
            onDelTree: () => { void deleteTree(); },
            onLink: (id, t) => { setMenu(null); void linkCard(id, t, 'link'); },
            onUnlink: (id, t) => { setMenu(null); void linkCard(id, t, 'unlink'); },
          }) : null,
        ) : null,
      );
    }
export { TreePanel };
