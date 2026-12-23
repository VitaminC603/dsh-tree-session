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