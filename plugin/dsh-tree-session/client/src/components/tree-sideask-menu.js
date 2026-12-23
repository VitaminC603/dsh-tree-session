// src/components/tree-sideask-menu.js — 右键旁问菜单归 sideask-runtime.js 与胶囊共用）。

import { h, useState, useEffect } from '../ui.js';
import { memberMemoInit, checkTreeMember, markedTermKind, sideAskRunner } from '../sideask-runtime.js';
import { sideAskToast } from '../env.js';

    // 右键菜单（text-interaction contextmenu keyed 表面；定位/可见性清理由宿主 surface 管理）。
    // 准入在 onInteraction（选区非空+树成员+preventDefault）；此处只渲染行。
    // lazy 初值直读 memo——命中则菜单首帧即可用态（旁问按钮不 disabled）；
    // miss 则 null → 挂载 effect 异步查（合并 rpc）后落定。胶囊（TreeSideAskPillAction）同。
    function TreeSideAskMenu({ readText, dismiss, clearSelection }) {
      const [member, setMember] = useState(memberMemoInit);
      useEffect(() => {
        let off = false;
        void checkTreeMember().then((m) => { if (!off) setMember(m); });
        return () => { off = true; };
      }, []);
      const ask = () => {
        const text = typeof readText === 'function' ? readText() : null;
        if (text === null || !String(text).trim()) { if (typeof dismiss === 'function') dismiss(); return; }
        const kind = markedTermKind();
        if (typeof clearSelection === 'function') clearSelection();
        if (typeof dismiss === 'function') dismiss();
        void sideAskRunner(text, kind);
      };
      const copy = async () => {
        try { await navigator.clipboard.writeText(String((typeof readText === 'function' ? readText() : '') || '')); sideAskToast('已复制'); } catch { /* ignore */ }
        if (typeof dismiss === 'function') dismiss();
      };
      return h('div', { className: 'dsh-tree-sam' },
        h('button', {
          type: 'button', className: 'dsh-tree-sam-item dsh-tree-sam-main', disabled: member === false,
          onPointerDown: (e) => e.preventDefault(), onClick: ask,
          title: member === false ? '旁问仅树状思考模式可用' : '建临时卡并自动旁问（选区落在行内代码内按词处理）',
        }, '旁问 · 临时卡'),
        h('button', { type: 'button', className: 'dsh-tree-sam-item', onPointerDown: (e) => e.preventDefault(), onClick: copy, title: '复制选区' }, '复制'));
    }
export { TreeSideAskMenu };
