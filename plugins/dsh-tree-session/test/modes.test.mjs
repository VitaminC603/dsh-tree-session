// mode 人设 + （七类展开法 / 查询阶梯 / 认知水平 / 时间基准）单测
// （config 解析 + mode 段文本断言；纯函数无 DSH 依赖）
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MODES, DEFAULT_MODE, resolveMode, renderModePersona,
  renderCognitiveBlock, buildTeachingStrategy, COGNITIVE_LEVELS, renderTermsFenceDirective,
} from '../lib/modes.js';

test('resolveMode：默认 host；合法值透传；非法值收敛 host', () => {
  assert.equal(DEFAULT_MODE, 'host');
  assert.equal(resolveMode(), 'host');
  assert.equal(resolveMode({}), 'host');
  for (const m of MODES) assert.equal(resolveMode({ treeAgentMode: m }), m, `${m} 透传`);
  assert.equal(resolveMode({ treeAgentMode: 'nope' }), 'host', '非法收敛');
  assert.equal(resolveMode({ treeAgentMode: 42 }), 'host', '非字符串收敛');
  assert.equal(resolveMode(null), 'host', 'null 安全');
});

test('renderModePersona：四 mode 文本齐备且互异；核心语义', () => {
  const texts = MODES.map((m) => renderModePersona(m));
  for (let i = 0; i < texts.length; i += 1) {
    assert.ok(texts[i] && texts[i].length > 40, `${MODES[i]} 非空`);
    assert.ok(texts[i].includes(`模式人设：${MODES[i]}`), `${MODES[i]} 标题锚点`);
    for (let j = i + 1; j < texts.length; j += 1) assert.notEqual(texts[i], texts[j], `${MODES[i]}≠${MODES[j]}`);
  }
  const host = renderModePersona('host');
  assert.ok(host.includes('接待用户就像接待客人'), 'host 主持语义');
  assert.ok(host.includes('tree_consult'), 'host 挂接 tree_consult analyst 通道');
  assert.ok(host.includes('历史查询'), 'host 历史查询阶梯在位');
  assert.ok(host.includes('tree_read'), 'host 历史翻看替代路径');
  const analyst = renderModePersona('analyst');
  assert.ok(analyst.includes('tree_consult'), 'analyst 与 tree_consult 独立推演对齐');
  assert.ok(analyst.includes('点明关键假设'), 'analyst 推演语义（ANALYST prompt 同口径）');
  const concise = renderModePersona('concise');
  assert.ok(concise.includes('简洁精炼，但是又不失全面'), 'concise 答案长度语义（A 版）');
  assert.ok(concise.includes('冗余、浪费时间且丧失主动性'), 'concise 冗余约束');
  const comprehensive = renderModePersona('comprehensive');
  assert.ok(comprehensive.includes('最详细、最全面、最专业'), 'comprehensive 答案长度语义（P 版）');
  assert.ok(comprehensive.includes('层级提问'), 'comprehensive 层级提问语义');
  // 未知 mode 收敛 host（与 resolveMode 同口径）
  assert.equal(renderModePersona('nope'), renderModePersona('host'));
  // DSH 无对应结构的概念不带入 prompt。
  for (const t of texts) {
    // terms fence 指令有意提及 @@（禁止句「不要输出 @@ 或 ==」），
    // 用于拦截模型自发标记；指令对齐智能标记节。
    assert.ok(t.includes('智能标记') && t.includes('@@ 开头、@@ 结尾'), '对齐智能标记指令在位');
    assert.ok(t.includes('旁问'), '旁问指针行在位');
    assert.ok(!t.includes('terms fence'), 'patched 模式不注入 chip 条指令（chip 条仅 unpatched）');
  }
});

