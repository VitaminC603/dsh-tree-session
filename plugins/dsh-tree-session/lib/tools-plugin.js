// dsh-tree-session · 子路径插件入口（预设栈挂载 'dsh-tree-session/tools'）

// 拆分依据（官方惯例——dsh-doc compositions.md「Preset plugins contribute
// scoped tools…A service consumed by Host plugins belongs in the Host configuration」）：
// client 半边插件归 root 级兄弟行、预设栈只挂 host 侧贡献（scoped tools）——
// client+工具一起塞进预设栈会使插件惰性化、client 半边不进 boot 组合图（面板全会话占位）。拆为：
//   本入口（预设栈）：4 树工具（tree_read/tree_consult/tree_lookup_history/tree_digest；
//   写面工具未提供——树生长全归用户 UI；可见性由 scoping 预设栈限定）。
//   root 级行（lib/index.js 主入口）：client 面板 + 数据 API + 注入节 + 命令 + 治理。
//   config 之家=root 级 tree-session 行（可寻址组合项）；本入口
//   config 为空，analyst 路由等经 getLiveTreeConfig live 读（settings describe + 文件回退）。
import { buildTools } from './tools.js';
import { makeMemorySearchResolver } from './memory-lookup.js';
import { resolveService } from './svc-resolve.js';
import { buildConfigSchema } from './config-schema.js';
import { createTreeConfigManager } from './tree-config.js';

export const Config = buildConfigSchema();
export const name = 'dsh-tree-session/tools';
export const inject = ['tools'];

export function apply(ctx, config) {
  // 保存面=root 级入口（lib/settings-save.js）——本行是预设栈嵌套行，
  // 不是组合项，configEditor.entries() 永不命中（settings-save.js 头注有完整根因链）。
  // config 之家=root 级 tree-session 行（cordis.patch.yml）；本行 config 为空，tools 侧的
  // config 消费（analyst 路由 consultProvider/consultModel 等）经 统一 getConfig()：
  // volatile 视图优先（本行 config 空 → 全键走 live 源：describe/文件解析，TTL 缓存；
  // settings-save 成功 → root 入口 invalidateLive）。调用时读取=恒新鲜。
  const configManager = createTreeConfigManager({ ctx, config, logger: ctx.logger });
  configManager.bindLive(ctx);
  const configSource = () => {
    try {
      const c = configManager.getConfig();
      return c && typeof c === 'object' && Object.keys(c).length ? c : null;
    } catch { return null; }
  };
  // analyst 路由：agentDefaultModel
  // .currentSelection() 取当前选择；服务不可用 → null → tools.js consultConfig() 退显式 config/自动发现。
  const resolveCurrentModel = () => {
    try {
      const dm = resolveService(ctx, 'agentDefaultModel');
      return dm && typeof dm.currentSelection === 'function' ? dm.currentSelection() : null;
    } catch { return null; }
  };
  const tools = buildTools({ llm: resolveService(ctx, 'llm'), config: configManager.plainView, memorySearch: makeMemorySearchResolver(ctx), resolveCurrentModel, configSource });
  const disposers = [];
  disposers.push(() => configManager.dispose());
  let ok = 0;
  for (const tool of tools) {
    try {
      const dispose = ctx.tools.register(tool);
      if (typeof dispose === 'function') disposers.push(dispose);
      ok += 1;
    } catch (e) {
      ctx.logger?.warn?.(`[dsh-tree-session/tools] 工具 ${tool.name} 注册失败：${e?.message ?? e}`);
    }
  }
  try {
    ctx.effect?.(() => () => {
      for (const d of disposers) { try { d?.(); } catch { /* ignore */ } }
    });
  } catch { /* ignore */ }
  ctx.logger?.info?.(`[dsh-tree-session/tools] 已注册 ${ok}/${tools.length} 个树工具（预设作用域）`);
}
