// src/styles.js — 注入 CSS 字符串。


    const CSS = [
      // ===== 浅色主题适配=====
      // 主题判据（DSH design-platform.css）：深色=body[data-ds-dark-theme]，浅色=body 无该属性。
      // 画布 SVG 的环/连线/Σ/光晕原为深色专属硬编码（近白 rgba(236,236,249,*)、白填充 #f4f6fa）；
      // 统一改走本组变量：ink-* = DSH label-primary 的透明度阶梯（深色近白 / 浅色近黑）；
      // accent = 业务蓝 token（浅色 #4176e6 / 深色 rgb(86,134,254)）；favorite 浅色压暗一档保白底可见。
      'body {',
      '  --dsh-tree-ink-35: color-mix(in srgb, var(--dsw-alias-label-primary) 35%, transparent);',
      '  --dsh-tree-ink-40: color-mix(in srgb, var(--dsw-alias-label-primary) 40%, transparent);',
      '  --dsh-tree-ink-50: color-mix(in srgb, var(--dsw-alias-label-primary) 50%, transparent);',
      '  --dsh-tree-ink-55: color-mix(in srgb, var(--dsw-alias-label-primary) 55%, transparent);',
      '  --dsh-tree-ink-75: color-mix(in srgb, var(--dsw-alias-label-primary) 75%, transparent);',
      '  --dsh-tree-ink-80: color-mix(in srgb, var(--dsw-alias-label-primary) 80%, transparent);',
      '  --dsh-tree-ink-90: color-mix(in srgb, var(--dsw-alias-label-primary) 90%, transparent);',
      '  --dsh-tree-accent: var(--dsw-alias-state-business-primary, rgb(65,118,230));',
      '  --dsh-tree-accent-55: color-mix(in srgb, var(--dsh-tree-accent) 55%, transparent);',
      '  --dsh-tree-accent-70: color-mix(in srgb, var(--dsh-tree-accent) 70%, transparent);',
      '  --dsh-tree-accent-85: color-mix(in srgb, var(--dsh-tree-accent) 85%, transparent);',
      '  --dsh-tree-favorite: #ca8a04;',
      '  --dsh-tree-fav-60: color-mix(in srgb, var(--dsh-tree-favorite) 60%, transparent);',
      '}',
      'body[data-ds-dark-theme] { --dsh-tree-favorite: #eab308; }',
      // 画布版：panel 不滚、画布自滚；顶部按钮（head/opbar）样式照旧不改
      // box-sizing:border-box 防 panel 的 padding 把 border-box 撑出宿主内容盒→宿主层出幻影滚动条
      '.dsh-tree-panel { position: relative; display: flex; flex-direction: column; height: 100%; box-sizing: border-box; overflow: hidden; padding: 8px 10px; font-size: 13px; color: inherit; }',
      // 悬浮层：顶部控件/消息行 absolute 悬浮于画布上不占高度；
      // 列 pointer-events none 放行空白、子元素恢复 auto（命中区与旧流式布局同带）。
      // 控件带渐变遮挡：
      // 悬浮列自带满宽底色（= 面板底 --dsw-alias-bg-base，像素采样与面板一致：深 21,21,23 / 浅 255,255,255），
      // 内容底以下留 24px 透明padding 做渐隐带：::before 底色自 calc(100% - 24px) 处起 24px 渐隐到 transparent
      // → 节点/连线从控件后经过时先被控件带盖住、再平滑淡入；画布仍是全高 absolute、不占布局高度。
      // :before 设 pointer-events:auto：被控件带完全遮住的节点不再「看不见却点得到」（列本身仍 none，子元素 auto）。
      '.dsh-tree-overlay { position: absolute; top: 0; left: 0; right: 0; z-index: 20; pointer-events: none; padding: 8px 10px 24px; }',
      '.dsh-tree-overlay::before { content: ""; position: absolute; inset: 0; z-index: -1; pointer-events: auto; background: linear-gradient(to bottom, var(--dsw-alias-bg-base) calc(100% - 24px), transparent 100%); }',
      '.dsh-tree-overlay > * { pointer-events: auto; }',
      '.dsh-tree-head { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding: 4px 0 8px; }',
      '.dsh-tree-title { font-weight: 600; font-size: 14px; }',
      '.dsh-tree-meta { font-size: 11px; opacity: 0.65; }',
      '.dsh-tree-msg { font-size: 12px; padding: 2px 0 6px; }',
      '.dsh-tree-msg-err { color: var(--dsw-alias-state-error-primary, #e5534b); }',
      '.dsh-tree-opbar { display: flex; gap: 6px; flex-wrap: wrap; justify-content: center; padding: 0 0 8px; border-bottom: 1px solid rgba(128,128,128,0.2); margin-bottom: 6px; }',
      '.dsh-tree-act { border: 1px solid transparent; background: transparent; cursor: pointer; font-size: 12px; padding: 2px 8px; border-radius: 6px; color: inherit; opacity: 0.8; }',
      // 临时卡开关 active 态（默认隐藏=off；开关 on 时高亮提示画布含临时节点）。
      '.dsh-tree-act-on { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); opacity: 1; }',
      '.dsh-tree-opbar .dsh-tree-act { border-color: rgba(128,128,128,0.35); }',
      '.dsh-tree-act:hover { opacity: 1; background: rgba(128,128,128,0.12); }',
      '.dsh-tree-act:disabled { opacity: 0.35; cursor: default; }',
      '.dsh-tree-danger { color: var(--dsw-alias-state-error-primary, #e5534b); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #e5534b) 50%, transparent); }',
      '.dsh-tree-empty { font-size: 12px; opacity: 0.6; padding: 8px 4px; }',
      // 画布=面板全高恒定（inset=panel padding）：悬浮层不再挤压它 → 尺寸恒定 → 不抖。
      '.dsh-tree-canvas-wrap { position: absolute; inset: 8px 10px; }',
      // 容器视觉规格：滚条隐藏（no-scrollbar）+ 拖拽平移光标 + mask 径向边缘渐隐
      //（mask-tree-edge-fade 的 radial 分量；organize 的 linear 分量不采用）
      '.dsh-tree-canvas-wrap:active { cursor: grabbing; }',
      '.dsh-tree-canvas-wrap::-webkit-scrollbar { display: none; }',
      // mask 边缘渐隐与状态过渡回滚；拖拽平移+3s 再居中+滚条隐藏保留
      '.dsh-tree-canvas-wrap { scrollbar-width: none; }',
      // overflow 挂 wrap 本体而非内层 canvas：RO 测 wrap、svg 也按 wrap 尺寸算；
      // 滚动容器=wrap 时 client 与测量同系（client 不含滚条）→ svg=client → 无自持溢出。
      // 旧结构（RO 测 wrap 外框、overflow 在内层 canvas client）恒差一个滚条宽→滚条出现即自持，刷新也复现。
      '.dsh-tree-canvas-wrap { overflow: auto; }',
      '.dsh-tree-canvas { width: 100%; height: 100%; }',
      '.dsh-tree-node { cursor: pointer; outline: none; }',
      // width: max-content：去 shrink-to-fit 夹持（可用宽=容器宽-left 随节点位置变 →
      // 同标题横向宽度时宽时窄，用户截图实证）；max-width 250 上限保留；超 svgbox 的溢出由
      // 布局两侧 +225 留边与居中 margin 吸收（实证 ≤15px，不进 wrap 裁剪区）。
      '.dsh-tree-hovercard { position: absolute; z-index: 30; transform: translateX(-50%); width: max-content; background: var(--dsw-alias-bg-layer-1, #1b1b1f); border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.12)); border-radius: 8px; padding: 8px 10px; font-size: 11px; line-height: 1.6; max-width: 250px; box-shadow: var(--dsw-elevation-prominent, 0 8px 24px rgba(0,0,0,0.5)); pointer-events: none; color: inherit; }',
      '.dsh-tree-menu { position: fixed; z-index: 45; background: var(--dsw-alias-bg-layer-1, #1b1b1f); border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.12)); border-radius: 8px; padding: 4px; min-width: 128px; box-shadow: var(--dsw-elevation-prominent, 0 8px 24px rgba(0,0,0,0.5)); }',
      '.dsh-tree-menu button { display: block; width: 100%; text-align: left; background: transparent; border: 0; color: inherit; font-size: 12px; padding: 5px 8px; border-radius: 6px; cursor: pointer; }',
      '.dsh-tree-menu button:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08)); }',
      '.dsh-tree-menu-sep { height: 1px; margin: 4px 6px; background: var(--dsw-alias-border-l2, rgba(255,255,255,0.12)); }',
      '.dsh-tree-rename-card { position: absolute; z-index: 32; transform: translateX(-50%); }',
       '.dsh-tree-rename { font-size: 12px; width: 140px; background: var(--dsw-alias-bg-layer-1, #1b1b1f); color: inherit; border: 1px solid var(--dsw-alias-border-l3, rgba(255,255,255,0.25)); border-radius: 6px; padding: 3px 6px; }',
      // 旁问：terms chip 条 + btw 式气泡栈

      // 小窗几何=composer 卡宽（--dsh-composer-card-max-width 居中，与主窗输入卡同宽）；
      // 面板风格借 btw 浮动面板语义（Apache-2.0 @michengai/dsh-btw：elevation-panel 阴影+8px 圆角+
      // bg-base 浮层+pill 动作按钮）；head 去分隔线（btw 头 inline）。
      //  样式对齐 btw 的 CSS（@michengai/dsh-btw lib/client.js 样式规则，
      // 类名映射 dsh-tree-btw-*；仅 actions button 因文字标签（非 28px 图标按钮）做尺寸适配，注释标明）。
      '.dsh-tree-btw-dock { display: flex; flex: none; flex-direction: column; gap: 6px; width: calc(100% - var(--dsh-composer-side-clearance, 0px) - var(--dsh-composer-side-clearance, 0px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px)); max-width: calc(var(--dsh-composer-card-max-width, 100%) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px) - var(--dsh-composer-dock-inset, 0px)); margin: 0 auto; max-height: 440px; overflow: auto; padding: 2px 0 6px; box-sizing: border-box; letter-spacing: 0; }',
      '.dsh-tree-btw { background: var(--dsw-specific-menu); backdrop-filter: var(--dsw-menu-backdrop-filter); box-shadow: inset 0 0 0 0.5px var(--dsw-elevation-stroke-color), var(--dsw-elevation-panel); --dsw-elevation-stroke-color: var(--dsw-alias-border-l1); --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2); --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2); border: 0; border-radius: var(--dsw-radius-lg, 12px); color: var(--dsw-alias-label-primary); min-width: 0; flex-shrink: 0; font-size: 13px; line-height: 1.6; font-family: var(--dsw-font-family, inherit); letter-spacing: 0; overflow: hidden; }',
      '.dsh-tree-btw-head { display: flex; align-items: center; gap: 10px; padding: 4px 8px 4px 12px; min-height: 36px; box-sizing: border-box; }',
      //  标题淡灰。
      '.dsh-tree-btw-title { flex: 1; min-width: 0; overflow-wrap: anywhere; font-size: 13px; font-weight: 500; line-height: 24px; max-height: 72px; overflow: auto; color: var(--dsw-alias-label-tertiary); }',
      //  状态行内 span（head 行内对齐：line-height 24 同标题基线；三级色不抢眼）。
      '.dsh-tree-btw-state { display: flex; align-items: center; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 24px; flex: none; }',
      '.dsh-tree-btw-actions { display: flex; align-items: center; gap: 10px; flex-shrink: 0; }',
      // btw 原文 button=28px 图标按钮；我们是文字标签（升格/复制/折叠/关闭），保留 btw 视觉 token，尺寸改 auto+padding。
      '.dsh-tree-btw-actions button { display: inline-flex; align-items: center; padding: 5px 10px; border: 0; border-radius: 999px; background: transparent; color: var(--dsw-alias-label-tertiary); cursor: pointer; flex: none; font-size: 12px; transition: background-color 120ms ease, color 120ms ease; }',
      '.dsh-tree-btw-actions button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }',
      '.dsh-tree-btw-actions button:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-alias-label-primary)); outline-offset: -2px; }',
      //  升格：主按钮=升格为子卡（最高频放最外）；旁边紧凑省略号 → 上弹菜单给发散/分支。
      // 不用原生 select（系统选框风格与 DSH 不协调、▾ 会变成有效选项）；菜单挂 dock 层 fixed 弹出，
      // 避开气泡自身 backdrop-filter/overflow:hidden 的裁剪。
      '.dsh-tree-promote-group { display: inline-flex; align-items: center; flex: none; }',
      '.dsh-tree-btw-actions button.dsh-tree-promote-more { padding: 5px 6px; margin-left: -5px; min-width: 22px; justify-content: center; font-size: 14px; line-height: 1; letter-spacing: 1px; }',
      '.dsh-tree-menu.dsh-tree-promote-menu { width: 132px; box-sizing: border-box; z-index: 80; padding: 4px; border: 0; border-radius: 10px; background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-1, #1b1b1f)); backdrop-filter: var(--dsw-menu-backdrop-filter); box-shadow: inset 0 0 0 0.5px var(--dsw-alias-border-l1), var(--dsw-elevation-panel); }',
      '.dsh-tree-menu.dsh-tree-promote-menu button { display: block; width: 100%; text-align: left; background: transparent; border: 0; color: var(--dsw-alias-label-primary); font-size: 12.5px; line-height: 20px; padding: 6px 10px; border-radius: 7px; cursor: pointer; white-space: nowrap; }',
      '.dsh-tree-menu.dsh-tree-promote-menu button:hover, .dsh-tree-menu.dsh-tree-promote-menu button:focus-visible { background: var(--dsw-alias-interactive-bg-hover); outline: none; }',
      '.dsh-tree-btw-body { padding: 0 12px 12px; max-height: 300px; overflow: auto; overflow-wrap: anywhere; font-size: 13px; line-height: 1.7; }',
      '.dsh-tree-btw-body--plain { white-space: pre-wrap; }',
      '.dsh-tree-btw-body > *:first-child { margin-top: 0; }',
      // 杀首块内边距泄漏（MarkdownText 根 div 内首个 p/ul/h 的 margin-top 清零），
      // 下缝由 body padding-top 8 确定化，不随答案首块类型漂移。
      '.dsh-tree-btw-body > *:first-child > *:first-child { margin-top: 0; }',
      '.dsh-tree-btw-body > *:last-child { margin-bottom: 0; }',
      '.dsh-tree-btw-body p { margin: 8px 0; }',
      '.dsh-tree-btw-body h1, .dsh-tree-btw-body h2, .dsh-tree-btw-body h3 { font-size: 15px; line-height: 1.5; margin: 12px 0 6px; font-weight: 600; }',
      '.dsh-tree-btw-body pre { max-width: 100%; overflow: auto; background: var(--dsw-alias-markdown-code-block); padding: 10px; border-radius: 8px; white-space: pre; font-size: 12px; }',
      '.dsh-tree-btw-body .katex-display { max-width: 100%; overflow: auto; }',
      // xrightarrow 条件标签裁顶修复：DSH 核心
      // markdown CSS `.markdown .katex-display{overflow:auto hidden}` 纵向 hidden——\xrightarrow
      // 条件标签悬于行盒上方超出盒顶被裁。核心规则不含 padding → 全局补顶部 headroom 无冲突
      // （比补核心包免升级重放；overflow-x:auto 的横向滚动保留）。
      '.katex-display { padding-top: 0.9em; }',
      '.dsh-tree-btw-body code { font-family: Consolas, monospace; font-size: 12px; }',
      //  旁问过程行（单行轮换：思考聚合行/工具组行）：几何照主窗 DisclosureRow/ReasoningRow token
      // （24px 行高 / 16px 图标盒 14px svg / 三级色常态 hover 二级 / 2×2 分隔点 / 流式右缘 48px 渐隐遮罩 /
      // 展开体 indent 22px 次级排版——ReasoningRow.module.css .thinkBody 同值）。
      // 间距归属：
      // 下缝归思考行 wrapper margin-bottom 12（确定性靠杀首块内泄漏规则）；上缝 4+标题内衬 4=8；body padding-top 回退 0。
      '.dsh-tree-spr { padding: 0 12px; margin: 4px 0 12px; }',
      '.dsh-tree-spr-row { display: flex; align-items: center; height: 24px; color: var(--dsw-alias-label-tertiary); font-size: 13px; min-width: 0; }',
      '.dsh-tree-spr-row.expandable { cursor: pointer; }',
      '.dsh-tree-spr-row:hover { color: var(--dsw-alias-label-secondary); }',
      '.dsh-tree-spr-lead { position: relative; flex: none; width: 16px; height: 16px; margin-right: 6px; display: inline-flex; align-items: center; justify-content: center; }',
      '.dsh-tree-spr-lead svg { width: 14px; height: 14px; }',
      '.dsh-tree-spr-idle { display: inline-flex; }',
      '.dsh-tree-spr-chev { display: none; position: absolute; inset: 0; margin: auto; }',
      '.dsh-tree-spr-row.expandable:hover .dsh-tree-spr-idle { display: none; }',
      '.dsh-tree-spr-row.expandable:hover .dsh-tree-spr-chev { display: inline-flex; }',
      '.dsh-tree-spr-title { font-weight: 400; line-height: 24px; flex: none; }',
      '.dsh-tree-spr-text { display: flex; align-items: center; min-width: 0; flex: 1 1 auto; overflow: hidden; }',
      '.dsh-tree-spr-sep { flex: none; width: 2px; height: 2px; margin: 0 8px; border-radius: 1px; background: currentColor; opacity: 0.85; }',
      '.dsh-tree-spr-summary { min-width: 0; overflow: hidden; flex: 1 1 auto; font-size: 13px; line-height: 20px; white-space: nowrap; text-overflow: ellipsis; }',
      '.dsh-tree-spr-summary.streaming { -webkit-mask-image: linear-gradient(to right, black calc(100% - 48px), transparent); mask-image: linear-gradient(to right, black calc(100% - 48px), transparent); text-overflow: clip; overflow: visible; }',
      // 展开体：主窗 .thinkBody padding 同值；小窗适配=内部滚动区（答案 body 同范式）；
      // 排版交给 MarkdownText variant=compact（tertiary 色/13px/20px），此处不覆写颜色字号。
      '.dsh-tree-spr-body { padding: 4px 0 4px 22px; max-height: 280px; overflow: auto; overflow-wrap: anywhere; }',
      // 右键菜单/胶囊条目：菜单容器由宿主 keyed surface 定位，组件只给行样式
      '.dsh-tree-sam { display: flex; flex-direction: column; gap: 2px; background: var(--dsw-alias-bg-layer-1, #1b1b1f); border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.12)); border-radius: 8px; padding: 4px; box-shadow: var(--dsw-elevation-prominent, 0 8px 24px rgba(0,0,0,0.5)); min-width: 128px; }',
      '.dsh-tree-sam-item { display: block; width: 100%; text-align: left; background: transparent; border: 0; color: inherit; font-size: 12px; padding: 5px 8px; border-radius: 6px; cursor: pointer; }',
      '.dsh-tree-sam-item:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08)); }',
      '.dsh-tree-sam-main { font-weight: 600; }',
      '.dsh-tree-sam-pill { border: 0; background: transparent; color: inherit; font-size: 12px; cursor: pointer; padding: 2px 6px; border-radius: 6px; }',
      '.dsh-tree-sam-pill:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08)); }',
      // dsh-term-patch：@@term@@ 标记术语样式=白字+虚线下划线常驻。
      // 特异性实证：单属性 (0,1,1) 与 DSH `.markdown a` (0,1,1) 同分，
      // DSH css module 注入晚 → 同分比顺序输：DSH 设的声明（color）归 DSH（蓝），DSH 不设的（underline/svg）归我方。
      // 双属性选择器 (0,2,1) 只靠特异性赢，与注入顺序无关。
      // 装饰三件套钉 longhand：color 钉 currentColor 防 DSH `.markdown a(:hover)` 的蓝 decoration-color 漏入
      // （用户截图实证 hover 蓝下划线）；hover 只留背景 tint、下划线零变化（「hover 不要额外下划线」）。
      'a[href][href^="https://dsh-term.local/t/"] { color: inherit; text-decoration-line: underline; text-decoration-style: dotted; text-decoration-color: currentColor; text-underline-offset: 3px; cursor: pointer; }',
      'a[href][href^="https://dsh-term.local/t/"]:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08)); text-decoration-line: underline; text-decoration-style: dotted; text-decoration-color: currentColor; }',
      // 隐藏 DSH link glyph 图标（标记术语不要链接图标）
      'a[href][href^="https://dsh-term.local/t/"] svg { display: none; }',
      // terms fence chip 条——unpatched 模式呈现面——
      // 每段「重点词」chip 条，点击=旁问临时卡。
      '.dsh-tree-terms { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 8px 0; padding: 8px 10px; border: 1px dashed var(--dsw-alias-border-l2, rgba(255,255,255,0.12)); border-radius: 8px; }',
      '.dsh-tree-terms-label { font-size: 11px; opacity: 0.6; margin-right: 2px; }',
      '.dsh-tree-term-chip { border: 1px solid var(--dsw-alias-border-l2, rgba(255,255,255,0.18)); background: var(--dsw-alias-bg-layer-1, rgba(255,255,255,0.04)); color: inherit; font-size: 12px; line-height: 1.4; padding: 2px 10px; border-radius: 999px; cursor: pointer; }',
      '.dsh-tree-term-chip:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08)); border-color: var(--dsw-alias-border-l3, rgba(255,255,255,0.3)); }',
    ].join('\n');
export { CSS };
