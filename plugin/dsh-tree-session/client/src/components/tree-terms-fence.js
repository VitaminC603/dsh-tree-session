// src/components/tree-terms-fence.js — ```terms fence → 「重点词」chip 条

// streaming 回退源码块，
// settled 渲染可点击 chip 条；chip 点击 → sideAskRunner(词, 'term') = 与右键/
// 胶囊同一条临时发散卡管线（建卡/自动提问/气泡栈 host 端全复用）。
// 非树会话点击的优雅拒绝在 host side-ask/start 管线（runner 错误态小窗+toast）。
// 注册面=conversation.chat.markdown.fence hoc key='terms'（apply.js，无条件注册：
// patched 模式生成侧无指令层自然闲置，即使模型偶然产出 fence 也正常渲染，无害）。
import { h } from '../ui.js';
import { sideAskRunner } from '../sideask-runtime.js';
import { parseTerms } from '../terms.js';

export function TreeTermsFence({ code, streaming, children }) {
  if (streaming) return children; // streaming 回退源码块（settled 后变 chip 条）
  const terms = parseTerms(code);
  if (!terms.length) return children; // 空/全过滤 → 保留源码块（不吞模型产出）
  return h('div', { className: 'dsh-tree-terms' },
    h('span', { className: 'dsh-tree-terms-label' }, '重点词'),
    terms.map((t) => h('button', {
      key: t, type: 'button', className: 'dsh-tree-term-chip',
      onPointerDown: (e) => e.preventDefault(),
      onClick: () => void sideAskRunner(t, 'term'),
      title: `旁问：为「${t}」建临时卡并自动提问`,
    }, t)));
}
