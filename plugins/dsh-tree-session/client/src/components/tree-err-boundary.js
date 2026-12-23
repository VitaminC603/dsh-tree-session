// src/components/tree-err-boundary.js — 渲染错误边界。
// ===== 主面板（main slot keyed）=====
// 渲染错误边界：TreePanel 首渲抛错时显式渲染错误文本而非静默空 body——
//  实证：slotProps 越界 ReferenceError 曾让右栏静默空 body 数轮无头绪（aabf4b3 回归）。

// 注入适配：React 由 initReact 注入（live binding），模块求值期尚为 null——
// class extends React.Component 属求值期依赖，经 ui.js lateInits 延迟到 initReact 完成后
// 创建（原单文件形态 factory 顶部即有 React、class 声明随即执行；语义等价：class 创建
// 仍早于一切渲染与 apply 调用）。消费方引用的 TreeErrBoundary 为 live binding，
// 渲染期读到的已是赋值后的 class。
import { React, h, lateInits } from '../ui.js';

export let TreeErrBoundary = null;
lateInits.push(() => {
  TreeErrBoundary = class TreeErrBoundary extends React.Component {
    constructor(props) { super(props); this.state = { err: null }; }
    componentDidCatch(err) { try { this.setState({ err }); } catch { /* ignore */ } }
    render() {
      if (this.state.err) {
        return h('div', { style: { color: 'var(--dsw-alias-state-error-primary, #e5534b)', fontSize: 11, padding: 6, whiteSpace: 'pre-wrap' } },
          'TreePanel render err: ' + String((this.state.err && this.state.err.message) || this.state.err));
      }
      return this.props.children;
    }
  };
});
