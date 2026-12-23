// dsh-tree-session · tree_consult 的 analyst

// 真 analyst = 工具经 ctx.llm.stream() 发起一次独立 LLM 推演（one-shot，不共享会话上下文）。
// 契约来源（@deepseek-ai/dsh-llm 包 src/types.ts + README）：
//   GenerateOptions = { provider, model, system?, messages, reasoningEffort?, maxTokens?,
//                       temperature?, signal?, stop?, sessionId?, purpose?, ... }
//   StreamChunk 按 type 判别：block-start / text-delta{text} / reasoning-delta{text} /
//     tool-call-delta / block-end / usage / finish{reason}
//   finish.reason = { kind: 'stop'|'tool-calls'|'max-tokens'|'aborted'|'error', failure? }
//   每个流恰以一个 finish 收尾；失败按 kind/failure.code 路由（NO_ADAPTER 等），勿按消息文本。
//   注入范式参照 dsh-compaction-basic：static inject = ['llm', ...] → ctx.llm。

export const ANALYST_SYSTEM_PROMPT = [
  '你是树状思考中的「analyst」——一个独立的推理者。你不与调用方共享任何上下文；',
  '下面的问题与补充材料就是你所知的一切。',
  '',
  '推演要求：',
  '1. 独立推演：拆解问题、点明关键假设、逐步推导，指出陷阱与反例。',
  '2. 诚实于不确定性：信息不足时明说缺什么、如何影响结论；不编造事实。',
  '3. 输出格式（markdown）：先「## 结论」（不超过3句），再「## 推演」（分条），',
  '   最后「## 遗留问题与假设」。',
  '4. 精炼：全文不超过800字，除非问题明确要求更多细节。',
].join('\n');

// 组装 analyst 的用户消息文本（问题 + 可选补充材料）。
export function buildAnalystUserText({ question, context }) {
  const q = `## 问题\n${question}`;
  const c = typeof context === 'string' && context.trim().length > 0
    ? `\n\n## 补充材料\n${context.trim()}`
    : '';
  return q + c;
}

// 解析 analyst 模型路由。
// 系统级优先级（「模型应该路由到当前会话的模型」；对齐
// cordis.patch.yml tree-session 行注释——那是真实口径）：
//   ① 当前模型选择（agentDefaultModel.currentSelection()）——调用方（tools.js consultConfig
//      等四路）把它注入 config.consultProvider/consultModel 先行；
//   ② 显式 config（consultProvider/consultModel）——① 不可用时兜底；
//   ③ 自动发现——末路。
// 本函数（resolveAnalystRoute）对收到的 config 做解析，步骤：
//   1) config.consultProvider + config.consultModel 全显式（①② 注入后的常见形态）；
//   2) 部分显式（只给 provider 或只给 model）+ listProviders/listModels 自动发现；
//   3) 全发现：优先 deepseek-official 路由，否则第一个已注册路由 + 其首个模型。
// 任何一步失败都收敛为 null（调用方降级），不抛出。
export async function resolveAnalystRoute(llm, config = {}) {
  const cfgProvider = typeof config.consultProvider === 'string' && config.consultProvider ? config.consultProvider : null;
  const cfgModel = typeof config.consultModel === 'string' && config.consultModel ? config.consultModel : null;
  if (cfgProvider && cfgModel) return { provider: cfgProvider, model: cfgModel };
  let provider = cfgProvider;
  let model = cfgModel;
  try {
    if (!provider) {
      const providers = (await llm?.listProviders?.()) ?? [];
      provider = (providers.find((p) => p?.id === 'deepseek-official') ?? providers[0])?.id ?? null;
    }
    if (provider && !model) {
      const models = (await llm?.listModels?.(provider)) ?? [];
      model = models[0]?.id ?? null;
    }
  } catch { /* 发现失败 → 保持 null */ }
  return provider && model ? { provider, model } : null;
}

// 消费 llm.stream() 的异步迭代器：拼接 text-delta，忽略 reasoning-delta 等其它块，
// 记录 finish reason。返回 { text, finish }。
export async function collectStreamText(stream) {
  const parts = [];
  let finish = null;
  for await (const chunk of stream) {
    if (!chunk || typeof chunk !== 'object') continue;
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') parts.push(chunk.text);
    else if (chunk.type === 'finish') finish = chunk.reason ?? null;
  }
  return { text: parts.join(''), finish };
}

// 发起一次 analyst 推演。成功返回 { text, route }；不可用/失败抛出（带可读原因），
// 由调用方（tree_consult）决定降级路径。
// 扩展：system/userText 可选覆盖——理解检验等专用通道用各自的 prompt 组装
// （buildUnderstandingCheck），缺省仍走 ANALYST_SYSTEM_PROMPT + buildAnalystUserText。
export async function runAnalyst({ llm, config = {}, question, context, signal, system, userText }) {
  if (!llm || typeof llm.stream !== 'function') throw new Error('llm 服务不可用');
  const route = await resolveAnalystRoute(llm, config);
  if (!route) throw new Error('无可用模型路由（可在设置 → 想法树 → analyst 路由显式指定 provider/model）');
  const userMsgText = typeof userText === 'string' && userText.length > 0
    ? userText
    : buildAnalystUserText({ question, context });
  const options = {
    provider: route.provider,
    model: route.model,
    system: typeof system === 'string' && system.length > 0 ? system : ANALYST_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: [{ type: 'text', text: userMsgText }] }],
    // signal 归一为 undefined：dsh-llm streamWithSnapshot 仅 guard
    // `signal === undefined`（null 会进 AbortSignal.any([null,…]) 抛 plain TypeError → 扁平化
    // finish=error/UNKNOWN）；generateCardTitle 缺省 signal=null（手动按钮/open-node 自动路）→
    // AI 标题必兜底。真 signal 透传不变（tree-jobs abort 语义保留）。
    signal: signal ?? undefined,
  };
  if (typeof config.consultEffort === 'string' && config.consultEffort) options.reasoningEffort = config.consultEffort;
  if (Number.isFinite(config.consultMaxTokens)) options.maxTokens = config.consultMaxTokens;
  const { text, finish } = await collectStreamText(llm.stream(options));
  if (!text.trim()) {
    const kind = finish?.kind ?? 'unknown';
    const code = finish?.failure?.code ? `, code=${finish.failure.code}` : '';
    // failure.message 带上（plain error 扁平化后真因在 message；只留 code 会丢真因）。
    const fmsg = finish?.failure?.message ? `, msg=${String(finish.failure.message).slice(0, 160)}` : '';
    throw new Error(`analyst 未产出文本（finish=${kind}${code}${fmsg}）`);
  }
  return { text: text.trim(), route };
}
