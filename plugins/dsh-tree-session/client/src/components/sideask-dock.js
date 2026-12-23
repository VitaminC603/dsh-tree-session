// src/components/sideask-dock.js — 旁问 dock（conversation.input.dock；物理拆分；原 client.js L2298-2453 整段搬移）。

import { h, useState, useEffect } from '../ui.js';
import { sidFrom, requestTreeRefresh, setDiag, treeRefreshSubs } from '../env.js';
import { memberQuery } from '../sideask-runtime.js';
import { SideAskBubble } from './sideask-bubble.js';

    function SideAskDock({ store, rpc, onToast, getSession, navigate }) {
      const [, bump] = useState(0);
      useEffect(() => store.subscribe(() => bump((t) => t + 1)), [store]);
      // 升格更多菜单（上弹，body 级 fixed 浮层——直接挂 document.body，脱离气泡
      // overflow:hidden/backdrop-filter 与任何 transform 祖先的裁剪/坐标偏移；以省略号按钮
      // 视口矩形居中于其正上方，靠边时夹回视口内）。点外面/Esc/滚动/resize 关闭。
      const [promoteMenu, setPromoteMenu] = useState(null); // { bubble, rect:{left,right,top,width,height} }
      useEffect(() => {
        if (!promoteMenu) return undefined;
        const el = document.createElement('div');
        el.className = 'dsh-tree-menu dsh-tree-promote-menu';
        el.setAttribute('role', 'menu');
        el.style.position = 'fixed';
        const mkItem = (label, kind) => {
          const b = document.createElement('button');
          b.type = 'button';
          b.setAttribute('role', 'menuitem');
          b.textContent = label;
          b.addEventListener('click', (ev) => { ev.stopPropagation(); void promoteTo(promoteMenu.bubble, kind); });
          return b;
        };
        el.append(mkItem('升格为发散卡', 'divergent'), mkItem('升格为分支卡', 'branch'));
        document.body.append(el);
        // 位置：菜单水平中心 = 省略号按钮中心；底边 = 按钮顶边 - 6（始终在省略号正上方）。
        const r = promoteMenu.rect;
        const w = el.offsetWidth || 132;
        const h = el.offsetHeight || 68;
        const vw = window.innerWidth || document.documentElement.clientWidth || 1024;
        const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), Math.max(8, vw - w - 8));
        const top = Math.max(8, r.top - h - 6);
        el.style.left = left + 'px';
        el.style.top = top + 'px';
        const onDown = (e) => {
          if (el.contains(e.target)) return;
          setPromoteMenu(null);
        };
        const onKey = (e) => { if (e && e.key === 'Escape') setPromoteMenu(null); };
        const close = () => setPromoteMenu(null);
        document.addEventListener('mousedown', onDown, true);
        document.addEventListener('keydown', onKey, true);
        window.addEventListener('resize', close);
        window.addEventListener('scroll', close, true);
        return () => {
          try { el.remove(); } catch { /* ignore */ }
          document.removeEventListener('mousedown', onDown, true);
          document.removeEventListener('keydown', onKey, true);
          window.removeEventListener('resize', close);
          window.removeEventListener('scroll', close, true);
        };
      }, [promoteMenu]);
      const promoteTo = async (bubble, kind) => {
        setPromoteMenu(null);
        if (!bubble) return;
        try {
          await rpc('side-ask/promote', { workspace: bubble.workspace, treeId: bubble.treeId, nodeId: bubble.nodeId, kind });
          // branch 升格披露（SideAskBubble.promote 同语义）——
          // 仅拓扑变更；已物化卡不注入来源历史。
          if (kind === 'branch' && onToast) onToast('已升格为分支卡（仅拓扑变更；已物化卡不注入来源历史）');
          store.remove(bubble.id);
          requestTreeRefresh();
        } catch (e) { if (onToast) onToast(String((e && e.message) || e)); }
      };
      const openPromoteMenu = (anchor, bubble) => {
        if (!anchor || !bubble) return;
        const r = anchor.getBoundingClientRect();
        setPromoteMenu((prev) => (prev && prev.bubble && prev.bubble.id === bubble.id
          ? null
          : { bubble, rect: { left: r.left, right: r.right, top: r.top, width: r.width, height: r.height } }));
      };
      // dock 自带 sid 轮询（TreePanel 有 bumpSid 而 dock 没有）：挂载时 getSession 未就绪
      // curSid=null，store 空又无 bump → dock 冻死、reconcile 再不跑（症状：重启后进 tab
      // 不会自动加载已有的临时旁问卡）。1.5s 轮询跟随会话就绪/切换，旁问卡在本地存在即显示。
      //  延迟优化·二阶：会话未就绪期 300ms 快相轮询——dock 是与会话视图同挂的
      // 最早挂载点，sid 一拿到 reconcile 即预热成员 memo（旁问胶囊选中即出）；首次拿到
      // sid 后回落 1.5s 稳态轮询（reconcile 由 curSid 变化驱动，bump 重渲染不多发 rpc）。
      const [, bumpSid] = useState(0);
      const [sidReady, setSidReady] = useState(false);
      useEffect(() => {
        const iv = setInterval(() => bumpSid((t) => t + 1), sidReady ? 1500 : 300);
        return () => clearInterval(iv);
      }, [sidReady]);
      //  切进 tab（dock 挂载）清扫：全部卡片默认折叠；新建卡不受影响（默认展开看答案流）。
      useEffect(() => {
        try { for (const b of store.list()) store.update(b.id, { collapsed: true }); } catch { /* ignore */ }
      }, []);
      let curSid = null;
      try { curSid = sidFrom(typeof getSession === 'function' ? getSession() : undefined); } catch { /* ignore */ }
      // sid 已拿到 → 回落稳态轮询（300ms 快相结束）。
      useEffect(() => { if (curSid) setSidReady(true); }, [curSid]);
      //  派生：树 ephemeral 发散节点=唯一真源，
      // dock 卡=parallelSourceId===当前节点 的 ephemeral 节点派生；store 只持气泡运行态（轮询/折叠/错误窗）。
      // reconcile 触发=curSid 变化/树刷新广播/挂载；重启后 store 空→reconcile 从节点重建（卡不随重启丢）。
      const [syncTick, setSyncTick] = useState(0);
      useEffect(() => {
        const fn = () => setSyncTick((t) => t + 1);
        treeRefreshSubs.add(fn);
        return () => treeRefreshSubs.delete(fn);
      }, []);
      useEffect(() => {
        setDiag('sideask reconcile effect curSid=' + curSid);
        if (!curSid) return undefined;
        let stop = false;
        (async () => {
          try {
            //  延迟优化·二阶：走合并查询（与胶囊挂载共享在途 rpc；命中写 memo——
            // dock 是与会话视图同挂的最早挂载点 = 胶囊 memo 最早预热源）。
            const t = await memberQuery.query(curSid);
            if (stop) return;
            if (!t || !t.treeId) {
              // 非树会话：无旁问语义→清带节点卡（错误窗保留，它带失败原因）。
              for (const b of store.list()) if (b.nodeId) store.remove(b.id);
              return;
            }
            const g = await rpc('get-tree', { workspace: t.workspace, treeId: t.treeId });
            if (stop) return;
            const nodes = (g && g.structure && g.structure.nodes) || [];
            // 根会话 node-of-session cardNodeId=null（sessions.js:28 实证）→ 当前节点回退树根节点；
            // 否则 curNid=null → eph 空 → 删除循环清掉新建卡（症状：卡片闪一下马上消失）。
            const n = await rpc('node-of-session', { workspace: t.workspace, sessionId: curSid });
            if (stop) return;
            const rootNd = nodes.find((x) => x && x.kind === 'root');
            const curNid = (n && n.nodeId) || (n && n.isRoot && rootNd ? rootNd.id : null);
            const eph = nodes.filter((x) => x && x.ephemeral === true && curNid && x.parallelSourceId === curNid);
            setDiag('sideask reconcile curNid=' + curNid + ' eph=' + eph.map((x) => x.id).join(',') + ' store=' + store.list().map((b) => b.id).join(','));
            const have = new Map(store.list().map((b) => [b.nodeId, b]));
            for (const nd of eph) {
              if (!have.has(nd.id)) {
                store.add({
                  id: String(nd.id), nodeId: nd.id, sessionId: nd.sessionId || null,
                  workspace: t.workspace, treeId: t.treeId,
                  title: String(nd.title || '').replace(/^旁问 · /, ''),
                  ephemeral: true, state: 'answering', text: '', collapsed: true,
                });
              } else if (have.get(nd.id).sessionId !== (nd.sessionId || null)) {
                store.update(have.get(nd.id).id, { sessionId: nd.sessionId || null });
              }
            }
            for (const b of store.list()) {
              if (b.nodeId && !eph.some((nd) => nd.id === b.nodeId)) store.remove(b.id);
            }
          } catch {
            //  rpc 失败/未就绪：3s 后自触发重试（syncTick），不等外部触发——
            // 重启后首屏 rpc 通道未就绪时 reconcile 不能一次失败就永眠。
            if (!stop) setTimeout(() => setSyncTick((t) => t + 1), 3000);
          }
        })();
        return () => { stop = true; };
      }, [curSid, syncTick]);
      const items = store.list();
      // 管理动作回树 UI（session 视图 dock 只留气泡栈）。
      if (!items.length) return null;
      return h('div', { className: 'dsh-tree-btw-dock' },
        items.map((b) => h(SideAskBubble, {
          key: b.id, bubble: b, store, rpc, onToast, navigate,
          onPromote: (kind) => promoteTo(b, kind),
          onOpenPromoteMenu: openPromoteMenu,
        })));
    }
export { SideAskDock };
