# dsh-tree-session

把 DSH 的每个对话变成一棵**想法树**：树生长（建卡/分叉/发散/链接/提炼）全归用户 UI 动作，
主持负责作答、深度难点转交 analyst 咨询、蒸馏维护记忆。
行为规格覆盖 harness 层 + 提示词层（AI 工具面零树写、建卡用户专属），
纯本地插件，不依赖任何外部官方服务。

> 一棵树 = 一个会话入口。`treeId` 直接取会话 id，树数据落在工作区 `.dsh-trees/<会话>/`，
> 工作区级总结落在 `.dsh-trees/_global/`（架构类比 meow-memory）。

## @@ 智能标记双模（patched / unpatched）

「@@ 智能标记」渲染依赖 dsh-term-patch host 补丁（asar 手术：ui-primitives lib/client.js 注入 dshTermify）。
补丁为**可选件**——`lib/term-patch.js` 探针（纯读零副作用：app.asar 头条目
`unpacked:true` ∧ `app.asar.unpacked` 补丁文件含 `[DSH-TERM-PATCH-BEGIN]` 标记 → patched；
锚链=显式参数 > `TREE_SESSION_ASAR` env > `process.resourcesPath` > execPath 同目录
resources/；探测失败保守收敛 unpatched）驱动 `lib/modes.js` tree-mode 人设节双模：

| 探针 | 生成侧指令 | 用户侧呈现 |
| --- | --- | --- |
| patched | T 块 @@ 智能标记（原样保留） | `@@词@@` 内联可点链接（dsh-term-patch 渲染） |
| unpatched/unknown | **段落 chip 条指令**（per-section terms fence；自适应密度：单段短答只末尾一条 / 多节每节至多一条 / 每条 3-8 词按重要性 / 全答 ≤24 词 / 无词可标不出） | 每段后「重点词」chip 条，点词=旁问临时卡（「哪里不会点哪里」无补丁也在） |

探针一次 per 进程（补丁装/拆本就必须 app 退出，重启即覆盖全部状态变化；插件重载重探）；
`config.sideAskTerms=false` 手动总开关两模式同杀。渲染层 `client/src/components/tree-terms-fence.js`
（fence hoc `conversation.chat.markdown.fence` key='terms'，**无条件注册**——patched 模式
生成侧无指令则层闲置，模型偶然产出 fence 也正常渲染无害；streaming 回退源码块 → settled
渲染 chip 条；点击=`sideAskRunner(词, 'term')` 与右键/胶囊同临时发散卡管线）+
`client/src/terms.js` parseTerms（@@/== 整行剥壳容错 / 去重 / >60 字过滤 / 硬上限 12 词）。
旁问小窗剥 terms fence 整块（sideask-bubble.js——小窗无 chip 点击面；升格后主窗经
conversation fence 层正常渲染）。persona 前导删「@术语点击」（模式中性）。
诊断：`~/.dsh/tree-diag.log` grep `term-patch`（state+reason）。

## 组成

