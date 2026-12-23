// dsh-tree-session · Config schema（root 入口与 tools 子路径入口共用）

// volatile 标记用**字段级**（官方范式——dsh-client-ui-chat /
// dsh-llm-deepseek / dsh-mcp-manager 等全部 z.xxx().volatile() 字段级标记）。
// 若 Object.assign(config.meta, { volatile: true }) 标在根对象上：schemastery
// Schema.resolve 对 volatile 节点整体包 createVolatile（cosmokit {get,[write]} 引用协议），
// 整个 config 变成**一个根引用**——apply 收到的 config 直接 config.field 读全是
// undefined（引用不暴露字段），读取面全灭。
// 字段级 volatile：单字段=引用；保存后 loader _commitVolatile 原地提交（不重启插件），
// 读取经 config.field.get() 或 settings-section.js makePlainConfigView 裸值视图（恒新鲜）。

// digestPeriod 死键移除（周期蒸馏移除， 已撤消费面；tree_digest
// 工具 period 参数走代码内覆盖不经 schema，不受影响）。
// schemastery 必须静态 import（cordis loader 解析；dynamic import 原生解析从插件目录找不到包）。
import z from '@deepseek-ai/schemastery';

export function buildConfigSchema() {
  return z.object({
    // 认知画像：领域 → 入门/基础/进阶/专业（非法档位渲染侧白名单跳过）。
    cognitiveLevels: z.dict(z.string()).volatile(),
    userBackground: z.string().volatile(),
    //  旁问强度等插件设置上设置面。
    sideAskEffort: z.string().volatile(),
    treeAgentMode: z.string().volatile(),
    consultProvider: z.string().volatile(),
    consultModel: z.string().volatile(),
    cardTitleAuto: z.boolean().volatile(),
    // 自动上下文维护（缺省=开；profile 未写此键时代码按 !== false 处理）。
    autoProjectMemory: z.boolean().volatile(),
    turnTitleAuto: z.boolean().volatile(),
  });
}
