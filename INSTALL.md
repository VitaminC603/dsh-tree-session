# INSTALL — dsh-tree-session 发布包 · 安装说明（自包含）

> **本文件是本包唯一权威安装指引，完全自包含**：不依赖任何外部文档、仓库或历史。
> 只拿到本发布包目录的 agent，仅凭本文件即可完成两份交付物的安装、验证与回滚。
> 内容：插件 v0.18.4 源码快照 + dsh-term-patch 补丁配方。

---

## 0. 背景：这个包在装什么

本包承载 DSH「想法树」会话模式的两份交付物：

1. **dsh-tree-session 插件**——把 DSH 的每个对话变成一棵**想法树**（根会话 / 子卡 / 发散卡 / 分支卡 / 总结卡）：树生长（建卡/分叉/发散/链接/提炼）全为用户 UI 动作，主持负责作答、深度难点转交 analyst 咨询、蒸馏维护记忆。行为规格覆盖 harness 层 + 提示词层（AI 工具面零树写、建卡用户专属），纯本地插件，不依赖任何外部官方服务。向 agent 提供树工具族 `tree_read` / `tree_consult` / `tree_lookup_history` / `tree_digest` 四件（写工具不面向 AI），右栏注册「想法树」tab（树画布：节点轮廓编码类型——根双环、子卡实线、发散虚线环、收藏黄点、未读徽章），并实现旁问交互（划选→右键/胶囊→临时卡小窗作答；或点 `@@词@@` 链接起旁问；升格为子卡/发散卡/分支卡）。host 侧含：树存储（`<工作区>/.dsh-trees/<treeId>/`）、节点会话物化（session-as-node）、蒸馏产物（digest + 树会话记忆 + 项目记忆）、回合流水线、级联扫治理、`/tree` 与 `/tree-export` 命令、设置区（9 个 volatile 配置键，见 §3）。
2. **dsh-term-patch DSH host 补丁配方**——「@@ 智能标记」的宿主侧地基：DSH 自带的 markdown 渲染 bundle（ui-primitives）没有 `@@词@@` token，本配方给它注入一个 `dshTermify` 变换，把 `@@词@@` 变成真 `<a>` 链接（占位域 `https://dsh-term.local/t/<词>`）；插件 client 在捕获阶段拦截该域链接的点击 → 以该词发起旁问。**插件的 `@@` 交互依赖此补丁；不装补丁，`@@词@@` 只是普通文本。**本包只发配方（一组脚本 + 注入块 snippet），不发 DSH 衍生代码与美化器依赖——产物按配方现场重建（§2/§4.3）。

两份交付物相互独立：插件可单独装（树模式全功能，`@@` 降级为纯文本）；补丁单独装无意义（拦截面在插件里）。完整功能文档见 `plugins/dsh-tree-session/README.md`。

---

## 1. 版本与基线

| 项 | 值 |
| --- | --- |
| DSH 版本 | DeepSeek Harness **0.3.0-rc.4**（win-x64）——dsh-term-patch 补丁基线 |
| 插件版本 | **v0.18.4**（源码快照；打包时在插件仓库实测 **383 测试全绿**——快照不带 node_modules，跑测试的前置见 §3 第 6 步） |
| 补丁基线 ORIG_SHA | `79a7d771fc166c37a5a5c2b0af7943781982d621a6e0b2fbcfb53c4a23865f4b`（pristine ui-primitives client.js，1,653,642 B） |
| 补丁产物 PATCHED_SHA | `2d1b53bbbcdb6ad2c4ebf2a2dfa64d037788ee01c39e08bfdc1f762495dc4cde`（beauty 产物，2,098,864 B） |
| 补丁目标文件 | `app.asar` 内 `dsh/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js`（markdown 渲染 bundle） |
| Node | 脚本只用 `node:` 内建模块，任意现代 Node（≥18）可跑 |

