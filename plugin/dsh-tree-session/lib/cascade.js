// dsh-tree-session · 级联删除扫（根 session 删除=树删除，直接级联无
// 确认——现有树对话用户判不重要可删）。DSH 无「session 被删」事件钩子
//（删除=文件+登记消失，不广播）→ 被动扫：apply 周期 + 30s 定时器。归档不在此扫
//（树归档=纯推导：client 读 workspace 快照 archivedSessionIds，见 client/src/components/tree-panel.js）。

// 级联扫安全化——若每 tick 对每棵树只做一次 sessionFileExists、找不到就直接
// removeTree（rmSync 整目录）、无宽限期无二次确认，则新树在根会话日志首次落盘前 / DSH_HOME 非默认 / 目录扫描失败时
// 都会命中「文件不存在」→ 30s 后整棵树被误删。故：
//   ① 连续 ≥ MISSING_CONFIRM_TICKS 个 tick 确认根文件缺失才处理（单次缺失不删）；
//   ② 树目录 mtime 距今 > TREE_MTIME_GRACE_MS（默认 10 分钟）才处理（新树日志未落盘的
//      暂时态不删——树目录持续有写入=mtime 新）；
//   ③ 处理=把树目录移入 <workspace>/.dsh-trees-trash/<ts>-<treeId>/（trash 在 .dsh-trees
//      之外——listTreesInWorkspace/scanOrphans 只扫 .dsh-trees 下目录，放里面会被当孤树；
//      trash 为兄弟目录天然不被扫到）+ 绑定会话统一处置（disposeSessions）+ diagLog。
//   ④ 路径走 session-log-store（DSH_HOME 优先）。
import fs from 'node:fs';
import path from 'node:path';
import { disposeSessions } from './session-disposer.js';
import { diagLog } from './diag.js';
import { sessionFileExists } from './session-log-store.js';

const GLOBAL_DIR = '_global'; // 同 prune/listTreesInWorkspace 纪律：全局产物目录不是树
export const TRASH_ROOT = '.dsh-trees-trash'; // 级联删除的树移入此目录（.dsh-trees 的兄弟，不被树扫描命中）
const MISSING_CONFIRM_TICKS = 2; // 连续 ≥2 个 tick 确认缺失才处理
const TREE_MTIME_GRACE_MS = 10 * 60 * 1000; // 树目录 mtime 距今 >10 分钟才处理

export { sessionFileExists };

/**
 * 创建有状态级联扫（跨 tick 确认计数）。
 * @param opts.store/ctx/logger - 同 sweepCascade 旧签名。
 * @param opts.sessionsRoot - 会话根覆盖（测试注入；缺省 DSH_HOME 感知）。
 * @param opts.now - 时钟注入（测试假时钟；缺省 Date.now）。
 * @returns {sweep({workspaces}) → removed, missState}
 */
export function createCascadeSweep({ store, ctx, logger, sessionsRoot, now = () => Date.now() } = {}) {
  const missState = new Map(); // `${workspace}|${treeId}` → {count, firstMissAt}

  async function sweep({ workspaces }) {
    let removed = 0;
    for (const w of workspaces || []) {
      const treesRoot = path.join(w.workspace, '.dsh-trees');
      let names = [];
      try { names = fs.readdirSync(treesRoot); } catch { continue; }
      for (const treeId of names) {
        if (treeId === GLOBAL_DIR) continue; // 全局产物目录不是树
        if (treeId === TRASH_ROOT) continue; // 防御：trash 目录不是树
        const dir = path.join(treesRoot, treeId);
        try { if (!fs.statSync(dir).isDirectory()) continue; } catch { continue; }
        const key = `${w.workspace}|${treeId}`;
        // treeId=根 session id；根在=树活 → 清确认计数
        if (sessionFileExists(treeId, sessionsRoot)) { missState.delete(key); continue; }
        // ①：根文件缺失——不立即删，连续 tick 确认
        let st = missState.get(key);
        if (!st) { missState.set(key, { count: 1, firstMissAt: now() }); continue; }
        st.count += 1;
        if (st.count < MISSING_CONFIRM_TICKS) continue; // 单次/双次缺失不足以判定
        // ②：树目录 mtime 宽限——距今 ≤ 阈值=可能是新树日志未落盘的暂时态，继续确认不删
        let dirMtime = 0;
        try { dirMtime = fs.statSync(dir).mtimeMs; } catch { dirMtime = 0; }
        if (dirMtime > 0 && now() - dirMtime < TREE_MTIME_GRACE_MS) continue;
        // ③：确认删除——移入 trash（.dsh-trees 之外）+ 统一处置绑定会话 + diagLog
        const tree = (() => { try { return store.loadTree(w.workspace, treeId); } catch { return null; } })();
        const sids = [];
        if (tree) for (const n of Object.values(tree.nodes || {})) if (n && n.sessionId && n.sessionId !== treeId) sids.push(n.sessionId);
        const trashRoot = path.join(w.workspace, TRASH_ROOT);
        const trashDir = path.join(trashRoot, `${now()}-${treeId}`);
        try {
          fs.mkdirSync(trashRoot, { recursive: true });
          fs.renameSync(dir, trashDir);
        } catch (e) {
          diagLog('cascade', `trash 移动失败（保留树目录，下轮重试）${treeId.slice(8, 16)}：${String((e && e.message) || e)}`);
          continue;
        }
        // 绑定会话统一处置序列（cancel 先行——根已删但子会话可能仍有在途回合）。
        try { await disposeSessions(ctx, { workspace: w.workspace, sids, logger, store }); } catch { /* 兜底 */ }
        removed += 1;
        missState.delete(key);
        diagLog('cascade', `根 session 缺失（连续 ${st.count} tick 确认 + mtime 宽限）→ 移入 trash ${treeId.slice(8, 16)}（绑定会话 ${sids.length}）`);
      }
    }
    return removed;
  }

  return { sweep, missState };
}