| 文件 | 作用 |
|---|---|
| `lib/store.js` | 树存储层（纯 Node，可单测）：initTree/addNode/节点正文/产物/全局提炼；环安全（collectClosure 唯一闭包 + wouldCreateCycle 写入拒绝含关系源字段 + healCycles 读时自愈）；原子写（tmp+rename，失败清 tmp）+ rev 单调递增 + mutateTree 唯一写入口（缺省 create:false 防游离树；linkNodes/unlinkNodes 收口入窗、updateNode 索引后置到 save 成功后）；读纯化（loadTree 治愈只改内存 + repairTree 显式持久化 + 治愈不更 updatedAt）；titleManual 显式参数；id 校验/穿越守卫/eachTree 统一遍历；list-trees 携带 rev |
| `lib/api.js` | Host 数据 API（`/api/tree-session/*` 精确路由）；死端点清理 + id 入口校验；update-node/set-active/open-node 树前置检查；配置消费经 configManager.getConfig() |
| `lib/tree-config.js` | 配置单源管理器（实例生命周期，dispose 复位）：唯一读面 getConfig()——volatile 视图优先 → live 源（sourceGetter→describe→文件解析）补缺 → 认知源按领域合并；invalidateLive() 供 settings-save 成功回调；设置区注册（registeredOnce 实例化，重载后可再注册） |
| `lib/settings-section.js` | 设置区无状态层：volatile 解包视图/认知文本解析/mergeCognitiveSource/parseProfileTreeTools（全 9 schema 键，YAML 正则局限见函数注）/状态参数化注册 |
| `lib/session-disposer.js` | 统一删除前会话处置：cancel→wait→unindex→detach→deleteArtifacts→unregister（所有删除入口共用，取消失败记入结果不吞） |
| `lib/tree-jobs.js` | 树级作业队列：per-tree 串行 + 全局并发上限 2 + 每作业 AbortController（auto-context 与 run-digest 共用）；abortTree 真实实现（abort 在途 + 标记拒绝出队，非 no-op）。双入口现实：队列无法跨入口串行——同树记忆写入的串行化下沉到 updateProjectMemory/updateTreeMemory 自身 per-treeKey 互斥链（锁内聚），本队列只管同入口排队+限流+dispose abort |
| `lib/session-log-store.js` | 会话日志统一读取层：DSH_HOME 优先路径 + sid→path 索引 + (mtime,size)+LRU 解析缓存 + 一次解压共享；locateSession miss 负缓存（TTL 5s 防不存在 sid 轮询重扫风暴） |
| `lib/message-io.js` | 会话消息读取（薄封装 session-log-store）；readSessionTurnEnded「最后一个 turn 是否 completed」；stripMemoryInjection 唯一文本级实现；readSessionMessageEvents 缺 time 保持 null |
| `lib/auto-context.js` | 真实回合完成 → 回合标题 + 卡片自动标题 + 项目记忆增量（生命周期/disposer、经作业队列 + signal） |
| `lib/session.js` | 会话集成：renderInjectedContext（模型上下文唯一构造面）+ renderTreeStatusText（/tree 命令人读摘要）+ systemPrompt 节注册（turnFreezeCache 实例作用域）；tree-mode 节经 configManager.getConfig() 热应用 |
| `lib/tools.js` | 4 个树专属工具的 schema + execute（`buildTools()`；写工具栈未提供；search 走 tree.order） |
| `lib/index.js` | host 插件 `apply(ctx)`：注册树工具/数据 API/注入节/命令/治理 + 作业队列 + 级联扫（安全化）+ 配置单源管理器 + boot repairTree 治愈持久化 |
| `cordis.patch.yml` | 注册 agent 预设 `id=tree`（树状模式）：能力面对齐 standard 预设 + 树生长归用户 persona（决策流程） |
| `package.json` | bundle manifest（`dsh.bundle.patch`） |
| `client.js` | **构建产物**（GENERATED——勿手改）：`client/src/` 经 `tools/build-client.mjs` 打成单文件；DSH 加载入口（外壳 `window.__ModuleLoader__.load`，package.json `./client` 导出）。改源码后必须重新构建 |
| `client/src/` | client 侧真实 ESM 源码模块（仓库内唯一手工编辑面，30 文件、单向依赖无环；结构图见「构建说明」） |
| `tools/build-client.mjs` | client 构建脚本（esbuild，依赖装在本地 deps 目录；幂等；`node tools/build-client.mjs`） |
| `test/` | 单测（`node --test test/`；各修复项均带回归用例；7 个 client 纯逻辑单测直接 import `client/src/` 模块） |

## 配置单源

配置之家 = root 级 `tree-session` 行（cordis.patch.yml；嵌套行不可寻址）。
9 个 volatile schema 键（lib/config-schema.js 唯一权威）：cognitiveLevels / userBackground /
sideAskEffort / treeAgentMode / consultProvider / consultModel / cardTitleAuto /
autoProjectMemory / turnTitleAuto。

- **唯一读面**：`lib/tree-config.js createTreeConfigManager().getConfig()`——volatile 视图优先
  （保存后 loader 原地提交恒新鲜）→ live 源补缺（settings describe → profile patch 文件解析）→
  认知源按领域合并。消费方（session tree-mode / auto-context / api / sideask / tools consultConfig）
  一律经 getConfig()，不直读 config 快照或 YAML。
- **热应用**：设置页保存（tree-settings-save → configEditor.edit）成功 → onSaved →
  invalidateLive() → 下一次读取即新值（TTL 缓存即时失效）；volatile 引用原地提交亦恒新鲜。
- **实例生命周期**：manager 由入口 apply 创建；dispose 复位 registeredOnce/liveSvc/liveCache
  → 设置区注册随插件实例生命周期复位，插件重载后设置区可再注册。
- **文件解析局限**（parseProfileTreeTools，YAML 正则——红线不加运行时依赖故不去正则化）：
  只认块内无引号/全引号单行简单标量 + cognitiveLevels 二级缩进 map；不认多行/块标量/锚点/
  多文档/流式；live 主源是 settings describe（内存态精确），文件解析仅兜底。

## 构建说明

`client.js` 是**构建产物**（头部标「GENERATED — 勿手改」）：`client/src/*.js`（真实 ESM 模块，
仓库内唯一手工编辑面）经 esbuild 打成单文件。外壳不变：
`window.__ModuleLoader__.load({ id: 'dsh-tree-session', factory(require) })`；React 仍从
factory 的 require 取（`ui.js` initReact 注入，ESM live binding；TreeErrBoundary 的 class
定义经 lateInits 延迟注册）。