**插件结构速览**（便于安装后排查；完整组成表见包内 README.md）：`lib/index.js` host 注册入口（root 级）+ `lib/tools-plugin.js` 预设栈工具入口（双入口，两次独立 apply）；`lib/store.js` 树存储（mutateTree 唯一写入口）；`lib/tools.js` 四树工具；`lib/sessions.js` 节点会话物化（per-node 在飞 map 防竞态）；`lib/sideask.js` 旁问管线；`lib/distill.js`/`lib/digest.js`/`lib/tree-memory.js`/`lib/project-memory.js` 蒸馏产物族（记忆函数自带 per-tree 互斥链）；`lib/auto-context.js` 回合流水线（经树级作业队列）；`lib/diag.js` 落盘诊断（tree-diag.log，>1MB 轮转）；`lib/tree-config.js` 配置单源；`lib/term-patch.js` 补丁探针（双模判定，见包内 README）；`client.js` 客户端 UI 构建产物（源=`client/src/` 30 个 ESM 模块，构建=`tools/build-client.mjs`——**快照内源码与产物同步，无需构建即可装载**；改源码才需重建，重建需自行安装 esbuild）；`cordis.patch.yml` 包内预设注册（tree 预设 + 工具栈 + root 级 tree-session 配置行，随包生效不用手改）；`test/` 383 单测。

---

## 2. 包内容

```
dsh-tree-session/                        ← 发布包根（= 仓库根）
├── INSTALL.md                              ← 本文件
├── README.md                               ← 顶层简读
├── LICENSE                                 ← MIT
├── plugins/dsh-tree-session/                插件源码快照 v0.18.4（无 .git、无 node_modules）
│   ├── lib/  client.js  client/src/  test/  tools/
│   ├── cordis.patch.yml  package.json  README.md  .gitignore  LICENSE
│   └── locale/  icon.svg  assets/
└── dsh-patch/
    └── term-patch/
        ├── term-patch-replay.cjs            入口：两分支判定 + 产出手术产物
        ├── term-patch-header-surgery.cjs    header 手术独立版（参考/单步重做）
        ├── term-patch-swap.cjs              替换安装（需 DSH 已退出）
        ├── term-patch-rollback.cjs          回滚
        ├── term-patch-verify.cjs            验证门（经 run-asar.cjs 跑）
        ├── term-patch-extract.cjs           从 asar 提取 bundle（重抽基线用）
        ├── run-asar.cjs                     Electron asar 感知 runner（verify 用）
        └── dsh-term-patch-snippet.js        注入块 snippet（函数体，逐字节使用）
```

**不入包的内容**（有意排除）：DSH 衍生 bundle（beauty/orig 大文件）与 js-beautify 依赖——补丁产物由脚本按配方现场重建（§4.3），美化器需自行安装一次（钉死 v2.0.3）。`work/` 下的 beauty.js、`app-surgery.asar*` 等都是脚本运行产物，不是包内容。脚本不写死任何绝对路径：ROOT=脚本自身目录，输入一律 env 覆盖（§5）。

---

## 3. 插件安装（dsh-tree-session）

本节用于**新机器/新 profile 部署**，或本机重装（照做即可，幂等）。

1. **放源码**：把 `plugins/dsh-tree-session/` 拷到本机一个稳定位置（任意路径）。纯 ESM 源码 + 已构建 client.js，**无需构建**（改 `client/src/` 才需 `node tools/build-client.mjs`，esbuild 依赖自行安装）。
2. **profile 接线（三处，目录 `~/.dsh/profiles/<profile名>/`）**：
   - `package.json` → `dependencies` 加：
     `"dsh-tree-session": "link:<插件目录绝对路径>"`
     （必须 `link:` 前缀走本地路径；按包名装会走 registry 报 404。）
   - `package.json` → `dsh.profile.bundles` 数组加 `"dsh-tree-session"`。
   - `cordis.patch.yml` 加入口（config 键全 volatile，改值即时生效；9 键 schema 权威=包内 `lib/config-schema.js`）：
     ```yaml
     - id: tree-session
       name: dsh-tree-session
       config:
         treeAgentMode: host          # 人设档位（host/analyst/concise/comprehensive；lib/modes.js）
         cardTitleAuto: true            # AI 卡片标题生成（titleManual 门：手动改过名不覆盖）
         autoProjectMemory: true        # 回合流水线项目记忆增量
         turnTitleAuto: true            # 回合标题（tree 模式内）
         consultProvider: <provider名>  # tree_consult 咨询路由兜底（按本机可用 provider/model 填；
         consultModel: <模型名>         # 当前模型选择优先）
         userBackground: <用户背景一句话>   # 可选：认知画像
         cognitiveLevels:               # 可选：领域 → 入门/基础/进阶/专业
           <领域名>: 专业
         sideAskEffort: default         # 旁问思考强度（off/low/medium/high/max/default）
     ```
