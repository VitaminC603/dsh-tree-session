// dsh-tree-session · client 半边——入口。

// 面板结构 ①-④：
//   ① sidebar.panellist 入口（label=想法树）——侧栏面板列表条目（溢出时入「更多」）；
//   ② main slot keyed 'thought-tree'——卡片流面板：节点标题 + 连线/层级 glyph，不做画布树 UI；
//   ③ 点卡 = open-node（未绑定/陈旧自愈物化）→ uiWorkspace.openSession(sid) 跳主窗口；
//   ④ 树操作条（child/发散/分支/总结/设活跃/重命名/收藏/删除）收敛在面板内。
// RPC = connection.rpc.call('/api','tree-session/<ep>')（双解包）。
// 注册范式 = client.js 模块注册。

// 本文件是仓库内唯一持 __ModuleLoader__ 外壳的入口；其余实现见 client/src/ 各模块。
// 构建：node tools/build-client.mjs → client.js（GENERATED 产物，勿手改；改源码后必须重新构建）。
import { initReact } from './ui.js';
import { createClientModule } from './apply.js';

window.__ModuleLoader__.load({
  id: 'dsh-tree-session',
  factory(require) {
    initReact(require); // React/h/hooks/ui-primitives 注入（live binding；lateInits 随之执行）
    return createClientModule();
  },
});
