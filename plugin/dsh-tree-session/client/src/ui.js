// src/ui.js — React/h/hooks 注入面。
// React 只能从外壳 factory(require) 取——本模块以 ESM live-binding 暴露共享面：
// `export let` 声明 + initReact(require) 赋值；各组件模块经 import 引用，live binding
// 保证拿到赋值后的值（ESM 语义：import 的是绑定，不是求值期快照）。
// 约束：组件模块不得在模块求值期触碰 React——需要 class extends React.Component 这类
// 求值期依赖的初始化（TreeErrBoundary）经 lateInits 延迟注册，initReact 完成后执行。
// 原单文件形态：factory 顶部 const React = require('react') + 解构 hooks（client.js L13-15）；
// ui-primitives require（client.js L2026-2039，失败回落纯文本/无扫光/无图标）一并移入 initReact。

export let React = null;
export let h = null;
export let useState = null;
export let useEffect = null;
export let useMemo = null;
export let useCallback = null;
export let useRef = null;
export let useLayoutEffect = null;
// 小窗正文 md/公式渲染——
// MarkdownText=ui-primitives 平台模块（包名解析，与 react 同面；含 KaTeX 公式/GFM 表格/代码块）。
// require 失败回落纯文本（旧行为）；labels=中文 chrome 文案。
// TextShimmer=主窗过程行扫光原语（DisclosureRow 同款）；不可用回落无扫光。
// ui-primitives 图标表（思考/chevron/分组类别图标，与主窗 ChatGroupSeat 同源）。
export let MD_TEXT = null;
export let SHIMMER = null;
export let SPR_ICONS = null;
// 延迟初始化注册表：模块求值期不能读 React 的初始化在此登记；initReact 完成赋值后统一执行
//（错误不吞——与原单文件形态求值期抛错语义一致）。
export const lateInits = [];

export function initReact(require) {
  React = require('react');
  h = React.createElement;
  ({ useState, useEffect, useMemo, useCallback, useRef, useLayoutEffect } = React);
  try {
    const up = require('@deepseek-ai/dsh-client-ui-primitives/client');
    MD_TEXT = (up && up.MarkdownText) || null;
    SHIMMER = (up && up.TextShimmer) || null;
    SPR_ICONS = up || null;
  } catch { MD_TEXT = null; SHIMMER = null; SPR_ICONS = null; }
  for (const fn of lateInits) fn();
}
