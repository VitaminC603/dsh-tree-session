// dsh-tree-session · 树级作业队列

// 背景：项目记忆有两个并发写者（auto-context 链 vs 蒸馏），无共享锁——auto-context 的
// chains 只串行化同一 runTree；distill.runDistillation（tree_digest 工具与面板 run-digest）
// 直接调 updateProjectMemory，不在该链上。两者都「读 current → await LLM → 覆盖写 + 写游标」：
// 后完成者用旧 current 覆盖前者 → 增量永久丢失或重复计费。

// 修正：所有树级 LLM 作业进同一队列：
//   - per-tree key 串行（同树作业一个接一个，杜绝同树并发覆盖写）；
//   - 全局并发上限 MAX_CONCURRENT=2（跨树限流，防 LLM 风暴）；
//   - 每作业一个 AbortController，signal 透传 runAnalyst（dispose/取消时中断在途 LLM）；
//   - 插件 dispose 时 abort 全部在途作业（队列标记 disposed，出队作业跳过）。

// 所有权：队列实例由插件入口（index.js apply / tools-plugin.js apply）创建并持有，
// 经 opts 注入 registerAutoContext / registerTreeApi——不做模块级单例（
// 模块级状态随插件实例生命周期）。

// 补充现实：双入口下队列**无法**跨入口串行（root 入口
// 队列管不到 tools 入口的 tree_digest 内联执行）。同树记忆写入的串行化已下沉到
// updateProjectMemory/updateTreeMemory 自身的 per-treeKey 互斥链（project-memory.js/
// tree-memory.js 锁内聚）——本队列只承担「同入口内作业排队 + 全局并发上限 + dispose
// abort」职责，正确性不依赖它。

export const MAX_CONCURRENT = 2;

export function createTreeJobQueue({ logger, onJobResult } = {}) {
  const chainByTree = new Map(); // treeKey → Promise（per-tree 串行链）
  const controllers = new Set(); // 在途 AbortController（dispose 时 abort）
  // 单树中止支撑——treeKey → 在途 controller 集 +
  // abortTree 标记集（排队作业出队时拒绝）。abortTree = abort 在途 + 标记拒绝出队
  // （no-op 占位会有被误用风险：调用方以为中止了）。
  const controllersByTree = new Map();
  const abortedTrees = new Set();
  let active = 0;
  const gate = []; // 全局并发闸等待者
  let disposed = false;

  function acquireSlot() {
    // resolve(true)=持有槽位；resolve(false)=dispose 唤醒（未持有，跳过作业且不释放）
    if (active < MAX_CONCURRENT) { active += 1; return Promise.resolve(true); }
    return new Promise((resolve) => gate.push(resolve));
  }
  function releaseSlot() {
    const next = gate.shift();
    if (next) next(true); // 槽位直接移交等待者（active 不变）
    else active -= 1;
  }

  /**
   * 入队一个树级作业。
   * @param treeKey - 树键（如 `${workspace}|${treeId}`）；同键串行。
   * @param jobFn - (signal) => Promise；signal 透传 runAnalyst 取消在途 LLM。
   * @returns Promise<jobResult|{skipped:'disposed'}>
   */
  function enqueue(treeKey, jobFn) {
    if (disposed) return Promise.resolve({ skipped: 'disposed' });
    // abortTree 标记中的树——新作业直接拒绝出队。
    if (abortedTrees.has(treeKey)) return Promise.resolve({ skipped: 'aborted' });
    const prev = chainByTree.get(treeKey) || Promise.resolve();
    const next = prev
      .catch(() => { /* 前序作业失败不阻断本树后续作业 */ })
      .then(async () => {
        if (disposed) return { skipped: 'disposed' };
        // 排队作业出队时再查一次标记（abortTree 可能发生在排队期间）。
        if (abortedTrees.has(treeKey)) return { skipped: 'aborted' };
        const controller = new AbortController();
        controllers.add(controller);
        if (!controllersByTree.has(treeKey)) controllersByTree.set(treeKey, new Set());
        controllersByTree.get(treeKey).add(controller);
        const acquired = await acquireSlot();
        if (!acquired || disposed || controller.signal.aborted) {
          controllers.delete(controller);
          controllersByTree.get(treeKey)?.delete(controller);
          return { skipped: controller.signal.aborted ? 'aborted' : 'disposed' };
        }
        try {
          const result = await jobFn(controller.signal);
          if (onJobResult) { try { onJobResult(treeKey, result); } catch { /* ignore */ } }
          return result;
        } finally {
          controllers.delete(controller);
          controllersByTree.get(treeKey)?.delete(controller);
          releaseSlot();
        }
      });
    chainByTree.set(treeKey, next);
    // 清理链：成功/失败都摘链（.then(cleanup, cleanup) 不派生新拒绝——.finally 会派生
    // 一个无人处理的 rejection 触发 unhandledRejection）。原始 next 的拒绝由调用方处理。
    // 链尾同步清 per-tree 索引与中止标记——标记只约束当前链代，链排空后
    // 同 treeKey 新作业正常入队（abortTree 不是永久封禁）。
    const cleanup = () => {
      if (chainByTree.get(treeKey) === next) {
        chainByTree.delete(treeKey);
        controllersByTree.delete(treeKey);
        abortedTrees.delete(treeKey);
      }
    };
    next.then(cleanup, cleanup);
    return next;
  }

  /**
   * 中止某树作业（实现，不再是 no-op 占位）：
   * ① abort 该树在途作业的 AbortController（signal 透传 runAnalyst，作业内可感知中断）；
   * ② 标记 treeKey——排队作业出队时拒绝（{skipped:'aborted'}）、新作业直接拒绝入队。
   * 标记随该树链排空自动清除（cleanup），后续新作业不受影响。
   */
  function abortTree(treeKey) {
    if (disposed || typeof treeKey !== 'string' || !treeKey) return;
    abortedTrees.add(treeKey);
    const set = controllersByTree.get(treeKey);
    if (set) {
      for (const c of set) { try { c.abort(); } catch { /* ignore */ } }
      set.clear();
    }
  }

  /** 插件 dispose：标记 disposed + abort 全部在途作业 + 唤醒闸等待者（未持有槽位）。 */
  function dispose() {
    disposed = true;
    for (const c of controllers) { try { c.abort(); } catch { /* ignore */ } }
    controllers.clear();
    controllersByTree.clear();
    abortedTrees.clear();
    chainByTree.clear();
    while (gate.length) { const w = gate.shift(); try { w(false); } catch { /* ignore */ } }
  }

  return {
    enqueue,
    abortTree,
    dispose,
    get disposed() { return disposed; },
    get activeCount() { return active; },
    get pendingCount() { return chainByTree.size; },
  };
}