3. **解析 link**：profile 目录跑 `pnpm install`；或经 DSH 插件管理器 `install_bundle`（传插件目录绝对路径）。
4. **重启 DSH app**——host 侧改动必须全重启才生效。⚠️ 重启由**用户**执行，agent 不要自行 kill/拉起 DSH 进程；agent 负责把替换做到位、用户重启后做验证。
5. **验证**：
   - 模式下拉出现树状思考预设（`tree`）；
   - 右栏出现「想法树」tab；
   - 树会话内 `tree_*` 工具可见（可用 `cordis_inspect` 的 Tool.listTools 查；工具清单应为 tree_read/tree_consult/tree_lookup_history/tree_digest 四件）；
   - 设置界面出现「想法树」条目（认知画像 / 旁问强度等）。
6. **测试（可选）**：快照不带 node_modules——先在插件目录装依赖（`npm install` 或 `pnpm install`；至少需 peerDep `@deepseek-ai/schemastery ^3.18.1` 及其传递依赖），再在插件目录内 `node --test test/` → 期望 **383 pass**（打包时实测值）。运行期 peerDep 由 DSH host 提供。

---

## 4. DSH 补丁安装（dsh-term-patch @@ highlight 旁问）

本节用于**新机器部署**或 **DSH 升级后重打**。配方基线为 DSH 0.3.0-rc.4（ORIG_SHA，见 §1）；若你安装的 DSH 版本 bundle 与基线不同，replay 会自动走漂移分支重建（§4.3）。脚本内置默认值均为示例约定，可用环境变量覆盖（§5）。

### 4.1 原理与机制（完整自述）

**功能链**：对话 markdown 里写 `@@某词@@` → 补丁注入的 `dshTermify` 把它转成 mdast link 节点（href=`https://dsh-term.local/t/<encodeURIComponent(词)>`）→ 渲染成真 `<a>` → 插件 client 注入 CSS（虚线下划线、隐藏 link glyph svg）并在捕获阶段拦截该域链接点击 → `preventDefault` + `stopPropagation` + decode 出词 → 走旁问 runner（建临时发散卡、小窗流式作答）。

**为什么用占位域**：ui-primitives 的 `renderSafeLink` 会先过 `sanitizeUrl`——fragment（`#…`）与自定义 scheme 会被清成 inert Fragment（不渲染 `<a>`），**只有绝对 http(s) URL 才渲染真链接**。`dsh-term.local` 是保留占位域，永不真解析；插件拦截后外部委托不会打开浏览器。

**为什么打 host 补丁而不是插件内渲染**：`@@` token 必须发生在 markdown→mdast 解析层（插件只能拿到渲染后的 DOM，无法在链接语义层接管）；且该 bundle 是 DSH 自带产物，插件无法替换——故做 asar 手术。

**变换内容**（注入到 bundle 的函数体——随包 `dsh-term-patch-snippet.js` 即该块的逐字节原文；以下为去缩进的可读引用）：

```js
// [DSH-TERM-PATCH-BEGIN] dsh-tree-session host 补丁：
// @@term@@ 内联标记 → mdast link 节点（href=#dsh-term:<encoded>）。样式/点击由插件接管
// （属性选择器 CSS + 委托点击）；代码节点（code/inlineCode）天然不动；落单 @@ 字面；不嵌套 link。
// 只做加法：不改 grammar/渲染器，其余输入解析行为零变化。
const DSH_TERM_RE = /@@([^@\n]+)@@/gu;
function dshTermify(root) {
  const visit = (node, inLink) => {
    if (!node || !Array.isArray(node.children)) return;
    const linkHere = inLink || node.type === 'link';
    const next = [];
    let changed = false;
    for (const child of node.children) {
      if (!linkHere && child && child.type === 'text' && typeof child.value === 'string' && child.value.includes('@@')) {
        changed = true;
        DSH_TERM_RE.lastIndex = 0;
        const segs = [];
        let last = 0;
        for (const m of child.value.matchAll(DSH_TERM_RE)) {
          if (m.index > last) segs.push({ type: 'text', value: child.value.slice(last, m.index) });
          // URL 用绝对 https（sanitizeUrl 放行；fragment '#…' 会被 sanitize 成空→inert Fragment 无 <a>）。
          // dsh-term.local 为保留占位域；插件捕获阶段点击拦截，外部 delegate 不会真开浏览器。
          segs.push({ type: 'link', url: 'https://dsh-term.local/t/' + encodeURIComponent(m[1]), children: [{ type: 'text', value: m[1] }] });
          last = m.index + m[0].length;
        }
        if (last < child.value.length) segs.push({ type: 'text', value: child.value.slice(last) });
        next.push(...segs);
        continue;
      }
      visit(child, linkHere);
      next.push(child);
    }
    if (changed) node.children = next;
  };
  visit(root, false);
  return root;
}
// [DSH-TERM-PATCH-END]
```