> ⚠️ **改 client/src/ 源码后必须重新构建**——DSH 以 `link:` 装载仓库路径，产物必须在盘上：
>
> ```
> node tools/build-client.mjs
> ```
>
> （插件目录内执行；幂等，输出模块清单与产物字节数；`--out PATH` 可指定其他产物路径做验证。）
> 构建依赖 esbuild 装在**本地 deps 目录**（不装全局、不进 package.json dependencies）：
> 用 `--deps PATH` 参数或 `TREE_BUILD_DEPS` 环境变量指定含 esbuild 的 node_modules 目录；
> 脚本亦自动搜索插件仓库 node_modules 与自插件仓库逐级向上的工作区惯例 deps 目录。

### client/src 结构（单向依赖、无环）

```
client/src/
├── index.js            # DSH 加载外壳（__ModuleLoader__.load；唯一持 window 副作用的入口）
├── ui.js               # React/h/hooks/ui-primitives 注入面（live binding + initReact + lateInits）
├── constants.js        # PANEL_KEY / PANEL_LABEL / VERSION
├── rpc.js              # makeRpcCaller（RPC 双解包）
├── env.js              # factory 共享面：sideAskEnv 桥 / setDiag / sidFrom / 树刷新广播 / sideAskToast
├── layout.js           # [LAYOUT] 画布布局纯函数（treeLayout / treeViewportTarget / evenDashArray 等）
├── seed.js             # [SEED] 首访 tab 布局预写纯函数
├── icons.js            # TREE_ICON_* / TreeIcon / ActionBtn（图标几何）
├── rev-state.js        # [REV] rev 条件重拉决策层
├── member-query.js     # [MEMBERQ] 成员查询合并 coalescer
├── client-store.js     # TreeClientStore（树客户端状态收口 + rev 组合）
├── visibility.js       # [TREE-VIS] 临时节点可见性纯函数
├── sideask-process.js  # [SIDEASK-PROCESS] 旁问过程行纯函数组
├── sideask-live.js     # [SIDEASK-LIVE] 日志+live 缓冲合并纯函数
├── styles.js           # 注入 CSS 字符串
├── sideask-runtime.js  # 旁问运行时（store / memberQuery / checkTreeMember / runner / memo 初值 / 图标映射）
├── terms.js            # parseTerms（```terms fence → chip 词表纯函数）
├── dsh-adapter.js      # DSH 内部访问收口（seedTabLayout / 行标记 DOM+fiber / probe 降级）
├── apply.js            # apply() 入口对象（slot 注册 / 导航 / 轮询 / 设置区 / 样式注入）
└── components/
    ├── tree-panel.js          # 主面板（TreePanel）
    ├── tree-canvas.js         # 画布（TreeCanvas）
    ├── tree-context-menu.js   # 节点右键菜单（TreeContextMenu）
    ├── tree-err-boundary.js   # 渲染错误边界（lateInits 延迟 class 注册）
    ├── sideask-bubble.js      # btw 式旁问气泡（SideAskBubble）
    ├── sideask-dock.js        # 旁问 dock（SideAskDock）
    ├── sideask-process-row.js # 过程行（SideAskProcessRow）
    ├── tree-sideask-menu.js   # 右键旁问菜单（TreeSideAskMenu）
    ├── tree-sideask-pill.js   # 选区胶囊次级动作（TreeSideAskPillAction）
    ├── tree-terms-fence.js    # ```terms fence → 「重点词」chip 条（TreeTermsFence；streaming 回退源码块）
    └── tree-settings.js       # 设置区组件（TreeSettingsSection）