test('七类展开法进全部 mode + 树语境映射规则（@@删）', () => {
  for (const m of MODES) {
    const t = renderModePersona(m);
    assert.ok(t.includes('不同话题的回答策略'), `${m} 七类段`);
    for (const anchor of ['非公理化的科学话题', '公理化的学科话题', '哲学和文化理论', '社会新闻', '文化作品', '方案建议', '创意类话题', '安全边界']) {
      assert.ok(t.includes(anchor), `${m} 七类锚点：${anchor}`);
    }
    assert.ok(t.includes('哪里不会点哪里的交互形式'), `${m} 层级交互映射（P/A）`);
    assert.ok(t.includes('子卡'), `${m} 树会话语境映射`);
    assert.ok(t.includes('主动点破这个场景设定'), `${m} Important 纪律`);
    //  term 形态 guard 不注册；指令对齐 T 块智能标记节+旁问指针。
    assert.ok(t.includes('智能标记') && t.includes('@@ 开头、@@ 结尾'), `${m} 对齐智能标记指令在位`);
    assert.ok(t.includes('旁问'), `${m} 旁问指针行在位`);
    assert.ok(!t.includes('terms fence'), `${m} v5 chip 方案已移除（fence 指令移除）`);
  }
  // depth 变体：concise=A 简洁版，host/analyst/comprehensive=P 详细版
  assert.ok(renderModePersona('concise').includes('深入却切中肯綮'), 'concise 用 A 简洁版措辞');
  assert.ok(!renderModePersona('concise').includes('把来龙去脉详细展开'), 'concise 不带 P 详细展开');
  assert.ok(renderModePersona('host').includes('把来龙去脉详细展开'), 'host 用 P 详细版');
  assert.ok(renderModePersona('analyst').includes('把来龙去脉详细展开'), 'analyst 用 P 详细版');
  assert.ok(renderModePersona('comprehensive').includes('把来龙去脉详细展开'), 'comprehensive 用 P 详细版');
  // buildTeachingStrategy 直调：未知 depth 收敛 detailed
  assert.equal(buildTeachingStrategy('nope'), buildTeachingStrategy('detailed'));
});

test('host 多粒度阶梯 + 时间基准（其余 mode 不带时间基准）', () => {
  const b = renderModePersona('host');
  assert.ok(b.includes('多粒度阶梯'), '阶梯锚点');
  assert.ok(b.includes('1~3 次'), '调用纪律');
  assert.ok(b.includes('tree_lookup_history'), '工具挂接');
  assert.ok(b.includes('会话记忆/近期摘要'), '最粗粒度=tree-state 注入段');
  assert.ok(b.includes('时间基准'), '时间基准指令');
  assert.ok(b.includes('time-context'), 'time-context 插件挂接');
  // 适配说明：DSH 消息无时间戳前缀 → 以系统注入时间为准。
  assert.ok(b.includes('系统提示注入的当前时间'), '适配措辞');
});

test('认知水平块（config 显式设定=M 块语义）', () => {
  assert.equal(renderCognitiveBlock(), '');
  assert.equal(renderCognitiveBlock({}), '');
  assert.equal(renderCognitiveBlock({ cognitiveLevels: {} }), '');
  assert.equal(renderCognitiveBlock({ cognitiveLevels: { 神经科学: '专家' } }), '', '非法档位跳过');
  assert.equal(renderCognitiveBlock({ cognitiveLevels: { '': '进阶' } }), '', '空领域名跳过');
  assert.equal(COGNITIVE_LEVELS.length, 4, '四档：入门/基础/进阶/专业');
  const block = renderCognitiveBlock({ cognitiveLevels: { 神经科学: '进阶', 经济学: '基础' }, userBackground: '后端工程师' });
  assert.ok(block.includes('<cognitive_levels>'));
  assert.ok(block.includes('</cognitive_levels>'));
  assert.ok(block.includes('- 神经科学：进阶'));
  assert.ok(block.includes('- 经济学：基础'));
  assert.ok(block.includes('后端工程师'));
  assert.ok(block.includes('水平记录只是默认值，以眼前的对话为准'), 'M 块默认值语义');
  assert.ok(block.includes('最多提醒一次'), 'M 块提醒纪律');
  assert.ok(block.includes('先用直观的方式建立起基本图景'), 'M 块无记录领域语义');
  // 仅背景无档位 → 仍注入
  const bgOnly = renderCognitiveBlock({ userBackground: '后端工程师' });
  assert.ok(bgOnly.includes('<cognitive_levels>') && bgOnly.includes('后端工程师'));
  // persona 拼接：认知块附在人设之后
  const base = renderModePersona('host');
  const withCog = renderModePersona('host', { cognitiveLevels: { 神经科学: '进阶' } });
  assert.ok(withCog.includes('<cognitive_levels>'));
  assert.ok(withCog.startsWith(base), '认知块追加在人设后');
  // config 异常安全
  assert.equal(renderCognitiveBlock(null), '');
  assert.equal(renderCognitiveBlock({ cognitiveLevels: 'nope' }), '');
});

