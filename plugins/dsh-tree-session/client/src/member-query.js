// src/member-query.js — 成员查询合并 coalescer。
// 纯工厂；单测 test/client-memberq.test.mjs 直接 import 本模块。


    // [MEMBERQ-BEGIN]
    // 成员查询合并：dock 预热 / 面板反查 / 胶囊挂载
    // 可能对同一会话并发发 tree-of-session——不合并则每路各一条 rpc（host 逐工作区全扫）放大延迟。
    // 同 sid 在途共享一条 rpc；settle 后移除条目（只合并并发、不缓存结果——成员变化走
    // invalidate 通道；命中写 memberMemo 由 fetchFn 负责，见 factory 作用域 memberQuery）。
    function createMemberQueryCoalescer(fetchFn) {
      const inflight = new Map();
      return {
        inflight, // 单测暴露（test/client-memberq.test.mjs 断言 settle 后清空）
        query(sid) {
          if (!sid) return Promise.resolve(null);
          const hit = inflight.get(sid);
          if (hit) return hit;
          const p = Promise.resolve().then(() => fetchFn(sid)).finally(() => {
            if (inflight.get(sid) === p) inflight.delete(sid);
          });
          inflight.set(sid, p);
          return p;
        },
      };
    }
    // [MEMBERQ-END]
export { createMemberQueryCoalescer };
