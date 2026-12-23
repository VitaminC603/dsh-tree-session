// src/env.js — factory 作用域共享面。
// sideAskEnv=apply 局部变量桥（rpc/getSession/showToast 回填）；setDiag=诊断通道（console+rpc 落盘）；
// sidFrom=会话 id 多形态解析；treeRefreshSubs/requestTreeRefresh=树刷新广播；sideAskToast=toast 出口。


    // 会话 id 多形态解析：function/getSnapshot/current 包裹/sessionId/session.header.id/id/字符串。
    // setDiag 回 factory 作用域（语义：console + rpc('diag') host 落盘 tree-diag.log）；factory 作用域组件
    //（dock/bubble/边界子树）引用 apply 作用域 setDiag 即 ReferenceError（dock effect throw 被
    // TreeErrBoundary 接住冒泡）——诊断函数必须 factory 作用域。
    function setDiag(text) {
      try { console.debug('[dsh-tree-session]', text); } catch { /* ignore */ }
      try {
        const rpc = sideAskEnv.rpc;
        if (typeof rpc === 'function') rpc('diag', { text: '[dsh-tree-session] ' + String(text) }).catch(() => { /* ignore */ });
      } catch { /* ignore */ }
    }

    function sidFrom(rs) {
      if (typeof rs === 'function') { try { rs = rs(); } catch { return null; } }
      if (rs && typeof rs.getSnapshot === 'function') { try { rs = rs.getSnapshot(); } catch { return null; } }
      if (rs && typeof rs === 'object' && rs.current) rs = rs.current;
      if (rs && typeof rs === 'object') {
        if (typeof rs.sessionId === 'string') return rs.sessionId;
        if (rs.session && rs.session.header && typeof rs.session.header.id === 'string') return rs.session.header.id;
        if (typeof rs.id === 'string') return rs.id;
      }
      if (typeof rs === 'string') return rs;
      return null;
    }
    // apply(ctx) 局部变量桥：rpc/getSession/showToast 全是 apply 方法局部变量，
    // factory 作用域的共享 helper 作用域链看不到它们（typeof 守卫静默 undefined → 旁问全链静默死：
    // 胶囊门恒 false、runner rpc ReferenceError、catch 里 showToast 再抛）。apply 定义后回填 env。
    const sideAskEnv = { rpc: null, getSession: null, showToast: null };
    //  树刷新广播：旁问变更（建卡/升格/关窗）不改 sel，TreePanel 不自重载 →
    // 变更后广播订阅者重载 structure。
    const treeRefreshSubs = new Set();
    const requestTreeRefresh = () => { for (const fn of treeRefreshSubs) { try { fn(); } catch { /* ignore */ } } };
    const sideAskToast = (text) => { try { const st = sideAskEnv.showToast; if (typeof st === 'function') st(text); } catch { /* ignore */ } };
export { setDiag, sidFrom, sideAskEnv, treeRefreshSubs, requestTreeRefresh, sideAskToast };
