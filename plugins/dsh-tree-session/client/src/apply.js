// src/apply.js — DSH client apply() 入口对象。
// apply 体引用面（单向依赖、无环）：
//   constants(PANEL_KEY/PANEL_LABEL/VERSION) · rpc(makeRpcCaller) · env(sidFrom/setDiag/
//   sideAskEnv/sideAskToast) · client-store(TreeClientStore) · dsh-adapter(dshAdapter) ·
//   styles(CSS) · sideask-runtime(sideAskStore/sideAskRunner) · components(TreePanel/
//   TreeErrBoundary/TreeIcon/SideAskDock/TreeSideAskMenu/TreeSideAskPillAction/TreeSettingsSection)。
import { PANEL_KEY, PANEL_LABEL, VERSION } from './constants.js';
import { h } from './ui.js';
import { makeRpcCaller } from './rpc.js';
import { sidFrom, setDiag, sideAskEnv, sideAskToast } from './env.js';
import { TreeClientStore } from './client-store.js';
import { dshAdapter } from './dsh-adapter.js';
import { CSS } from './styles.js';
import { sideAskStore, sideAskRunner } from './sideask-runtime.js';
import { TreePanel } from './components/tree-panel.js';
import { TreeErrBoundary } from './components/tree-err-boundary.js';
import { TreeIcon } from './icons.js';
import { SideAskDock } from './components/sideask-dock.js';
import { TreeSideAskMenu } from './components/tree-sideask-menu.js';
import { TreeSideAskPillAction } from './components/tree-sideask-pill.js';
import { TreeTermsFence } from './components/tree-terms-fence.js';
import { TreeSettingsSection } from './components/tree-settings.js';

