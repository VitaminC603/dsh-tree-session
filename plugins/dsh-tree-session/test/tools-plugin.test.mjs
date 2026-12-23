// tools 子路径入口注册测试 + yml 结构守卫
// 拆分背景：预设栈挂载=插件惰性化、client 半边不进 boot 组合图→面板全会话占位（问题 B）。
// 官方惯例（dsh-doc compositions.md + 官方预设栈 + profile 行形态）：client 半边插件 root 级行，
// 预设栈只挂 host 侧贡献（scoped tools）。
//  结构守卫更新：config 之家=root 级 tree-session 行（可寻址组合项）；预设栈嵌套行
// tree-tools 无 config（嵌套行非组合项，configEditor.entries()/settings 写入永不命中——
// 保存被拒三种形态的共同根因，详见 lib/settings-save.js 头注）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply } from '../lib/tools-plugin.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.join(HERE, '..');

test('tools-plugin apply：预设作用域注册 4 树工具（guard 已移除，无 restrict）', () => {
  const registered = [];
  const infos = [];
  const ctx = {
    tools: {
      register: (t) => { registered.push(t.name); return () => {}; },
    },
    logger: { info: (m) => infos.push(m), warn: () => {} },
    effect: (fn) => { fn(); return () => {}; },
  };
  apply(ctx, {});
  assert.equal(registered.length, 4, '4 树工具（写工具栈删除）');
  for (const name of ['tree_read', 'tree_consult', 'tree_lookup_history', 'tree_digest']) {
    assert.ok(registered.includes(name), `含 ${name}`);
  }
  for (const gone of ['tree_branch', 'tree_write', 'tree_summarize', 'tree_link']) {
    assert.ok(!registered.includes(gone), `${gone} 未提供`);
  }
  assert.ok(infos.some((m) => /已注册 4\/4/.test(m)), '日志计数');
});

test('yml 结构守卫：root 级 tree-session 行持 config + 预设栈 tools 子路径入口无 config', () => {
  const yml = fs.readFileSync(path.join(PLUGIN_ROOT, 'cordis.patch.yml'), 'utf8');
  const lines = yml.split('\n');
  // root 级兄弟行（insert 列表内 4 空格缩进，与 preset-tree 同级）
  const rootIdx = lines.findIndex((l) => /^    - id: tree-session$/.test(l));
  assert.ok(rootIdx >= 0, 'root 级行 tree-session 存在');
  assert.ok(/^      name: 'dsh-tree-session'$/.test(lines[rootIdx + 1]), 'root 行指向主入口');
  // config 之家=root 行（8 空格缩进键； 从嵌套 tree-tools 行迁入）
  assert.ok(/^\s{8}treeAgentMode: host/m.test(yml), 'treeAgentMode 在 root tree-session 块');
  assert.ok(/^\s{8}cardTitleAuto: true$/m.test(yml), 'cardTitleAuto 在 root tree-session 块');
  // 兜底路由不再预置：config 不含 consultProvider/consultModel（analyst 路由=当前模型选择→自动发现→降级）。
  assert.ok(!/^\s{8}consultProvider:/m.test(yml), 'consultProvider 兜底路由未提供');
  assert.ok(!/^\s{8}consultModel:/m.test(yml), 'consultModel 兜底路由未提供');
  // 预设栈内 tools 子路径入口存在，且其后无 config（：config 已迁 root 行）
  const stackIdx = lines.findIndex((l) => /name: 'dsh-tree-session\/tools'/.test(l));
  assert.ok(stackIdx >= 0, '栈内 tools 子路径入口存在');
  const stackIdIdx = lines.findIndex((l, i) => i < stackIdx && /^          - id: tree-tools$/.test(l));
  assert.ok(stackIdIdx >= 0, '栈内 entry id=tree-tools');
  assert.ok(!/^\s*config:/.test(lines[stackIdx + 1] ?? ''), 'tools 行后无 config（嵌套行不持 config）');
  // root 行不持空 config: {}
  assert.ok(!/^      config: \{\}$/m.test(yml), 'root 行 config={} 未保留');
});