> 注：snippet 首行注释里 `href=#dsh-term:<encoded>` 是与实现不一致的早期描述；**实际实现是 `https://dsh-term.local/t/` 绝对域，以代码为准**。

**插入位置与调用点**（两处，配方见 §4.3）：函数体插在锚点 `function parseGfm(text) {` 定义之前；两处 markdown 渲染调用点 `recoverLocalImages(fromMarkdown(text, {…}), text)` 包一层 `dshTermify(`（代码节点 code/inlineCode 不走 text 分支，天然不受影响；落单 `@@` 不匹配正则、保持字面；已在 link 内的 `@@` 不嵌套处理）。

**手术方式（零重打包）**：asar = 16 字节头（offset 4 = headerSize，offset 12 = header json 长度 LE）+ header json + 数据区。把目标文件条目改成 `{"size":N,"unpacked":true}`（去掉 offset/integrity），新 json 用尾随空格 pad 回原 jsonLen → **所有 offset 不变，同尺寸 splice 出新 asar**；补丁文件放 `app.asar.unpacked/<相对路径>`，Electron 按 header 的 `unpacked:true` 重定向读取。其余文件（含同目录 chat/conversation bundle）逐字节不动——这就是验证门只比对三个文件 hash 的原因。

### 4.2 安装步骤

前提：**DSH app 完全退出**才能 swap（运行中替换会被占用/不生效）。

1. 设置环境变量 `TERMPATCH_ASAR` 指向目标 app.asar（示例：`<你的DSH安装目录>\resources\app.asar`；未设置时脚本报错并给出同样指引）。
2. **产出**：`node term-patch-replay.cjs`（可先 `--dry` 预检）。两分支：
   - ① 当前 bundle sha == PATCHED_SHA → 已补丁，no-op 退出；
   - ② 其它（基线未变，或 DSH 升级漂移了 bundle）→ 现场重建（与漂移分支同流程）：美化当前 bundle（js-beautify，`indent_size: 2`）→ 注入随包 snippet 函数体 → wrap 两处调用点 → 新 beauty → header 手术。
   - 产出 `app-surgery.asar`（同尺寸 splice）+ `app-surgery.asar.unpacked/<rel>/client.js`（均生成在脚本目录旁——运行产物，非包内容）。
   - 注：若 asar 已做过手术，目标条目已是 `unpacked:true`，脚本会报 `entry missing or already unpacked (patched?)` 退出——同为「已补丁」的正常表现。
   - 重建分支需要 js-beautify **2.0.3**：解析顺序 env `TERMPATCH_BEAUTIFY` > 脚本目录 `node_modules` > 相邻 `deps/node_modules`；未找到时报错并指引 `npm i js-beautify@2.0.3`（本包不带美化器依赖）。
3. **替换**：`node term-patch-swap.cjs`（env `TERMPATCH_RES=<你的DSH安装目录>\resources`，或未设时由 `TERMPATCH_ASAR` 目录推导）——自动备份 `app.asar → app.asar.pre-term-patch`（**备份已存在则拒绝执行**，说明已换过）→ 拷 surgery asar 到位 → 拷 beauty.js 到 `app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js`。
4. **验证门**（保真：除目标文件外其它文件逐字节不变）：
   `ELECTRON_RUN_AS_NODE=1 "<DSH exe>" run-asar.cjs term-patch-verify.cjs <备份asar> <新asar>`
   ——对比 primitives / chat / conversation 三个文件 hash：只有 primitives 应变为 PATCHED_SHA，chat/conv 必须与备份完全一致。
