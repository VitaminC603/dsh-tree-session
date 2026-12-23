// src/components/sideask-process-row.js —  单行过程行。

import { h, SHIMMER, MD_TEXT } from '../ui.js';
import { sideAskIconEl, sideAskKindIconEl, BUBBLE_MD_LABELS } from '../sideask-runtime.js';
import { sideAskStripSignature, sideAskReasoningSummary, sideAskTopKind } from '../sideask-process.js';

    //  单行过程行：think=聚合思考行（可展开完整推理，主窗 ReasoningRow 折叠形）；
    // tools=工具组灰行（主窗 step-process 标题语义，不可展开）。running=扫光+流式摘要遮罩。
    function SideAskProcessRow({ row, thinkOpen, onToggleThink }) {
      const running = row.streaming === true;
      if (row.kind === 'think') {
        const clean = sideAskStripSignature(row.reasoning);
        if (!clean.trim()) return null;
        const summary = sideAskReasoningSummary(row.reasoning, running);
        const titleEl = h('span', { className: 'dsh-tree-spr-title' }, '思考');
        // 主窗 DisclosureRow 语义：展开时摘要隐藏（keepContentWhenOpen=false）——head 只留标题。
        const summaryEl = (!thinkOpen && summary)
          ? [h('span', { className: 'dsh-tree-spr-sep', 'data-shimmer-decoration': '', 'aria-hidden': true }),
            h('span', { className: 'dsh-tree-spr-summary' + (running ? ' streaming' : '') }, summary)]
          : null;
        const textEl = SHIMMER
          ? h(SHIMMER, { active: running }, [titleEl, summaryEl])
          : h('span', { className: 'dsh-tree-spr-text' }, [titleEl, summaryEl]);
        return h('div', { className: 'dsh-tree-spr' },
          h('div', {
            className: 'dsh-tree-spr-row expandable', role: 'button', 'aria-expanded': thinkOpen,
            onClick: onToggleThink,
          },
            h('span', { className: 'dsh-tree-spr-lead' },
              thinkOpen
                ? sideAskIconEl('chevronUp')
                : [h('span', { className: 'dsh-tree-spr-idle' }, sideAskIconEl('think')),
                  h('span', { className: 'dsh-tree-spr-chev' }, sideAskIconEl('chevronDown'))]),
            textEl),
          thinkOpen ? h('div', { className: 'dsh-tree-spr-body' },
            MD_TEXT
              // 主窗 ReasoningContent 同款：variant=compact（13px/20px、标题同字号 600、紧凑间距、
              // 正文/链接/代码 tertiary 色）+ streaming 透传。
              ? h(MD_TEXT, { text: clean, streaming: running, labels: BUBBLE_MD_LABELS, variant: 'compact' })
              : h('span', { style: { whiteSpace: 'pre-wrap' } }, clean)) : null);
      }
      // SHIMMER 套 SHIMMER 会令内层 className
      // （dsh-tree-spr-title）被 TextShimmer 忽略（工具组行标题丢样式），且 titleEl 在
      // SHIMMER 分支成死变量。内层用普通 span；扫光语义由外层 SHIMMER 承担；titleEl 两路共用。
      const titleEl = h('span', { className: 'dsh-tree-spr-title' }, row.title);
      return h('div', { className: 'dsh-tree-spr' },
        h('div', { className: 'dsh-tree-spr-row' },
          h('span', { className: 'dsh-tree-spr-lead' }, sideAskKindIconEl(sideAskTopKind(row.names))),
          SHIMMER ? h(SHIMMER, { active: running }, titleEl) : titleEl));
    }
export { SideAskProcessRow };
