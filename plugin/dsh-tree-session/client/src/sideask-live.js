// src/sideask-live.js — 日志视图+live 缓冲合并纯函数。
// 单测 test/sideask-process.test.mjs 直接 import 本模块。


    // [SIDEASK-LIVE-BEGIN] 合并纯函数：日志视图（完成 step）+ live 缓冲（在飞 step
    // token 流，host 中继 sideask-live 端点）。answering：think 聚合推理=日志 aggregated+live
    // reasoning（在飞段拼接）；finalText=live text 非空接管（流式预览，MarkdownText streaming）；
    // turnEnded/live 缺失：日志接管（收口只信 turnEnded，纪律不变）。
    function sideAskMergeView(logView, live, answering) {
      const log = logView || { finalText: '', row: null, aggregated: '' };
      const lv = live && typeof live === 'object' ? live : null;
      if (!answering || !lv) return { finalText: log.finalText, row: log.row, aggregated: log.aggregated, liveActive: false };
      const liveReasoning = typeof lv.reasoning === 'string' ? lv.reasoning.trim() : '';
      const liveText = typeof lv.text === 'string' ? lv.text : '';
      const liveActive = Boolean(liveReasoning || liveText.trim());
      let row = log.row;
      if (liveReasoning) {
        const base = typeof log.aggregated === 'string' ? log.aggregated : '';
        row = { kind: 'think', reasoning: base ? base + '\n\n' + lv.reasoning : lv.reasoning, streaming: true };
      } else if (row && row.kind === 'think') {
        row = { ...row, streaming: true };
      }
      const finalText = liveText.trim() ? liveText : log.finalText;
      return { finalText, row, aggregated: log.aggregated, liveActive };
    }
    // [SIDEASK-LIVE-END]
export { sideAskMergeView };
