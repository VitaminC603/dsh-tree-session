// src/rpc.js — RPC 双解包调用器。


    // ===== RPC（双解包：外层恒 ok:true，value 为内层 reply）=====
    function makeRpcCaller(connection) {
      return async function callRpc(endpoint, payload) {
        if (!connection || !connection.rpc || typeof connection.rpc.call !== 'function') {
          throw new Error('connection.rpc 不可用——插件更新后可能需要重启 DSH 或刷新页面');
        }
        const outer = await connection.rpc.call('/api', 'tree-session/' + endpoint, payload || {});
        if (!outer || outer.ok !== true) {
          const e = (outer && outer.error) || {};
          throw new Error(e.message || ('RPC 传输失败：' + (e.code || 'unknown')));
        }
        const reply = outer.value;
        if (!reply || reply.ok !== true) throw new Error((reply && reply.error) || 'RPC 调用失败');
        return reply.value;
      };
    }
export { makeRpcCaller };
