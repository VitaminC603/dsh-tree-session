// src/components/sideask-bubble.js — btw 式旁问气泡。

import { h, useState, useEffect, MD_TEXT } from '../ui.js';
import { sideAskProcessView } from '../sideask-process.js';
import { sideAskMergeView } from '../sideask-live.js';
import { requestTreeRefresh, setDiag } from '../env.js';
import { BUBBLE_MD_LABELS } from '../sideask-runtime.js';
import { SideAskProcessRow } from './sideask-process-row.js';

    function SideAskBubble({ bubble, store, rpc, onToast, navigate, onPromote, onOpenPromoteMenu }) {
      const [snap, setSnap] = useState({ msgs: [], turnEnded: false });
      const [state, setState] = useState(bubble.state || 'answering');
      //  折叠态入 store。
      const collapsed = bubble.collapsed === true;
      const toggleCollapsed = () => store.update(bubble.id, { collapsed: !collapsed });
      //  思考展开态入组件。
      const [thinkOpen, setThinkOpen] = useState(false);

      // 轮询答案（btw 轮询通道简化版：树面板同源 rpc）。 起存 msgs 快照，
      // 渲染经 sideAskProcessView 派生 finalText+过程行（单行轮换/自言自语不渲染）。
      useEffect(() => {
        let stop = false;
        let emptyPolls = 0; // 思考期空轮计数（卡死上限用）
        const iv = setInterval(async () => {
          if (stop) return;
          try {
            const v = await rpc('get-session-messages', { sessionId: bubble.sessionId });
            // live 缓冲同通道轮询（token 级流式；失败静默回落日志轮询）。
            let live = null;
            try { live = await rpc('sideask-live', { sessionId: bubble.sessionId }); } catch { live = null; }
            if (stop) return;
            const msgs = Array.isArray(v && v.messages) ? v.messages : [];
            setSnap({ msgs, turnEnded: !!(v && v.turnEnded), live });
            const view = sideAskMergeView(sideAskProcessView(msgs, true), live, true);
            // 确定性收口：日志有 turn/end=子会话结束→末取收口（done/error），
            // 不赌稳定计数/空文本 grace（答案在日志里而小窗没接到）。
            if (v && v.turnEnded) {
              setState(view.finalText ? 'done' : 'error');
              clearInterval(iv);
              return;
            }
            // 停轮不赌稳定计数：350ms 轮询下「2 轮不变」=0.7s 无新文本，思考/工具暂停必误判终点
            // → 停轮冻在自言自语/首行。
            // 停轮只信 turnEnded；空轮 grace 300 轮≈105s 卡死上限（有过程行/live 活动=存活，不计空轮）。
            if (view.finalText || view.row || view.liveActive) emptyPolls = 0;
            else {
              emptyPolls += 1;
              if (emptyPolls >= 300) { setState('error'); clearInterval(iv); }
            }
          } catch { /* 轮询失败下轮重试 */ }
        }, 350); // 高速轮询（host 侧 mtime 缓存防重解压，CPU 可控）
        return () => { stop = true; clearInterval(iv); };
      }, [bubble.sessionId]);
      const promote = async (kind = 'child') => {
        if (typeof onPromote === 'function') { await onPromote(kind); return; }
        try {
          await rpc('side-ask/promote', { workspace: bubble.workspace, treeId: bubble.treeId, nodeId: bubble.nodeId, kind });
          // branch 升格披露——仅拓扑变更；已物化卡不注入来源历史
          //（seed/继承只发生在物化时，sessions.js；旧承诺「继承来源历史」对已物化卡落空）。
          if (kind === 'branch' && onToast) onToast('已升格为分支卡（仅拓扑变更；已物化卡不注入来源历史）');
          //  升格=只隐藏该卡+树原地流畅更新（不跳转不重载 tab； 跳转方案被否
          // 「关闭所有主窗卡片+重新加载开关tab的过程。这不好」）。树刷新走广播（TreePanel 订阅重载）。
          store.remove(bubble.id);
          requestTreeRefresh();
        } catch (e) { if (onToast) onToast(String((e && e.message) || e)); }
      };
      const close = async () => {
        // 关窗即删：临时卡走 dispose；升格后的卡/错误窗（无 nodeId）只隐藏。
        // 失败可见化：dispose 报错不再静默吞——窗留错误态可重试，setDiag 落盘排障。
        if (bubble.ephemeral !== false && bubble.nodeId) {
          try {
            await rpc('side-ask/dispose', { workspace: bubble.workspace, treeId: bubble.treeId, nodeId: bubble.nodeId });
          } catch (e) {
            setDiag('sideask dispose err: ' + String((e && e.message) || e));
            store.update(bubble.id, { state: 'error', text: '临时卡删除失败（可重试关闭）：' + String((e && e.message) || e) });
            return;
          }
        }
        store.remove(bubble.id);
        requestTreeRefresh(); // 关窗删临时卡后树同步（节点消失原地刷新）
      };
      //  派生视图：finalText（只渲染最终回复，自言自语不渲染）+ 单行过程行。
      // live 缓冲合并（answering 期 token 级流式预览；turnEnded 日志接管）。
      const view = sideAskMergeView(sideAskProcessView(snap.msgs, state === 'answering'), snap.live, state === 'answering');
      const finalText = view.finalText;
      const row = view.row;
      // 剥 @@term@@ 标记；MarkdownText 不可用回落纯文本。
      // 复制同口径：@@ 是我们独有转义格式，剪贴板不得泄漏。
      // terms fence 整块也剥——小窗无 fence hoc chip 点击面，
      // 临时卡答案（tree-mode 指令同注入）命中 ```terms 会渲染成裸代码块；剥整块保干净
      // （升格后主窗会话经 conversation fence 层正常渲染 chip 条，不受本剥除影响）。
      const stripped = (finalText || '')
        .replace(/```terms\s*\n[\s\S]*?```/g, '')
        .replace(/@@([^@\n]+)@@/gu, '$1');
      const copy = async () => {
        try { await navigator.clipboard.writeText(stripped); if (onToast) onToast('答案已复制'); } catch { /* ignore */ }
      };

      return h('div', { className: 'dsh-tree-btw' },
        h('div', { className: 'dsh-tree-btw-head' },
          h('span', { className: 'dsh-tree-btw-title', title: bubble.title }, bubble.title || '旁问'),
          // 状态文字让位过程行：有过程行时行本身传达活动（扫光），head 只在
          // 空窗（无任何过程事件）或错误态显示（行内对齐基线不变）。
          (state === 'error' || (state === 'answering' && !row))
            ? h('span', { className: 'dsh-tree-btw-state' }, state === 'answering' ? '回答中…' : '删除失败（可重试关闭）')
            : null,
          h('div', { className: 'dsh-tree-btw-actions' },
            bubble.ephemeral !== false
              ? h('span', { className: 'dsh-tree-promote-group' },
                h('button', { className: 'dsh-tree-act', type: 'button', onClick: () => promote('child'), title: '升格为当前节点的子卡' }, '升格为子卡'),
                h('button', {
                  className: 'dsh-tree-act dsh-tree-promote-more',
                  type: 'button',
                  title: '更多升格方式',
                  'aria-label': '更多升格方式',
                  'aria-haspopup': 'menu',
                  onClick: (e) => { if (typeof onOpenPromoteMenu === 'function') onOpenPromoteMenu(e.currentTarget, bubble); },
                }, '⋯'))
              : null,
            h('button', { className: 'dsh-tree-act', type: 'button', onClick: copy, title: '复制答案' }, '复制'),
            h('button', { className: 'dsh-tree-act', type: 'button', onClick: toggleCollapsed, title: collapsed ? '展开' : '折叠' }, collapsed ? '展开' : '折叠'),
            //  关闭语义只给临时卡（=删临时 session+节点）与错误窗（无节点，只隐藏）；
            // 升格后卡小窗无关闭/删除（升格即窗隐去+树面板访问节点继续对话，删除走树面板）。
            //  手误丢 '关闭' child 致空胶囊已补（教训：括号修复类编辑 children 完整保留）。
            (bubble.ephemeral !== false || !bubble.nodeId)
              ? h('button', { className: 'dsh-tree-act dsh-tree-danger', type: 'button', onClick: close, title: bubble.ephemeral !== false ? '关闭并删除临时卡' : '关闭窗口' }, '关闭')
              : null)),

        //  过程行（单行轮换：思考聚合行/工具组行）+ 正文=最终回复；不可用回落纯文本 pre-wrap。
        collapsed ? null : h('div', null,
          row ? h(SideAskProcessRow, { row, thinkOpen, onToggleThink: () => setThinkOpen((v) => !v) }) : null,
          h('div', { className: 'dsh-tree-btw-body' + (MD_TEXT ? '' : ' dsh-tree-btw-body--plain') },
            MD_TEXT && stripped
              //  与主窗统一：variant 默认 body（主窗 text 块同款排版）+ textInteractionSource 开
              // （选区菜单 affordance 与主窗一致）；fileMentions/pathImages 是 chat 上下文 delegate，dock 外拿不到，缺省降级。
              ? h(MD_TEXT, { text: stripped, streaming: state === 'answering' && view.liveActive === true, labels: BUBBLE_MD_LABELS, textInteractionSource: true })
              : (stripped || (state === 'answering' && !row ? '等待回答…' : '')))));
    }
export { SideAskBubble };