```

测试锚点：7 个 client 纯逻辑单测（client-layout / client-memberq / client-rev /
client-terms / sideask-process / switch-smooth / tree-vis）直接 import `client/src/` 模块；
`client.js` 产物由构建结构抽查覆盖（外壳 / 组件 / CSS /
字符串字面量 / 旧顶层声明全量在位）。

## 树工具（模式独有 toolcall）

> 写工具栈未提供（tree_branch/tree_write/tree_summarize/tree_link）——
> 建卡/写树/提炼/链接全为用户 UI 动作（树面板右键菜单/操作条、划选右键旁问、@术语点击），
> AI 工具面零对等（树生长全归用户）。store 数据面不变（api create-node/旁问/tree_consult 仍走 store）。

- **tree_read** `what:'structure'|'node'|'artifacts'|'transcript'|'outline'|'search', nodeId?, query?` — 读树结构 / 节点正文 / 产物清单 / 跨卡会话（transcript/outline/search，host 原生读、零 shell）。
- **tree_consult** `question, context?, reasoning?, understanding?, nodeId?` — 咨询 analyst 独立推演（一次性 llm.stream，不建节点不留档）；understanding 传入时进入理解检验通道（结论回写节点 summary，可收入时 digestCount++）。
- **tree_lookup_history** `query, k?, project?, days?` — meow-memory 历史记忆查询（只读；memory_search 被遮蔽时回退 SQLite 只读检索）。依赖说明见「meow-memory 可选集成」。
- **tree_digest** `period?` — 蒸馏本树（三产物：周期 digest + 树会话记忆 Q + 项目记忆 e7）。触发面=用户口头指令 + agent 主动调用 + 自动化任务（面板蒸馏按钮未提供）。树解析=index 反查（卡片会话）+ 自有树（根会话）；非树会话拒绝、不自动建树。

`treeId = 会话 id`，`workspace = 会话 cwd`；建树=树模式会话 tree-state 注入首轮自动建立（session.js ensureRootNamed），工具面不建树。无 cwd 时报错（需在有工作区的会话内调用）。

## meow-memory 可选集成

`tree_lookup_history` 工具与 `/tree-export` 命令依赖 **meow-memory** 插件：

- 查询面：优先 meow-memory 的 `memory_search`/`memory_remember` 工具；工具被遮蔽/不可用时回退 `.dsh-meow/memory.db` 只读检索。
- `/tree-export`（lib/memory-export.js）：`_global` 全局提炼条目批量灌入 meow-memory。
- **未安装时优雅降级**：`tree_lookup_history` 返回明确不可用消息（ok=false + reason），`/tree-export` 返回指引；核心树功能（读/咨询/蒸馏/面板/治理）不受影响。
- 只读纪律：树侧查询工具只检索、不写记忆（写面 memory_remember 等归 meow-memory 自身）。

## 树状模式（preset id=`tree`）

能力面与官方 standard 预设对齐（树会话可能在总结卡片做开发工作流，能力面不得缺项）：指令链 /
shell / web / office / 作业 / 定时 / 技能 / goal / 计划 / compaction 三件 / 委派 / 提问 / 待办 /
取证 / 交付 / 插件管理全入栈，另有树工具与 persona；仅余 plugin-market 一项中性差异（standard
亦禁用）。persona = 通用 host 语义：
决策流程（普通问题→自答；复杂→tree_consult 转 analyst）+ 树的语义（生长归用户——AI 不建卡不写树，
需建卡时引导用户去面板/旁问）+ 回答格式（LaTeX 公式/化学适配）/分步回答两节。

## 安装

profile `package.json`：

```jsonc
"dependencies": {
  // …
  "dsh-tree-session": "link:<工作区路径>/plugins/dsh-tree-session"
},
"dsh": { "profile": { "bundles": [ /* … */ "dsh-tree-session" ] } }
```

然后 `pnpm install`（在 profile 目录）建链接，**重启 DSH** 生效。

## 验证

1. 重启后，模式/会话选择器出现「树状思考」（preset `tree`）。
2. 用 tree 模式开新会话 → 树工具 `tree_read` 等可调用（工具清单无 tree_branch——写工具未提供）。
3. 首轮对话自动建树 → 检查工作区 `.dsh-trees/<会话>/tree.json` 与 `nodes/`。
4. 树面板右键「创建子卡/发散/分支/总结」与「关联卡片…」为用户 UI 动作 → 检查 tree.json 对应数据落盘。
5. 对话里说「蒸馏这棵树」→ `tree_digest` 执行，检查 `.dsh-trees/_global/` 与 `session-memory.md`/`project-memory.md`。
6. 全量单测：`node --test test/`（应全绿）。

## 扩展

- 客户端按钮面板：树面板/操作条/右键旁问/@术语标记（client.js）；`tree_consult` = 一次性 llm.stream 独立推理。工具可见性由 scoping 预设栈限定（仅树预设会话）。
- 树数据导出：/tree-export 命令 + lib/memory-export.js（`_global` 全局提炼条目批量灌入 meow-memory）。

## 设计备注

- 树工具**挂预设栈**（scoping：工具可见性限定树预设会话——standard 会话不可见）。插件 host 侧效应（数据 API/注入节/命令）仍经 apply 全局注册。
  能力守卫未启用：工具可见性已由 scoping 预设栈限定。
  写工具栈未提供（树生长归用户 UI；余读面/咨询面/蒸馏面）。
- `safeName` 对产物名做目录穿越消毒（仅留 `[a-zA-Z0-9._-\u4e00-\u9fff]`）；`.`/`..` 及纯点名转 `_` 前缀安全字面文件名（不致 EISDIR/静默失败）。treeId/nodeId/sessionId 入口白名单校验 + treeDir 解析后穿越断言。
- 节点 id 为 8-hex 随机串；root 节点 id 亦随机（非字面 `root`），`addNode` 缺省 `parentId` 挂到活跃节点。