5. **重启 DSH app（用户执行）后活验**（需插件已装，见 §3）：对话里 `@@某词@@` 渲染为虚线下划线链接；点击 → 旁问小窗建临时卡作答；`~/.dsh/tree-diag.log` 有对应留痕。
6. **回滚**：`node term-patch-rollback.cjs`（恢复备份 asar；unpacked 里的补丁文件留着无害——原 header 不认它）。

### 4.3 漂移分支 / 手动 rebase 完整配方

DSH 升级后 bundle 变了（sha ≠ ORIG_SHA 且 ≠ PATCHED_SHA）时，`term-patch-replay.cjs` 自动执行以下步骤；若它报 `anchor … missing` 或 `call-site wrap count=N (expect 2) — manual rebase needed`，按下述配方人工处理：

1. 取新 bundle：`node term-patch-extract.cjs`（需 Electron 运行时，见脚本头注释；从 asar 读出 `work/ui-primitives-client.orig.js`）；或直接从 asar 解出目标文件。
2. 美化：js-beautify **2.0.3**，`indent_size: 2`（**必须 2**——indent 4 会使产物 hash/行号漂移）。
3. 注入函数体：取随包 `dsh-term-patch-snippet.js` 整段（`[DSH-TERM-PATCH-BEGIN]`…`[DSH-TERM-PATCH-END]` 标记块，含标记，逐字节使用），插到美化后文本的锚点 `function parseGfm(text) {` 之前（该锚点行自带 4 空格缩进前缀，插入块后补 `\n\n` + 同缩进）。若新 bundle 里锚点不存在 → 找 markdown 解析入口函数等价物人工定位。
4. 包调用点：正则 `/recoverLocalImages\(fromMarkdown\(text, \{([\s\S]*?)\}\), text\)/g` 全局替换——每处做两个子串变换：`recoverLocalImages(fromMarkdown(` → `recoverLocalImages(dshTermify(fromMarkdown(`，以及 `}), text)` → `})), text)`。**命中数必须恰为 2**，否则人工核对调用点形态后调整正则。
5. 产物 beauty 写 `work/ui-primitives-client.beauty.js`，再走 header 手术（§4.1 末段；独立版脚本 `term-patch-header-surgery.cjs`）：条目改 `{"size":N,"unpacked":true}`；新 json 若比原 json **变长**（delta>0）脚本报 `pad-up unsupported`——此时需人工压缩 header json 其它部分或重排，别硬塞。
6. 重放后**必须**过 §4.2 第 4 步验证门 + 第 5 步活验；保真原则：除目标文件外任何文件 hash 变化都意味着手术做坏了，回滚重来。

---

## 5. 脚本路径约定与环境变量

