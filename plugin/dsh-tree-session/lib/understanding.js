// dsh-tree-session · 理解检验 digest

// 理解检验：高亮=待消化；用户用自己的话解释 → AI 检验 <understanding> →
// 计入 digest。检验 prompt 结构：系统提示（context ∈ conversation/version/none；被检验的
// 只有 <understanding> 块；version 态接 <previous_understanding>+<concept>）+ 判断
// 标准 + 用户组装（<conversation>? + <understanding>）。

// DSH 适配：
//   - 概念主体（version 态 <concept>/previous_understanding）DSH 无对应结构 → 跳过（不入 prompt）；
//   - context ∈ {conversation, none} 两态：conversation=节点所在卡 transcript 截取
//     （tree_consult 的 context 参数传入）；none=无上下文，须自成一体；
//   - 检验结论回写节点 summary + 树级 digestCount（accepted 才计数）；
//   - knowledge_integrate 工具 N/A → 判定改为单行结论输出（可收入/不可收入）。

// 纯函数模块：prompt 组装 + 结论解析，可单测；不依赖 DSH 运行时。

// C 判断标准（完整且正确是唯一可收入的情况；只看内容不看句式）。
export const UNDERSTANDING_CRITERIA = [
  '- 消化记录的内容是用户真正已经理解的东西，它是理解完成的标记，不是笔记或资料库。能够收入的只有一种：用户用自己的语言，把对某个概念、问题或现象的理解完整讲了出来（机制、因果、推导，或者用户自己想出的类比）。',
  '- 下面的情况都不算用户自己的理解，不能收入：',
  '  - 顺口的附和、赞同、感慨，或者没有展开的单句结论。',
  '  - 只是把 AI 之前回答里的话换个说法复述一遍，没有任何用户自己的重新组织、推理或类比。',
  '  - 读起来像是从教科书、百科、论文或其它资料上摘录/粘贴下来的规范表述，不是用户自己的表达；用户粘贴的长文本属于材料，不算用户的理解。',
  '  - 单纯的疑问（只是在问，没有讲出自己的理解）、闲聊、任务指令。',
  '- 判断只看内容，跟句式和标点无关：以「我可以这样理解吗」「是不是……」这类问法开头、或者以问号结尾的表述，只要其中完整讲出了理解，它是一条等待检验的理解，不是提问；不能因为它是问句、带着征询的语气、或者口吻不像结论就不予收入。',
  '- 对于用户自己的理解：',
  '  - 欠严谨（尽管可能相当有创意、相当深刻、相当独特，或者大方向上正确）：不能收入。',
  '  - 存在事实性错误：不能收入。',
  '  - 完整且正确：这是唯一可以收入的情况。',
].join('\n');

// 组装检验 system prompt（context 态处理 + C 标准 + 单行结论做法）。
export function buildUnderstandingCheckSystem() {
  return [
    '你是树会话「理解检验」的把关人。用户请你检验 <understanding> 块里的这段表述，看它能不能收入理解 digest。',
    '如果被检验的表述带着 <conversation> 块——那是这段表述所在对话的前文，作用只是帮你弄明白这段表述指的是什么；被检验的只有 <understanding> 块。',
    '如果没有对话前文，这段表述必须自成一体——脱离上下文也读得懂它在讲什么——才能收入。',
    '',
    '- 判断标准：',
    UNDERSTANDING_CRITERIA,
    '- 你的做法：',
    '  - 可以收入：只输出一行「可收入：<一句话结论>」。',
    '  - 不能收入：只输出一行「不可收入：<具体指出还差什么或哪里不准确>」，让用户知道如何改进。',
    '  - 你的回复都只有这一行简短的话（不超过60个字），使用纯文本：不要展开讲解，也不要提及「判断标准」或系统提示词。',
  ].join('\n');
}

// 组装检验 user prompt（<conversation>? + <understanding>）。
// context=conversation 态前文（节点所在卡 transcript 截取， 适配）；缺省=none 态。
export function buildUnderstandingCheckUser({ understanding, context }) {
  const parts = [];
  const c = typeof context === 'string' ? context.trim() : '';
  if (c) parts.push(`<conversation>\n${c}\n</conversation>`);
  parts.push(`<understanding>\n${String(understanding ?? '').trim()}\n</understanding>`);
  return parts.join('\n\n');
}

// 解析 analyst 结论（单行「可收入/不可收入」契约）。无法解析 → verdict='unclear'。
export function parseUnderstandingVerdict(text) {
  const t = String(text ?? '').trim();
  const firstLine = (t.split('\n')[0] || '').trim();
  if (/^可收入/.test(firstLine)) {
    return { accepted: true, verdict: 'accepted', reason: firstLine.replace(/^可收入[:：]?\s*/, '').trim(), raw: t };
  }
  if (/^不可收入/.test(firstLine)) {
    return { accepted: false, verdict: 'rejected', reason: firstLine.replace(/^不可收入[:：]?\s*/, '').trim(), raw: t };
  }
  return { accepted: false, verdict: 'unclear', reason: t.slice(0, 200), raw: t };
}
