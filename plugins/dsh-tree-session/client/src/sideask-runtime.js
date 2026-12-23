// src/sideask-runtime.js — 旁问运行时。
// sideAskStore（气泡栈）/memberQuery（成员查询合并实例）/checkTreeMember（fail-open 判定）/markedTermKind/
// sideAskRunner（建临时卡+自动提问）/过程行图标映射/memberMemoInit（菜单与胶囊共用 lazy 初值）。

import { h, SPR_ICONS } from './ui.js';
import { sideAskEnv, sideAskToast, requestTreeRefresh, sidFrom } from './env.js';
import { TreeClientStore } from './client-store.js';
import { createMemberQueryCoalescer } from './member-query.js';

    // ===== 旁问：terms fence chip 条 + btw 式气泡栈=====
    // 树模式会话 ```terms fence → chip 条（fence hoc slot
    // key='terms'；streaming 回退源码块=MathFenceLayer 范式 FenceLayers.tsx:21-23）
    // → chip 点击 = rpc side-ask/start（临时卡+自动提问）→ btw 式气泡栈（input.dock）
    // 轮询 get-session-messages 取答案。临时卡关窗即删（dispose）；升格=转正（promote）。
    // 气泡正文=纯文本 pre-wrap（markdown 升级归 P0：MarkdownText 需 locale seat，btw host-markdown 范式）。
    function createSideAskStore() {
      const items = [];
      const listeners = new Set();
      const emit = () => { for (const l of Array.from(listeners)) { try { l(); } catch { /* ignore */ } } };
      return {
        list: () => items.slice(),
        subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
        add(bubble) { items.push(bubble); emit(); return bubble; },
        update(id, patch) { const b = items.find((x) => x.id === id); if (b) { Object.assign(b, patch); emit(); } },
        remove(id) { const i = items.findIndex((x) => x.id === id); if (i >= 0) { items.splice(i, 1); emit(); } },
      };
    }
    // ===== 旁问共享 runner=====
    const sideAskStore = createSideAskStore();
    const BUBBLE_MD_LABELS = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' };
    // 树成员异步检查：组件内挂载时异步查 tree-of-session（factory 作用域轮询 ref 同步门控——
    // 轮询不跑/失败即卡 false，胶囊按钮与右键菜单全哑）；失败 fail-open（点击兜底由 host not_in_tree 拒绝）。
    // 查询走 memberQuery 合并（同 sid 在途共享一条 rpc）；
    // memo 写入收口进 fetchFn（dock 预热/面板反查/胶囊挂载全路径共享预热）。
    const memberQuery = createMemberQueryCoalescer(async (sid) => {
      const v = await sideAskEnv.rpc('tree-of-session', { sessionId: sid });
      if (v && v.nodeId) TreeClientStore.setMemberMemo(sid); // 命中 → memo（全路径共享）
      return v || null;
    });
    async function checkTreeMember() {
      try {
        const gs = sideAskEnv.getSession;
        if (typeof gs !== 'function' || typeof sideAskEnv.rpc !== 'function') return true; // env 未回填 → fail-open
        const sid = sidFrom(gs());
        if (!sid) return true; // fail-open：会话源缺失不藏入口，真非树由 host not_in_tree 兜底
        //  延迟优化：成员 memo 命中=同步返回（旁问胶囊/按钮零延迟出）；memo 源=
        // 面板 sel 解析 effect / openNode 预取 / dock reconcile（与 tree-of-session 判定同源）；
        // miss 才走合并 rpc（每次挂载裸 rpc=逐工作区全扫，感知延迟随工作区数放大）。fail-open 不变。
        if (TreeClientStore.getMemberMemo(sid)) return true;
        const v = await memberQuery.query(sid);
        return !!(v && v.nodeId);
      } catch { return true; /* fail-open：真非树会话由 rpc not_in_tree 兜底拒绝 */ }
    }
    // 选区是否落在 code span：code 内→term，否则 selection。
    function markedTermKind() {
      try {
        const sel = document.getSelection();
        if (!sel || sel.rangeCount === 0) return 'selection';
        const node = sel.getRangeAt(0).startContainer;
        const el = node && node.nodeType === 3 ? node.parentElement : node;
        // dsh-term-patch：@@term@@ 标记=link 节点（href=https://dsh-term.local/t/…，host 补丁 mdast 变换）→ 落标记内按词。
        const anchor = el && typeof el.closest === 'function' ? el.closest('a[href^="https://dsh-term.local/t/"]') : null;
        return anchor ? 'term' : 'selection';
      } catch { return 'selection'; }
    }
    // chip 条/右键菜单/胶囊条目共用：rpc side-ask/start → 临时卡气泡（existed→复用 toast；失败→错误窗）。
    async function sideAskRunner(text, kind) {
      const t = String(text ?? '').trim();
      if (!t) return;
      try {
        let sid = null;
        try { const gs = sideAskEnv.getSession; if (typeof gs === 'function') sid = sidFrom(gs()); } catch { /* ignore */ }
        if (!sid) { sideAskToast('拿不到当前会话，请重试'); return; }
        if (typeof sideAskEnv.rpc !== 'function') { sideAskToast('RPC 通道未就绪，请重试'); return; }
        const v = await sideAskEnv.rpc('side-ask/start', { sessionId: sid, sourceText: t, kind });
        if (v && v.existed) {
          // 复用态措辞区分临时卡/正式卡（临时卡树面板虚线可见，关小窗即删）。
          sideAskToast(v.ephemeral === true
            ? `「${t}」已有临时卡，已复用（树面板「临时卡」开关可显其节点；关闭小窗即删）`
            : `「${t}」已有卡片，已复用（想法树面板可见）`);
          return;
        }
        // ownerSid 复用 runner 已验证非空的 sid（ 曾重算 getSession() 失败静默 null→过滤全保留）；
        // sid 非空才走到这里（null 早已 toast 返回），故 ownerSid 必非空。
        sideAskStore.add({
          id: String(v.nodeId || t), nodeId: v.nodeId, sessionId: v.sessionId,
          workspace: v.workspace, treeId: v.treeId,
          title: t, ephemeral: v.ephemeral !== false, state: 'answering', text: '',
          ownerSid: sid, // 小窗按创建会话归属过滤（跨会话不跟窗）
        });
        requestTreeRefresh(); // 建卡后树同步
      } catch (e) {
        // 失败可见化：错误态小窗。
        const msg = String((e && e.message) || e);
        sideAskStore.add({ id: 'err-' + Date.now(), nodeId: null, sessionId: null, workspace: null, treeId: null, title: t, ephemeral: false, state: 'error', text: msg });
        sideAskToast(msg);
      }
    }

    //  过程行图标（主窗 ChatGroupSeat.tsx:41-48 同款映射；ui-primitives 图标表同源）。
    function sideAskIconEl(name) {
      if (!SPR_ICONS) return null;
      const C = name === 'think' ? SPR_ICONS.IconThinkOutlineRegular
        : name === 'chevronUp' ? SPR_ICONS.IconChevronUpOutlineRegular
          : name === 'chevronDown' ? SPR_ICONS.IconChevronDownOutlineRegular : null;
      return C ? h(C, null) : null;
    }
    function sideAskKindIconEl(kind) {
      if (!SPR_ICONS) return null;
      const C = kind === 'search' ? SPR_ICONS.IconSearchOutlineRegular
        : kind === 'read' || kind === 'readImage' ? SPR_ICONS.IconBrowseOutlineRegular
          : kind === 'edit' || kind === 'write' ? SPR_ICONS.IconEditOutlineRegular
            : kind === 'commands' ? SPR_ICONS.IconApiOutlineRegular
              : kind === 'code' ? SPR_ICONS.IconCodeOutlineRegular
                : kind === 'webSearch' || kind === 'webFetch' ? SPR_ICONS.IconGlobeOutlineRegular
                  : kind === 'subagents' ? SPR_ICONS.IconAgentsOutlineRegular
                    : kind === 'plan' ? SPR_ICONS.IconPlanOutlineRegular
                      : kind === 'questions' ? SPR_ICONS.IconQuestionOutlineRegular
                        : kind === 'context' ? SPR_ICONS.IconContextInjectionOutlineRegular : SPR_ICONS.IconSparkleRegular;
      return C ? h(C, null) : null;
    }
    function memberMemoInit() {
      try {
        const gs = sideAskEnv.getSession;
        if (typeof gs !== 'function') return null;
        const sid = sidFrom(gs());
        return sid && TreeClientStore.getMemberMemo(sid) ? true : null;
      } catch { return null; }
    }
export { createSideAskStore, sideAskStore, BUBBLE_MD_LABELS, memberQuery, checkTreeMember, markedTermKind, sideAskRunner, sideAskIconEl, sideAskKindIconEl, memberMemoInit };