// ----  双模批：@@ 智能标记 host 补丁在位与否的提示词切换 ----
test('双模：termPatch=false → 撤智能标记指令、改教段落 chip 条指令', () => {
  for (const m of MODES) {
    const t = renderModePersona(m, {}, { termPatch: false });
    assert.ok(!t.includes('智能标记'), `${m} 无智能标记字样`);
    assert.ok(!t.includes('@@ 开头、@@ 结尾'), `${m} 无 @@ 标记指令`);
    assert.ok(t.includes('terms fence') && t.includes('段落 chip 条'), `${m} 段落 chip 条指令在位`);
    // 结构完好：人设/七类段/格式节仍在
    assert.ok(t.includes(`模式人设：${m === 'host' ? 'host（主持）' : m === 'analyst' ? 'analyst（分析师）' : m === 'concise' ? 'concise（简洁回答）' : 'comprehensive（全面回答）'}`), `${m} 人设头在位`);
    assert.ok(t.includes('不同话题的回答策略'), `${m} 七类段在位`);
    assert.ok(t.includes('回答格式：'), `${m} 格式节在位`);
    // 格式节：数学行保留 LaTeX 语义、撤智能标记从句；代码格式行（纯智能标记规则）撤除
    assert.ok(t.includes('行级与块级数学公式都用 LaTeX 语言显示'), `${m} 数学格式行保留`);
    assert.ok(!t.includes('数学公式内部不要使用智能标记'), `${m} 数学智能标记从句撤除`);
    assert.ok(!t.includes('代码格式：'), `${m} 代码格式行撤除（内容为纯智能标记规则）`);
    // 化学格式适配不受影响
    assert.ok(t.includes('化学格式（DSH 渲染端适配）'), `${m} 化学格式行在位`);
  }
});

test('双模：termPatch=true（默认）维持现形态；sideAskTerms 手动开关两模式均生效', () => {
  // 默认（不传 options）= patched 形态——上方既有用例已断言指令在位，此处补显式传参等价性。
  assert.equal(renderModePersona('host', {}, { termPatch: true }), renderModePersona('host'));
  // 手动关：patched 在场也不教
  const offPatched = renderModePersona('host', { sideAskTerms: false }, { termPatch: true });
  assert.ok(!offPatched.includes('@@ 开头、@@ 结尾'), 'sideAskTerms=false 压过 patched 指令');
  assert.ok(!offPatched.includes('chip 条'), 'sideAskTerms=false 同杀 chip 条指令');
  // unpatched + 手动关 → 两指令全撤（chip 条指令也不在）
  const offUnpatched = renderModePersona('host', { sideAskTerms: false }, { termPatch: false });
  assert.ok(!offUnpatched.includes('chip 条') && !offUnpatched.includes('@@ 开头、@@ 结尾'), 'sideAskTerms=false 在 unpatched 模式同杀 chip 条指令');
  // options 异常形态安全（null/缺字段收敛默认）
  assert.equal(renderModePersona('host', {}, {}), renderModePersona('host'));
});

// ---- unpatched 模式 chip 条指令内容 ----
test('renderTermsFenceDirective 自适应密度规则 + 示例 + @@ 禁令', () => {
  const d = renderTermsFenceDirective();
  assert.ok(d.includes('每一小节/段落之后'), 'per-section 放置指令');
  assert.ok(d.includes('只在末尾给一条围栏'), '单段短答密度规则');
  assert.ok(d.includes('每节至多一条'), '多节密度规则');
  assert.ok(d.includes('3-8 个词'), '每条词数软约束');
  assert.ok(d.includes('不超过 24 个词'), '全答防刷屏上限');
  assert.ok(d.includes('```terms'), '示例围栏在位');
  assert.ok(d.includes('不要输出 @@ 或 == 之类的标记符号'), '@@/== 禁令（防生成侧习惯泄漏）');
  assert.ok(!d.includes('@@ 开头、@@ 结尾'), 'chip 条指令不教 @@ 标记');
});
