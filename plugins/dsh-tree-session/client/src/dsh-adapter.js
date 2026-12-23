// src/dsh-adapter.js — DSH 内部实现访问收口。
// seedTreeTabLayout（localStorage 预写）+ 侧栏行标记（DOM/fiber）+ dshAdapter（probe+优雅降级）。
// 本批原样搬移不重构逻辑（红线：DOM/localStorage/fiber 访问零行为变更）。

import { TREE_ICON_INNER } from './icons.js';
import { SEED_PERSIST_PREFIX, buildTreeTabSeed, seedLooksValid } from './seed.js';
import { PANEL_KEY, PANEL_LABEL } from './constants.js';

    // 首访布局预写入口：仅当目标会话没有任何右栏布局键时写入（绝不动已有布局）；
    // 任何异常（存储不可用/键已存在/格式校验不过）静默放弃，回退事件驱动 openTabIn 路。
    function seedTreeTabLayout(sid) {
      try {
        if (typeof localStorage === 'undefined' || typeof sid !== 'string' || !sid) return false;
        const key = SEED_PERSIST_PREFIX + sid;
        if (localStorage.getItem(key) !== null) return false;
        const seed = buildTreeTabSeed(PANEL_KEY, PANEL_LABEL);
        if (!seedLooksValid(seed)) return false;
        localStorage.setItem(key, JSON.stringify({ bySession: { [sid]: seed } }));
        return true;
      } catch { return false; }
    }
    // ===== 行级标记（侧栏行 DOM 注入+注入 CSS；
    // 选择器/fiber 读取 meow readSessionId 同族；注入失败降级静默，不影响主功能。
    // 树根 session 行=静态树环图标；树任一成员思考中=呼吸态（tree-thinking rpc 数据源）。）=====
    const TREE_ROW_SEL = 'div[role="treeitem"][class*="_sessionRow"]';
    const TREE_ICON_ATTR = 'data-dsh-tree-row';
    const TREE_THINK_ATTR = 'data-dsh-tree-thinking';
    // 行标记=图标同源几何（TREE_ICON_INNER）；图标盒 14px（10px 糊，DSH 行图标盒惯例）。
    const TREE_GLYPH_SVG = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">${TREE_ICON_INNER}</svg>`;
    // 行标记颜色走 label-primary（深色主题近白；浅色主题近黑，白底可见）。
    const TREE_ICON_CSS = `span[${TREE_ICON_ATTR}] { display: inline-flex; flex: none; align-items: center; justify-content: center; width: 14px; height: 14px; margin-right: 3px; color: var(--dsw-alias-label-primary, #ffffff); }
span[${TREE_ICON_ATTR}][${TREE_THINK_ATTR}] { animation: dsh-tree-row-breathe 2.4s ease-in-out infinite; }
@keyframes dsh-tree-row-breathe { 0%, 100% { opacity: 0.4; } 50% { opacity: 1; } }`;
    function treeRowSessionId(row) {
      let fiber = null;
      for (const key of Object.keys(row)) { if (/^__reactFiber\$/.test(key)) { fiber = row[key]; break; } }
      let cur = fiber;
      for (let d = 0; d < 8 && cur != null; d++) { if (typeof cur.key === 'string' && cur.key) return cur.key; cur = cur.return; }
      return null;
    }
    function applyTreeRowMarkers(treeIds, thinkingSet) {
      let rows = [];
      try { rows = document.querySelectorAll(TREE_ROW_SEL); } catch { return; }
      for (const row of rows) {
        const sid = treeRowSessionId(row);
        const slot = row.querySelector('[class$="_slot"]');
        if (!slot) continue;
        const isTree = !!(sid && treeIds.has(sid));
        let cur = slot.querySelector(`span[${TREE_ICON_ATTR}]`);
        if (!isTree) { if (cur) cur.remove(); continue; }
        if (!cur) {
          cur = document.createElement('span');
          cur.setAttribute(TREE_ICON_ATTR, 'true');
          cur.setAttribute('aria-hidden', 'true');
          cur.innerHTML = TREE_GLYPH_SVG;
          slot.prepend(cur);
        } else if (cur.innerHTML !== TREE_GLYPH_SVG) {
          // 图标换版后已注入 span 不重建 innerHTML=旧墨迹残留（用户截图实证老环点标记）：轮询周期比对刷新。
          cur.innerHTML = TREE_GLYPH_SVG;
        }
        if (thinkingSet.has(sid)) cur.setAttribute(TREE_THINK_ATTR, 'true');
        else cur.removeAttribute(TREE_THINK_ATTR);
      }
    }
    // ===== /：dshAdapter——DSH 内部实现访问收口 =====
    // 产品逻辑若直接摸 DSH 内部（seedTreeTabLayout 写 localStorage 内部布局键、
    // applyTreeRowMarkers 读 DOM 类名 + React fiber、style 注入），DSH 升级改类名/结构即静默半坏。
    // 收口：每个能力一个 probe() + 优雅降级；产品逻辑只调 dshAdapter.*，能力缺失静默降级（不中断主链路）。
    // Phase 3将本节抽为独立 dsh-adapter 模块（每能力 probe + 版本记录 + 用户可见「能力缺失」提示）。
    const dshAdapter = {
      // 能力探测（各自独立求值；失败=该能力缺失，对应入口降级 no-op）。
      hasLocalStorage() {
        try { return typeof localStorage !== 'undefined' && !!localStorage; } catch { return false; }
      },
      hasDocument() {
        try { return typeof document !== 'undefined' && !!document; } catch { return false; }
      },
      // 右栏 tab 布局预写（localStorage 内部键）。存储不可用/键已存在 → false（回退事件驱动 openTabIn 路）。
      seedTabLayout(sid) {
        if (!this.hasLocalStorage()) return false;
        try { return seedTreeTabLayout(sid); } catch { return false; }
      },
      // 侧栏行标记样式注入（head <style>）。DOM 不可用 → null（降级：无行标记，不中断）。
      injectRowIconCss() {
        if (!this.hasDocument()) return null;
        try {
          const styleEl = document.createElement('style');
          styleEl.setAttribute('data-dsh-tree-row-icon', 'true');
          styleEl.textContent = TREE_ICON_CSS;
          document.head.appendChild(styleEl);
          return styleEl;
        } catch { return null; }
      },
      // 侧栏行标记应用（DOM + React fiber）。类名/结构缺失 → 静默跳过（无标记，不中断轮询）。
      applyRowMarkers(treeIds, thinkingSet) {
        if (!this.hasDocument()) return;
        try { applyTreeRowMarkers(treeIds, thinkingSet); } catch { /* 能力缺失 → 降级静默 */ }
      },
    };
export { seedTreeTabLayout, applyTreeRowMarkers, dshAdapter };
