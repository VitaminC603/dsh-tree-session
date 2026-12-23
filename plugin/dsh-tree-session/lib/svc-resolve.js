// dsh-tree-session · 可选服务解析（root 入口与 tools 子路径入口共用）

// 直接访问未 inject 的服务键会抛 'cannot get property X without inject'（cordis 上下文代理）
// → apply() 整体 throw → 插件标记异常完全不加载。
// 必须 try 包 + ctx.get 兜底。
export function resolveService(ctx, key) {
  if (!ctx) return undefined;
  try { if (ctx[key]) return ctx[key]; } catch { /* not injected */ }
  if (typeof ctx.get === 'function') {
    try { return ctx.get(key); } catch { return undefined; }
  }
  return undefined;
}