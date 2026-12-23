// src/components/tree-sideask-pill.js — 官方选区胶囊次级动作。

import { h, useState, useEffect } from '../ui.js';
import { memberMemoInit, checkTreeMember, markedTermKind, sideAskRunner } from '../sideask-runtime.js';

    // 官方选区胶囊次级动作（selection-actions slot，sidechat 官方路）：仿 btw 胶囊入口但不做 DOM 注入。
    // 非树成员不渲染（ref 非响应式，但胶囊每次划选手势新挂载，挂载时读值≈当前态）。
    function TreeSideAskPillAction({ readText, clearSelection, dismiss }) {
      // lazy 初值直读 memo——命中则胶囊首帧即画出（真零延迟）；
      // miss 则 null → 挂载 effect 异步查（合并 rpc）后落定。
      const [member, setMember] = useState(memberMemoInit);
      useEffect(() => {
        let off = false;
        void checkTreeMember().then((m) => { if (!off) setMember(m); });
        return () => { off = true; };
      }, []);
      // 非树成员不渲染（异步判定，挂载后毫秒级落定；判定前不渲染避免闪按钮）。
      // 成员 memo 命中时判定同步返回——胶囊选中即出，不再等 rpc。
      if (member !== true) return null;
      const ask = () => {
        const text = typeof readText === 'function' ? readText() : null;
        if (text === null || !String(text).trim()) { if (typeof dismiss === 'function') dismiss(); return; }
        const kind = markedTermKind();
        if (typeof clearSelection === 'function') clearSelection();
        if (typeof dismiss === 'function') dismiss();
        void sideAskRunner(text, kind);
      };
      return h('button', { type: 'button', className: 'dsh-tree-sam-pill', onPointerDown: (e) => e.preventDefault(), onClick: ask, title: '旁问：对选区建临时卡并自动提问' }, '旁问');
    }
export { TreeSideAskPillAction };
