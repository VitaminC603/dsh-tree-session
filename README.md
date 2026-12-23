简体中文 | [English](README.en.md)

# <img src="plugins/dsh-tree-session/icon.svg" width="30" height="30" alt="想法树"> 想法树

[![npm](https://img.shields.io/npm/v/dsh-tree-session)](https://www.npmjs.com/package/dsh-tree-session) [![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

**把每个对话变成一棵可以「点着长」的想法树。**

深入、分叉、联想、收拢都是你的探索动作；主持负责作答，深度难点转交 analyst，蒸馏替整棵树记记忆。树数据与记忆只存在你的工作区里。

![会话与想法树面板](plugins/dsh-tree-session/assets/screenshots/01-conversation-tree-panel.png)

## 像树一样探索，而不是一条直线

用**树状思考**模式开新会话，每个对话就是一棵树：

![树状模式入口](plugins/dsh-tree-session/assets/screenshots/06-tree-mode-entry.png)
![工具菜单与想法树入口](plugins/dsh-tree-session/assets/screenshots/04-tool-menu-idea-tree.png)

- **子卡**：对回答里的任何内容深入，另起一支继续挖；
- **发散卡**：联想到相关主题，不打断当前主线；
- **分支卡**：换方向重来，继承到此刻为止的历史；
- **总结卡**：阶段性收拢，把已有结论组织一遍。

![画布右键菜单](plugins/dsh-tree-session/assets/screenshots/07-canvas-context-menu.png)

右栏**想法树**面板是树的画布：节点层级、连线、当前位置一目了然，点节点跳回对应会话。树会话在侧栏带树环标记，一眼认得出。

## 即时旁问：不离开当前会话，马上问

划选回答里的任何文字，右键（或浮现的胶囊）选**旁问**：一张临时卡在小窗里立即作答，主对话不被切断。

![划选与旁问胶囊](plugins/dsh-tree-session/assets/screenshots/09-sideask-selection-capsule.png)

- 满意：一键**升格为子卡**，收进树里；
- 不满意：关掉，不留痕迹。

旁问节点在树画布上是虚线环挂着标题，谱系看得清清楚楚。

![旁问临时卡](plugins/dsh-tree-session/assets/screenshots/02-sideask-temp-card.png)
![旁问答案](plugins/dsh-tree-session/assets/screenshots/03-sideask-answer.png)

## 哪里不会点哪里

树模式回答里的关键术语带可点标记：点一个词，直接拿这个词旁问。

![点击术语旁问](plugins/dsh-tree-session/assets/screenshots/10-term-click-cursor.png)

## 让树替你记

觉得一段探索告一段落，点**蒸馏这棵树**：结论、探索脉络、背景自动归并成周度提炼、树会话记忆、项目记忆三份；之后的对话默认带着这些记忆，不用重讲背景。

![蒸馏回合与树画布](plugins/dsh-tree-session/assets/screenshots/05-distill-turn-canvas.png)

## 按你的水平调它

设置面板的**想法树**一节：认知画像（哪些领域讲人话、哪些领域往深讲）、旁问强度等，行为跟着你的水平走。

![设置区想法树节](plugins/dsh-tree-session/assets/screenshots/08-settings-cognitive-profile.png)

## 数据去向

- **树与记忆**：树结构、卡片内容、蒸馏记忆全部只存在你的工作区（`.dsh-trees/`）；插件自身不建远端存储、无遥测、不接任何外部服务。
- **但要说清**：作答、咨询、蒸馏时，对话内容（含模型需要的树上下文）会照常被发往**你在 DSH 里配置的模型服务**——这是 DSH 的模型调用路径，与任何普通对话相同；发往哪家由你的模型配置决定。配本地模型时，内容留在本机。

## 安装

见 [INSTALL.md](INSTALL.md)——自包含的分步指引，含验证与回滚。内含可选宿主补丁配方：装了它，关键术语标记渲染成可点链接；不装则标记降级为纯文本，旁问不受影响。

完整文档（组成 / 行为规格 / 设置项）：[plugins/dsh-tree-session/README.md](plugins/dsh-tree-session/README.md)（中文）。

## 许可

[MIT](LICENSE)

## 开发致谢

本插件使用本地部署 Qwen4-35B-A3B 以及 DeepSeek V4.1 Flash 1214 联合开发。

## 关于宿主补丁

安装包内含可选的宿主补丁配方（`dsh-patch/`）：它向 DSH 的 markdown 渲染组件注入一个渲染变换，让回答里的 `@@术语@@` 变成可点链接（旁问入口）。配方只含脚本与注入 snippet，不发布 DSH 衍生代码，产物按配方现场重建；验证、回滚与基线漂移处理见 [INSTALL.md](INSTALL.md)。