脚本不写死任何绝对路径：ROOT=脚本自身目录（`__dirname`），运行产物落 `ROOT\work\` 与脚本目录旁。**换位置/换机器无需改脚本**，输入一律用环境变量：

| 环境变量 | 作用脚本 | 说明 |
| --- | --- | --- |
| `TERMPATCH_ASAR` | replay / header-surgery / extract（swap、rollback 亦用于推导 RES） | 目标 app.asar 路径，示例 `<你的DSH安装目录>\resources\app.asar`；未设置时报错并给出该指引 |
| `TERMPATCH_RES` | swap / rollback | DSH resources 目录，示例 `<你的DSH安装目录>\resources`；未设置时由 `TERMPATCH_ASAR` 所在目录推导；两者都未设置时报错 |
| `TERMPATCH_BEAUTIFY` | replay | js-beautify 模块路径/目录覆盖（优先级最高） |

内置常量（与 §1 一致，改基线时才需要动）：

| 脚本 | 常量 |
| --- | --- |
| term-patch-replay.cjs | `REL`（目标文件）/ `ORIG_SHA` / `PATCHED_SHA` / 标记串 |
| term-patch-header-surgery.cjs | `REL`（同 replay） |
| term-patch-swap.cjs | `UNPACKED_REL` / `PATCHED_SHA`（仅打印校验用） |
| term-patch-verify.cjs | `REL` / `REL2`（chat）/ `REL3`（conversation）——三文件验证门；无路径常量（命令行传 asarA/asarB） |
| term-patch-extract.cjs | `REL`（内部路径拼接） |
| run-asar.cjs | 无（通用 runner） |

运行产物（非包内容）：`app-surgery.asar`、`app-surgery.asar.unpacked/`（replay）、`work/ui-primitives-client.beauty.js`（replay）、`work/ui-primitives-client.orig.js`（extract）、`work/surgery-meta.json`（header-surgery）。

---

## 6. 装完总验收清单

1. `node --test test/`（插件目录，依赖已装）→ **383 pass**；
2. DSH 重启后：模式下拉有树状思考 / 右栏想法树 tab / 树会话有四件 tree_* 工具 / 设置有想法树条目；
3. dsh-term-patch：verify 门 chat/conv hash 与备份一致、primitives = PATCHED_SHA（`2d1b53bb…`）；
4. 活体：`@@词@@` 渲染虚线下划线链接且点击起旁问小窗；侧栏树根行有树环图标；树面板节点/连线正常；
5. 任何一步不过 → 先查 §7 排障，再对照包内脚本源码；**不要即兴改脚本**（它们是验证过的配方）。

---

## 7. 排障速查

| 症状 | 排查顺序 |
| --- | --- |
| `@@词@@` 不渲染成链接 | ① `app.asar.unpacked/dsh/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js` 在位且 sha=PATCHED_SHA？② asar header json 该条目是 `{"size":N,"unpacked":true}`？③ 替换后 app 完整重启过？④ DSH 升级过？→ 升级会还原 asar，重跑 replay |
| 链接渲染了但点击无反应 | 拦截面在插件 client.js——插件没装/没重启；查 §3 验证项 |
| 插件整体不出现 | `link:` 路径存在？profile `pnpm install` 跑过？`dsh.profile.bundles` 有 `dsh-tree-session`？cordis.patch.yml 入口在？重启过？ |
| replay 报 `entry missing or already unpacked (patched?)` | 已补丁属预期（手术后条目即 unpacked，脚本直接退出）；否则是 DSH 版本变了 REL 路径——核对目标文件是否仍在该路径 |
| replay 报 `js-beautify not found` | 美化器未装：按提示 `npm i js-beautify@2.0.3`（装到脚本目录 node_modules 或相邻 deps/node_modules，或设 `TERMPATCH_BEAUTIFY`） |
| replay 报 `header would grow by N — pad-up unsupported` | header json 替换后变长（罕见）；人工处理，见 §4.3 第 5 步 |
| 蒸馏产物生成后很快消失 | 级联扫曾误删 `_global` 目录——本包快照已含治理修复（sweep 跳过 `_global` + 连续 tick 确认 + trash 移入），确认装的是本包快照 |
| 蒸馏/记忆与回合流水线并发错乱 | 旧版 tree_digest 工具与 auto-context 同树并发可互相覆盖记忆——v0.17.0 起记忆函数自带 per-tree 互斥链，确认 ≥ v0.17.0 |
| tree-diag.log 过大 | v0.17.0 起 >1MB 自动轮转（tree-diag.log.1/.2） |
| swap 报 `backup already exists` | 已换过（`app.asar.pre-term-patch` 在位）；要重做先人工移走备份并确认当前 asar 状态 |

**通用纪律**：诊断信息不进产品 UI——插件诊断写 `~/.dsh/tree-diag.log`（agent 用 grep 自验，别往界面塞诊断面板）。host 改动一律全重启生效，client 侧改动 HMR/刷新生效。

---

## 8. 回滚汇总

- **插件**：从 profile `package.json` 删依赖与 bundles 条目、删 cordis.patch.yml 入口 → `pnpm install` → 重启 app。源码目录删除与否无副作用。（树数据在 `<工作区>/.dsh-trees/`，插件卸载不触碰；要清树数据需用户明确决定。）
- **版本更换/回退**：本包只带 v0.18.4 快照。需要其它版本时，先按上一条卸载，再取对应版本快照按 §3 同法安装。
- **dsh-term-patch 补丁**：`node term-patch-rollback.cjs`（恢复 `app.asar.pre-term-patch` 备份；unpacked 补丁文件留着无害）→ 重启 app。

---

## 9. 自包含性声明

本文件覆盖：背景与交付物关系（§0）、版本/基线/SHA（§1）、包结构（§2）、插件安装六步+验证（§3）、补丁原理全文含变换代码/手术方式/漂移 rebase 配方（§4.1/§4.3）、安装步骤与验证门（§4.2）、脚本路径约定与环境变量（§5）、总验收（§6）、排障表（§7）、回滚（§8）。只拿本文件 + 发布包目录即可独立完成安装/验证/回滚，无需任何外部文档、仓库历史或记忆条目。