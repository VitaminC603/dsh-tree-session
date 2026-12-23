// src/sideask-process.js —  旁问过程行纯函数组。
// 单测 test/sideask-process.test.mjs 直接 import 本模块。


    // [SIDEASK-PROCESS-BEGIN] 旁问过程行纯函数组。规格：单行轮换
    // （思考聚合行/工具组行一次只显示一行）+ 自言自语不渲染 + 只渲染最终回复。
    // 单测直接 import 本模块（test/sideask-process.test.mjs）。
    const SIDEASK_PROCESS_LABELS = {
      read: '已读取文件', readImage: '已读取图片', write: '已写入文件', search: '已搜索代码',
      edit: '修改了文件', commands: '执行了命令', code: '运行了代码', webSearch: '已搜索网页',
      webFetch: '已访问网页', subagents: '已协调子智能体', plan: '更新了计划',
      questions: '向用户提出了问题', tools: '已调用工具', thinking: '已完成分析',
    };
    // 活动名→类别映射（与 SIDEASK_PROCESS_LABELS 键对应）。
    function sideAskActivityKind(name) {
      const n = String(name || '');
      if (n === 'read') return 'read';
      if (n === 'read_image') return 'readImage';
      if (n === 'grep' || n === 'glob' || n.endsWith('_inspect')) return 'search';
      if (n === 'write') return 'write';
      if (n === 'edit' || n === 'apply_patch') return 'edit';
      if (['bash', 'pwsh', 'exec_command', 'write_stdin'].includes(n) || n.startsWith('terminal_')) return 'commands';
      if (n === 'run_code' || n === 'cua_run_code') return 'code';
      if (n === 'web_search') return 'webSearch';
      if (n === 'web_fetch') return 'webFetch';
      if (n === 'subagent' || n.startsWith('subagent_')) return 'subagents';
      if (['todo_write', 'create_goal', 'update_goal', 'get_goal'].includes(n)) return 'plan';
      if (n === 'ask_user_question' || n === 'request_user_input') return 'questions';
      return 'tools';
    }
    // 组标题组合规则：top-3 类别标签；两路「并」连接（共享「已」前缀时第二路剥前缀）；三路逗号连接；类别 >3 加「等」。
    function sideAskGroupTitle(names) {
      const counts = new Map();
      for (const n of names || []) { const k = sideAskActivityKind(n); counts.set(k, (counts.get(k) || 0) + 1); }
      const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      const labels = ranked.slice(0, 3).map(([k]) => SIDEASK_PROCESS_LABELS[k] || SIDEASK_PROCESS_LABELS.tools);
      const first = labels[0];
      if (first === undefined) return SIDEASK_PROCESS_LABELS.thinking;
      if (labels.length === 1) return first;
      const cont = (s) => s.charAt(0).toLowerCase() + s.slice(1);
      if (labels.length === 2) {
        const shared = first.startsWith('已') && labels[1].startsWith('已');
        return first + '并' + cont(shared ? labels[1].slice(1) : labels[1]);
      }
      const title = [first, ...labels.slice(1).map(cont)].join('，');
      return ranked.length > 3 ? title + '等' : title;
    }
    // 推理文本剥离（signature 块剥离 / 首行 / 最近完成段落首行）。
    function sideAskStripSignature(text) {
      const t = String(text ?? '');
      if (t[0] !== '<') return t;
      const opening = '<signature>';
      if (opening.startsWith(t)) return '';
      if (!t.startsWith(opening)) return t;
      const closing = '</signature>';
      const end = t.indexOf(closing, opening.length);
      if (end === -1) return '';
      let start = end + closing.length;
      while (start < t.length) {
        if (t[start] === '\n') start++;
        else if (t[start] === '\r' && t[start + 1] === '\n') start += 2;
        else break;
      }
      return t.slice(start);
    }
    function sideAskFirstLine(text) {
      const i = text.indexOf('\n');
      return i === -1 ? text : text.slice(0, i);
    }
    function sideAskLatestParagraphFirstLine(text) {
      let summary = '';
      let paragraphStart = 0;
      const separator = /\r?\n(?:[\t ]*\r?\n)+/g;
      while (true) {
        const next = separator.exec(text);
        const paragraphEnd = next === null ? text.length : next.index + next[0].indexOf('\n');
        const newline = text.indexOf('\n', paragraphStart);
        if (newline !== -1 && newline <= paragraphEnd) {
          const candidate = text.slice(paragraphStart, newline).trim();
          if (candidate !== '') summary = candidate;
        }
        if (next === null) return summary;
        paragraphStart = next.index + next[0].length;
      }
    }
    function sideAskReasoningSummary(reasoning, running) {
      const t = sideAskStripSignature(reasoning).replaceAll('**', '');
      return running ? sideAskLatestParagraphFirstLine(t) : sideAskFirstLine(t);
    }
    // 工具名提取：get-session-messages 的 tool 行 text='🔧 <name>'（message-io.js:86）。
    function sideAskToolName(m) {
      const t = String((m && m.text) || '');
      return t.startsWith('🔧 ') ? t.slice(2).trim() : t.trim();
    }
    // 过程视图：msgs → {finalText, row}。
    // finalText=主窗语义（ 既有）：最后 tool 调用之后的末段文本；无 tool 取最后非空 assistant
    // 文本；自言自语（最后 tool 前的文本段）不渲染。
    // row=单行轮换：answering 取事件流尾（think 聚合行 streaming / 工具组行 streaming）；完成后取
    // think 聚合行（全 step reasoning 拼接，A 版聚合语义），无 reasoning 回落末工具组行，皆无 null。
    function sideAskProcessView(msgs, answering) {
      const list = Array.isArray(msgs) ? msgs : [];
      const textOf = (m) => (typeof m.text === 'string' && m.text)
        ? m.text
        : (Array.isArray(m.content) ? m.content : [])
            .filter((p) => p && p.type === 'text' && typeof p.text === 'string')
            .map((p) => p.text).join('\n');
      let lastToolIdx = -1;
      for (let i = 0; i < list.length; i++) { if (list[i] && list[i].role === 'tool') lastToolIdx = i; }
      let finalText = '';
      for (let i = 0; i < list.length; i++) {
        const m = list[i];
        if (!m || m.role !== 'assistant') continue;
        if (lastToolIdx !== -1 && i < lastToolIdx) continue;
        const t = textOf(m);
        if (t.trim()) finalText = t;
      }
      // 过程事件流：连续 tool/call 归一组；assistant reasoning 成 think 事件；自言自语文本不入流。
      const stream = [];
      let group = null;
      const thinks = [];
      for (const m of list) {
        if (!m) continue;
        if (m.role === 'tool') {
          if (!group) { group = { kind: 'tools', names: [] }; stream.push(group); }
          group.names.push(sideAskToolName(m));
        } else {
          group = null;
          if (m.role === 'assistant') {
            const r = typeof m.reasoning === 'string' ? m.reasoning : '';
            if (r.trim()) { stream.push({ kind: 'think' }); thinks.push(r); }
          }
        }
      }
      const aggregated = thinks.join('\n\n');
      let row = null;
      if (answering) {
        const last = stream[stream.length - 1];
        if (last && last.kind === 'think') row = { kind: 'think', reasoning: aggregated, streaming: true };
        else if (last) row = { kind: 'tools', names: last.names.slice(), title: sideAskGroupTitle(last.names), streaming: true };
      } else {
        if (aggregated.trim()) row = { kind: 'think', reasoning: aggregated, streaming: false };
        else {
          const groups = stream.filter((e) => e.kind === 'tools');
          const g = groups[groups.length - 1];
          if (g) row = { kind: 'tools', names: g.names.slice(), title: sideAskGroupTitle(g.names), streaming: false };
        }
      }
      return { finalText, row, aggregated };
    }
    function sideAskTopKind(names) {
      const counts = new Map();
      for (const n of names || []) { const k = sideAskActivityKind(n); counts.set(k, (counts.get(k) || 0) + 1); }
      let best = 'tools';
      let bc = -1;
      for (const [k, c] of counts) if (c > bc) { bc = c; best = k; }
      return best;
    }
    // [SIDEASK-PROCESS-END]
export { SIDEASK_PROCESS_LABELS, sideAskActivityKind, sideAskGroupTitle, sideAskStripSignature, sideAskFirstLine, sideAskLatestParagraphFirstLine, sideAskReasoningSummary, sideAskToolName, sideAskProcessView, sideAskTopKind };