export function createClientModule() {
  return {
// ===== 以下为原 client.js L2698-3175 整段搬移（GENERATED 区域由 tools/build-client.mjs 校验一致性）=====
      inject: ['slots', 'connection', 'remote.session'],
      apply(ctx) {
        let conn;
        try { conn = ctx.connection; } catch { conn = undefined; }
        if (!conn && ctx && typeof ctx.get === 'function') {
          try { conn = ctx.get('connection'); } catch { conn = undefined; }
        }
        const rpc = makeRpcCaller(conn);
        let openSessionFn = null;
        try {
          if (typeof ctx.inject === 'function') {
            ctx.inject(['uiWorkspace'], (wctx) => {
              wctx.effect(() => {
                openSessionFn = (target) => wctx.uiWorkspace.openSession(target); // SessionTarget = SessionId 字符串
                return () => { openSessionFn = null; };
              }, 'dsh-tree-session: 卡片跳转');
            });
          }
        } catch { /* uiWorkspace 不可用 → 面板提示 */ }
        let layoutSvc;
        try { layoutSvc = ctx.layout; } catch { layoutSvc = undefined; }
        let sidebarRightSvc = null; // 右栏导航服务（openTab）；inject 回调里赋值。
        // 诊断通道：
        // 不进面板 UI——console.debug（webview DevTools）+ rpc('diag') → host 追加 ~/.dsh/tree-diag.log；
        // 重启前端点未注册时静默丢弃（诊断通道不抛错）。
        const dbgLog = (s) => {
          try { console.debug('[dsh-tree]', String(s)); } catch { /* ignore */ }
          try { void Promise.resolve(rpc('diag', { text: String(s) })).catch(() => { /* silent */ }); } catch { /* ignore */ }
        };
        // layout 可选注入（与 uiWorkspace 同范式）：跳转后 selectPanel('conversation') 确保回对话视图。
        let layoutFn = null;
        try {
          if (typeof ctx.inject === 'function') {
            ctx.inject(['layout'], (lctx) => {
              lctx.effect(() => {
                layoutFn = (id) => lctx.layout.selectPanel(id);
                return () => { layoutFn = null; };
              }, 'dsh-tree-session: 面板切换');
            });
          }
        } catch { /* layout 不可用 → 仅 openSession */ }
        // ctx.remote.session 异步挂载：apply 时一次性捕获会 undefined；
        // lazy getter 读，观察器/面板轮询稍后拾取。
        const getRemoteSession = () => {
          try { return ctx.remote && ctx.remote.session; } catch { return undefined; }
        };
        // 组合会话源：remote.session（对话 realm）→ client sessions 服务 mainView retained（右栏 realm 兜底）。
        const getSession = () => {
          const rs = getRemoteSession();
          if (sidFrom(rs)) return rs;
          try {
            const svc = ctx.get('sessions');
            const listSvc = svc && (svc.list || svc.summaries);
            const snap = listSvc && typeof listSvc.getSnapshot === 'function' ? listSvc.getSnapshot() : listSvc;
            const byId = snap && snap.byId;
            if (byId) {
              for (const id of Object.keys(byId)) {
                const s = byId[id];
                if (s && s.retainedBy && (s.retainedBy.mainView || 0) > 0) return { sessionId: id };
              }
            }
          } catch { /* ignore */ }
          return rs;
        };
        let remoteSession;
        try { remoteSession = getRemoteSession(); } catch { remoteSession = undefined; }
        function showToast(text) {
          try {
            const el = document.createElement('div');
            el.textContent = 'dsh-tree: ' + text;
            // 浅色主题：color:inherit + 半透明黑底在浅色背景下=深字黑底不可读；走 DSH toast token。
            el.style.cssText = 'position:fixed;bottom:8px;left:8px;z-index:9999;font-size:12px;color:var(--dsw-alias-toast-label, #ffffff);background:var(--dsw-alias-toast-bg, rgba(0,0,0,0.65));padding:4px 8px;border-radius:6px;box-shadow:var(--dsw-elevation-panel, 0 4px 16px rgba(0,0,0,0.25));';
            document.body.append(el);
            setTimeout(() => { try { el.remove(); } catch { /* ignore */ } }, 4000);
          } catch { /* ignore */ }
        }
        // env 桥回填（factory 作用域 sideAskEnv；旁问共享 helper 经 env 取 apply 局部变量）。
        sideAskEnv.rpc = rpc;
        sideAskEnv.getSession = getSession;
        sideAskEnv.showToast = showToast;
        // rootArchived 探针——apply 持有 ctx，经 props 传
        // TreePanel（模块作用域组件拿不到 ctx）。
        // 客户端 UI 同范式消费 ctx.workspaces.list.getSnapshot().archivedSessionIds
        // （dsh-client-ui-workspace 导航快捷键路径）。快照不可用 → null（effect 侧 rootArchived=false）。
        const archivedProbe = () => {
          try {
            const svc = (typeof ctx.get === 'function' ? ctx.get('workspaces') : null) || ctx.workspaces || null;
            const listSvc = svc && svc.list;
            const snap = listSvc && typeof listSvc.getSnapshot === 'function' ? listSvc.getSnapshot() : null;
            return snap && Array.isArray(snap.archivedSessionIds) ? { archivedSessionIds: snap.archivedSessionIds } : null;
          } catch { return null; }
        };
        const navigate = (sessionId) => {
          dbgLog('navigate ' + sessionId + ' openFn=' + (typeof openSessionFn === 'function'));
          // 首访布局预写：目标会话从未有过右栏布局 → 预写想法树 tab 布局（帧 1 即带 tab，
          // 零强关重开）；仅键不存在时写，任何异常静默放弃、回退事件驱动 openTabIn。
          try {
            const seeded = dshAdapter.seedTabLayout(sessionId); // 经 dshAdapter（probe+降级）
            dbgLog('nav-seed ' + String(sessionId).slice(8, 16) + ' ' + (seeded ? 'seeded' : 'skip'));
          } catch { /* ignore */ }
          // 先向 client sessions 服务登记目标会话（未 retain 的会话 openSession 可能静默失败）。
          try {
            const sess = ctx.get ? ctx.get('sessions') : undefined;
            if (sess && typeof sess.retain === 'function') {
              sess.retain(sessionId, { source: 'gateway' });
              dbgLog('retain(gateway) ok ' + sessionId);
            } else {
              dbgLog('retain(gateway) skip: sessions svc/retain missing');
            }
          } catch (e) {
            dbgLog('retain(gateway) THROW ' + String((e && e.message) || e));
          }
          if (typeof openSessionFn !== 'function') { setNavError(); dbgLog('navigate: openSessionFn missing'); return; }
          try {
            openSessionFn(sessionId);
            dbgLog('openSession OK ' + sessionId);
          } catch (e) {
            dbgLog('openSession THROW ' + String((e && e.message) || e));
            showToast('openSession err: ' + String((e && e.message) || e));
          }
          // 登记表同步是异步的：首调可能落空，900ms 后重试一次（幂等）。
          // 条件重试——仅当当前会话仍是跳转目标时才重试。
          // 无条件二次 openSession 会令用户 900ms 内点了别的会话时第二次调用把视图拉回旧目标。
          setTimeout(() => {
            try {
              let cur = null;
              try { cur = sidFrom(getSession()); } catch { cur = null; }
              if (cur && cur !== sessionId) {
                dbgLog('openSession retry skip: 当前会话已切至 ' + String(cur).slice(8, 16) + '（非目标 ' + String(sessionId).slice(8, 16) + '）');
                return;
              }
              if (typeof openSessionFn === 'function') { openSessionFn(sessionId); dbgLog('openSession retry OK ' + sessionId); }
            } catch (e) { dbgLog('openSession retry THROW ' + String((e && e.message) || e)); showToast('openSession retry err: ' + String((e && e.message) || e)); }
          }, 900);
          try {
            const l = layoutFn || layoutSvc;
            if (l && typeof l.selectPanel === 'function') l.selectPanel('conversation');
          } catch { /* openSession 自身应已切换面板 */ }
          // 右栏 tab 面是 per-session 的：切会话会丢 tab。跳转后立即登记补开意图
          // （事件驱动——openTabs 清单发布即开 + 120ms 快速重试兜底）。
          void ensureTreeTab(sessionId);
        };

        // 会话切换观察器：新会话属于某棵树 → 补开右栏「想法树」tab（跳转不关树 tab）。
        // 流畅性：意图登记 + 事件驱动 + 快速重试。openTab 在目标会话
        // 面板被采纳前会抛（no session surface is mounted）；openTabIn
        // 对未采纳会话静默 no-op，openTabs 清单（面板采纳即发布）+ 120ms 重试在它可用的瞬间开。
        const sidOf = (rs) => sidFrom(rs);
        let lastSid = null;
        // treeCache 收编进 TreeClientStore.treeCache（随 list-trees 刷新失效）。
        let tabIntentSid = null;    // 想要想法树 tab 的会话（null=无意图）
        let tabRetryTimer = null;   // 快速重试兜底（~3s 窗口）
        let tabArmTs = 0;           // 意图登记时刻（diag 延迟计量）
        const tabConfirm = (sid) => {
          // tabsIn = 目标会话已提交的 tab 记录（空=未采纳/未开）。
          try {
            if (sidebarRightSvc && typeof sidebarRightSvc.tabsIn === 'function') {
              const tabs = sidebarRightSvc.tabsIn(sid) || [];
              return tabs.some((t) => t && t.kind === PANEL_KEY);
            }
          } catch { /* ignore */ }
          return false;
        };
        const flushTabIntent = () => {
          const sid = tabIntentSid;
          if (!sid) return true;
          if (tabConfirm(sid)) {
            dbgLog('tab-open ' + String(sid).slice(8, 16) + ' +' + (Date.now() - tabArmTs) + 'ms');
            tabIntentSid = null;
            return true;
          }
          try {
            if (sidebarRightSvc && typeof sidebarRightSvc.openTabIn === 'function') sidebarRightSvc.openTabIn(sid, PANEL_KEY);
          } catch { /* ignore */ }
          return false;
        };
        const clearTabRetry = () => { if (tabRetryTimer) { clearInterval(tabRetryTimer); tabRetryTimer = null; } };
        const armTabOpener = (sid) => {
          if (!sid) return;
          tabIntentSid = sid;
          tabArmTs = Date.now();
          flushTabIntent(); // 可能已采纳（回访：tab 在目标会话存档布局里/已开）
          clearTabRetry();
          let tries = 0;
          tabRetryTimer = setInterval(() => {
            tries += 1;
            if (flushTabIntent() || tries >= 25) clearTabRetry(); // ~3s 兜底窗口
          }, 120);
        };
        const ensureTreeTab = async (sid) => {
          // 快路：openNode 预取缓存命中（跳转前已知成员身份）→ 直接登记意图。
          if (TreeClientStore.selCache.has(sid)) { armTabOpener(sid); return; }
          try {
            // 树清单缓存收编进 TreeClientStore.treeCache（随 list-trees 刷新失效——
            // 一次性缓存会令新树永远不被识别 → 新树 tab 不自动补开）。
            if (!TreeClientStore.treeCache) {
              const v = await rpc('list-trees', {});
              TreeClientStore.treeCache = Array.isArray(v && v.trees) ? v.trees : [];
            }
            for (const t of TreeClientStore.treeCache) {
              try {
                const hit = await rpc('node-of-session', { workspace: t.workspace, sessionId: sid });
                if (hit) { armTabOpener(sid); return; }
              } catch { /* ignore */ }
            }
          } catch { /* ignore */ }
        };
        const watchSid = () => {
          // sid 检测用 getSession()（组合源：remote.session→sessions 服务 retained mainView 兜底）。
          // getRemoteSession() 在右栏 realm 恒 undefined，sid 检测一律经 getSession()：
          // 侧栏行切换的树 tab 补开意图（ensureTreeTab→armTabOpener）对侧栏发起的切换同样登记。
          const sid = sidOf(getSession());
          if (sid && sid !== lastSid) {
            lastSid = sid;
            void ensureTreeTab(sid);
          }
        };
        // 恒轮询。
        const ivSid = setInterval(watchSid, 1500);
        // 清理链：轮询 + 开 tab 意图的快速重试。
        try { if (typeof ctx.effect === 'function') ctx.effect(() => () => { clearInterval(ivSid); clearTabRetry(); }); } catch { /* ignore */ }
        watchSid();
        let navErrEl = null;
        function setNavError() {
          try {
            if (!navErrEl) {
              navErrEl = document.createElement('div');
              navErrEl.textContent = 'dsh-tree-session: uiWorkspace 未就绪——刷新页面后重试';
              navErrEl.style.cssText = 'position:fixed;bottom:8px;left:8px;z-index:9999;font-size:12px;color:var(--dsw-alias-state-error-primary, #e5534b);background:var(--dsw-alias-bg-layer-1, transparent);padding:4px 8px;border-radius:6px;';
              document.body.append(navErrEl);
              setTimeout(() => { try { navErrEl.remove(); } catch { /* ignore */ } navErrEl = null; }, 5000);
            }
          } catch { /* ignore */ }
        }

        // 诊断日志统一走 factory 作用域 setDiag（console+rpc 落盘；
        // apply 作用域引用解析到 factory 版）。
        // ① 右栏入口（dsh-context 同范式：sidebarRightTabs.register + pane.tab keyed slot）。
        // 右栏 tab 条出现「想法树」页签；pane 体 = 卡片流面板。
        try {
          if (typeof ctx.inject === 'function') {
            ctx.inject(['sidebarRightTabs', 'slots', 'sidebarRight'], (rctx) => {
              const a = [];
              try {
                sidebarRightSvc = rctx.sidebarRight || null;
                const svc = rctx.sidebarRightTabs || (ctx.get ? ctx.get('sidebarRightTabs') : undefined);
                setDiag('diag:inject hasSvc=' + !!(svc && typeof svc.register === 'function'));
                if (svc && typeof svc.register === 'function') {
                  const dispose = svc.register({
                    id: PANEL_KEY,
                    kind: PANEL_KEY,
                    title: () => PANEL_LABEL,
                    // 契约：title/description 必须是 thunk（GuideBody 调 entry.description?.()；
                    // 传字符串会让 guide 体抛错整栏空白——「开始 tab 空白」根因）。
                    guide: [{ id: PANEL_KEY, order: 30, title: () => PANEL_LABEL, description: () => '想法树卡片流：节点标题 + 连线层级 + 树操作', icon: TreeIcon }],
                  });
                  if (typeof dispose === 'function') a.push(dispose);
                  setDiag('diag:registered');
                  // 事件驱动开 tab：openTabs 清单在会话面板被采纳时发布（openTabIn 最早可用时刻）。
                  // 意图存在即随发布即开（120ms 重试只是兜底）；订阅随 inject 销毁清理。
                  try {
                    const inv = sidebarRightSvc && sidebarRightSvc.openTabs;
                    if (inv && typeof inv.subscribe === 'function') {
                      const un = inv.subscribe(() => { try { flushTabIntent(); } catch { /* ignore */ } });
                      a.push(() => { try { un(); } catch { /* ignore */ } });
                    }
                  } catch { /* ignore */ }
                  // 注册后自动 openTab 一次：右栏 tab 条直接出现「想法树」页签（入口可见）。
                  // openTab 要求有 mounted session；失败静默（guide 胶囊仍是入口）。
                  try {
                    const rsvc = rctx.sidebarRight || (ctx.get ? ctx.get('sidebarRight') : undefined);
                    if (rsvc && typeof rsvc.openTab === 'function') {
                      setTimeout(() => {
                        try { rsvc.openTab(PANEL_KEY); setDiag('diag:autoopen ok'); }
                        catch (e) { setDiag('diag:autoopen err ' + String((e && e.message) || e)); }
                      }, 800);
                    } else setDiag('diag:nor openTab svc');
                  } catch { /* ignore */ }
                }
                a.push(rctx.slots.inject('sidebar.right.pane.tab', () => rctx.slots.register({
                  name: 'sidebar.right.pane.tab',
                  key: PANEL_KEY,
                }, (slotProps) => h(TreeErrBoundary, null, h(TreePanel, { rpc, navigate, remoteSession, getSession: getSession, log: dbgLog, slotProps, archivedProbe })))));
                // tab chip 标题槽带图标：
                // FilesTitle 同范式——16px 图标组件 + 标题文本（chip 与浮面板头共用此槽）。
                a.push(rctx.slots.inject('sidebar.right.pane.tab.title', () => rctx.slots.register({
                  name: 'sidebar.right.pane.tab.title',
                  key: PANEL_KEY,
                }, () => h(TreeErrBoundary, null, h('span', {
                  // 不加粗：与文件 tab 同字重。
                  style: { display: 'inline-flex', alignItems: 'center', gap: 6 },
                }, h(TreeIcon), PANEL_LABEL)))));
              } catch (e) { setDiag('diag:err ' + String((e && e.message) || e)); dbgLog('RERR ' + String((e && e.message) || e)); /* 右栏服务缺失 → 静默跳过 */ }
              return () => { for (const d of a) { try { d?.(); } catch { /* ignore */ } } };
            });
          }
        } catch { /* inject 不可用 */ }

        // ② 主面板保留为回退入口（右栏不可用时仍可从 main slot 打开；shell 派发 selectPanel）。
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_KEY,
        }, () => h(TreePanel, { rpc, navigate, remoteSession, getSession: getSession, log: dbgLog, archivedProbe })));



        // ⑤ 旁问：
        // btw 式气泡栈（input.dock order -40）+ 右键菜单（contextmenu keyed）+ 胶囊次级动作
        // （selection-actions）。TreeErrBoundary 包裹。terms fence chip 条是无补丁模式的
        // 呈现面——fence hoc 注册无条件（patched 模式生成侧无指令则层闲置）。
        // @@term@@ 标记委托点击=旁问（host 补丁把 @@term@@ 转成 link 节点 href=#dsh-term:…；捕获阶段拦截）。
        try {
          if (typeof ctx.effect === 'function') {
            ctx.effect(() => {
              const onClick = (ev) => {
                try {
                  const t = ev.target;
                  const el = t && (t.nodeType === 3 ? t.parentElement : t);
                  const a = el && typeof el.closest === 'function' ? el.closest('a[href^="https://dsh-term.local/t/"]') : null;
                  if (!a) return;
                  ev.preventDefault();
                  ev.stopPropagation();
                  let term = '';
                  try { term = decodeURIComponent(String(a.getAttribute('href') || '').slice('https://dsh-term.local/t/'.length)); } catch { term = ''; }
                  if (!term) return;
                  try { document.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
                  void sideAskRunner(term, 'term');
                } catch { /* ignore */ }
              };
              document.addEventListener('click', onClick, true);
              return () => document.removeEventListener('click', onClick, true);
            });
          }
        } catch { /* ignore */ }
        // 每注册独立 try/catch + 诊断——共用一个 try 时 interactions 注册抛错
        // 会带走后面胶囊/右键/chip/dock 全部注册。
        const diagReg = (name, fn) => {
          try { fn(); } catch (e) { setDiag('sideask reg ' + name + ' err ' + String((e && e.message) || e)); }
        };
        diagReg('interactions', () => {
          const reg = (u) => {
            if (u && u.interactions && typeof u.interactions.register === 'function') {
              u.interactions.register({
                id: 'tree-sideask-menu',
                onInteraction(request) {
                  if (!request || request.trigger !== 'contextmenu') return;
                  if (typeof request.readText !== 'function' || request.readText() === null) return;
                  // 树成员门控下放组件内异步判定（同步准入只认手势形态；非树会话菜单项 disabled + 点击兜底拒绝）。
                  if (typeof request.preventDefault === 'function') request.preventDefault();
                  if (typeof request.open === 'function') request.open();
                },
              });
              return true;
            }
            return false;
          };
          const uc = (typeof ctx.get === 'function' ? ctx.get('uiConversation') : undefined) || ctx.uiConversation;
          if (reg(uc)) return;
          // uiConversation 服务可能晚于本插件 apply 挂载：inject 兜底补注册（右键菜单消费者不能一次性赌早）。
          setDiag('sideask: uiConversation late-inject');
          if (typeof ctx.inject === 'function') {
            ctx.inject(['uiConversation'], (rctx) => {
              reg(rctx.uiConversation || (rctx.get && rctx.get('uiConversation')));
            });
          }
        });
        diagReg('menu', () => ctx.slots.inject('conversation.chat.text-interaction', () => ctx.slots.register({
          name: 'conversation.chat.text-interaction',
          key: 'tree-sideask',
          order: 20,
        }, (props) => h(TreeErrBoundary, null, h(TreeSideAskMenu, props || {})))));
        diagReg('pill', () => ctx.slots.inject('conversation.chat.selection-actions', () => ctx.slots.register({
          name: 'conversation.chat.selection-actions',
          id: 'tree-sideask-pill',
          order: 120,
        }, (props) => h(TreeErrBoundary, null, h(TreeSideAskPillAction, props || {})))));

        // ```terms fence → 「重点词」chip 条（streaming 回退源码块；
        // chip 点击=sideAskRunner term kind，与右键/胶囊同临时发散卡管线）。
        diagReg('fence', () => ctx.slots.inject('conversation.chat.markdown.fence', () => ctx.slots.register({
          name: 'conversation.chat.markdown.fence',
          id: 'tree-terms',
          key: 'terms',
          order: 10,
        }, (props) => h(TreeErrBoundary, null, h(TreeTermsFence, props || {})))));

        diagReg('dock', () => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'tree-sideask',
          order: -40,
        }, () => h(TreeErrBoundary, null, h(SideAskDock, { store: sideAskStore, rpc, onToast: sideAskToast, getSession, navigate })))));

        // 管理出口并入 SideAskDock 单注册（同名 conversation.input.dock 二次
        // register 槽位 occupant 冲突=双注册都不挂载；管理条与气泡栈共享一注册）。

        // 行级标记轮询：list-trees → 树根行集合；tree-thinking → 呼吸集合；2s 注入侧栏行。
        // DOM/style/fiber 访问经 dshAdapter（probe+优雅降级；能力缺失静默无标记，不中断）。
        try {
          const styleEl = dshAdapter.injectRowIconCss();
          const poll = setInterval(async () => {
            try {
              const [trees, think] = await Promise.all([rpc('list-trees', {}), rpc('tree-thinking', {})]);
              const ids = new Set(((trees && trees.trees) || []).map((t) => t.treeId));
              dshAdapter.applyRowMarkers(ids, new Set((think && think.thinking) || []));
              // rev 观测通道——行标记轮询的 list-trees 结果记入各树 rev
              //（TreeClientStore 观测通道；面板 2s rev 探测的条件重拉数据源，零新增 rpc）。
              TreeClientStore.observeTreeRevs((trees && trees.trees) || []);
            } catch { /* rpc 未就绪下轮重试 */ }
          }, 2000);
          const stopRow = () => { clearInterval(poll); try { if (styleEl) styleEl.remove(); } catch { /* ignore */ } };
          if (typeof ctx.effect === 'function') ctx.effect(() => stopRow);
        } catch { /* DOM 不可用降级静默 */ }

        // ④ 设置对话框原生入口（认知画像）：settings.section slot 自定义组件。
        // scope 取 settingsScope.bind({namespace})；缺则轮询 configForms.get(NS)（meow-memory 同范式）。
        // namespace = 配置所在行的 entry id（'tree-session'——root 级可寻址
        // 组合项；host write/describe 按 entry id 匹配，预设栈嵌套行 'tree-tools'
        // 永不命中=快照读空+保存被拒）；slot id 用插件名保持 client 侧身份独立。
        try {
          const NS_SLOT = 'dsh-tree-session';
          const NS_SCOPE = 'tree-session';
          let scope = null;
          try {
            const svc = ctx.get && ctx.get('settingsScope');
            if (svc && typeof svc.bind === 'function') scope = svc.bind({ namespace: NS_SCOPE });
          } catch { /* ignore */ }
          const mount = (sc) => {
            ctx.slots.register({
              name: 'settings.section',
              id: NS_SLOT,
              order: 36,
              label: () => '想法树', // 插件全设置归想法树入口（认知画像+旁问强度+插件设置）
              inject: () => ({ scope: sc }),
            }, (p) => h(TreeSettingsSection, p));
          };
          if (scope) {
            ctx.slots.inject('settings.section', () => mount(scope));
          } else {
            let attempts = 0;
            const iv = setInterval(() => {
              attempts += 1;
              let forms = null;
              try { forms = ctx.get && ctx.get('configForms'); } catch { /* ignore */ }
              if (forms && typeof forms.get === 'function') {
                try {
                  const sc = forms.get(NS_SCOPE);
                  if (sc && typeof sc.getSnapshot === 'function') {
                    clearInterval(iv);
                    ctx.slots.inject('settings.section', () => mount(sc));
                  }
                } catch { /* ignore */ }
              }
              if (attempts >= 75) clearInterval(iv);
            }, 400);
            try { if (typeof ctx.effect === 'function') ctx.effect(() => () => clearInterval(iv)); } catch { /* ignore */ }
          }
        } catch { /* settings 面不可用 → 静默跳过（认知画像仍走 patch config） */ }

        // ④b 设置导航入口图标：settings.section.icon 是独立 slot（id 与
        // settings.section 同），返回自定义图标组件；不注册则 DSH 画默认齿轮。机制参照
        // @michengai/dsh-archive-manager 的 mountSettingsSectionIcon（归档会话/思考链翻译同款）。
        try {
          const mountSettingsIcon = () => {
            ctx.slots.register({ name: 'settings.section.icon', id: 'dsh-tree-session', order: 36 }, () => h(TreeIcon));
          };
          ctx.slots.inject('settings.section.icon', () => mountSettingsIcon());
        } catch { /* icon slot 不可用 → 静默（回落默认齿轮） */ }

        // ③ 样式注入（renamed prefix，theme 友好）
        const style = document.createElement('style');
        style.dataset.plugin = 'dsh-tree-session';
        style.textContent = CSS;
        document.head.append(style);
        try {
          if (typeof ctx.effect === 'function') {
            ctx.effect(() => () => { try { style.remove(); } catch { /* ignore */ } });
          }
        } catch { /* ignore */ }
        // window.__dshTreeSession 保留为静态版本信息对象（诊断走 setDiag/文件日志通道）。
        try {
          window.__dshTreeSession = { version: VERSION, panelKey: PANEL_KEY };
        } catch { /* ignore */ }
      },
  };
}
