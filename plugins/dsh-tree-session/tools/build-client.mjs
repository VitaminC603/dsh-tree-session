// tools/build-client.mjs — 把 client/src/*.js（真实 ESM 模块）打成单文件 client.js（DSH 加载入口）。
//
// 外壳不变：window.__ModuleLoader__.load({ id: 'dsh-tree-session', factory(require) {...} });
// React 仍从 factory 的 require 取（ui.js initReact 注入，live binding）。
// esbuild 依赖装在本地 deps 目录（不装全局、不进插件 package.json dependencies）：
// 构建时用 --deps PATH 参数或 TREE_BUILD_DEPS 环境变量指定含 esbuild 的 node_modules 目录
//（脚本亦自动搜索插件仓库 node_modules 与自插件仓库逐级向上的工作区惯例 deps 目录）。
// 用法（插件目录内）：
//   node tools/build-client.mjs            → 生成 client.js（默认产物）
//   node tools/build-client.mjs --out PATH → 生成到指定路径（验证/临时产物用）
//   node tools/build-client.mjs --deps PATH → 指定 esbuild 所在 node_modules（或 deps 目录）
// 幂等：同一源码恒得同一产物。改 client/src/ 后必须重新构建。
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url)); // <plugin>/tools
const pluginRoot = path.resolve(here, '..');
const srcDir = path.join(pluginRoot, 'client', 'src');
const defaultOut = path.join(pluginRoot, 'client.js');

// esbuild 解析：--deps 参数或 TREE_BUILD_DEPS 环境变量优先（node_modules 目录，或其下一级的 deps 目录），
// 未命中自动搜索：插件仓库 node_modules → 自插件仓库逐级向上找 node_modules 与各子目录的 deps/node_modules。
const argv = process.argv.slice(2);
function argOf(flag) {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
}
function hasEsbuild(dir) {
  try { return fs.existsSync(path.join(dir, 'esbuild')); } catch { return false; }
}
function normalizeDepsDir(p) {
  if (!p) return null;
  const abs = path.resolve(p);
  if (hasEsbuild(abs)) return abs;
  const cand = path.join(abs, 'node_modules');
  if (hasEsbuild(cand)) return cand;
  return null;
}
function autoFindDepsDir() {
  let dir = pluginRoot;
  for (let i = 0; i < 6; i++) { // 至多上溯 6 级（防意外布局死循环）
    const nm = path.join(dir, 'node_modules');
    if (hasEsbuild(nm)) return nm;
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const cand = path.join(dir, e.name, 'deps', 'node_modules');
        if (hasEsbuild(cand)) return cand;
      }
    } catch { /* 不可读目录跳过 */ }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
const depsDir = normalizeDepsDir(argOf('--deps')) ?? normalizeDepsDir(process.env.TREE_BUILD_DEPS) ?? autoFindDepsDir();
let esbuild = null;
if (depsDir) {
  try {
    const require = createRequire(path.join(depsDir, '__build-client.cjs'));
    esbuild = require('esbuild');
  } catch {
    esbuild = null;
  }
}
if (!esbuild) {
  console.error('[build-client] 找不到 esbuild。安装：把 esbuild 装进本地 deps 目录（不装全局、不进 package.json dependencies），然后\n' +
    '  node tools/build-client.mjs --deps <含 esbuild 的 node_modules 目录>\n' +
    '或设置 TREE_BUILD_DEPS 环境变量（脚本亦自动搜索插件仓库 node_modules 与工作区惯例 deps 目录）。');
  process.exit(1);
}

// --out 可选覆盖。
const outFile = argOf('--out') ? path.resolve(argOf('--out')) : defaultOut;

// 模块清单（递归 client/src，确定性排序）。
function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}
const modules = walk(srcDir).map((p) => path.relative(pluginRoot, p).replace(/\\/g, '/'));

const entry = path.join(srcDir, 'index.js');
const result = await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  platform: 'browser',
  write: false,
  minify: false,
  legalComments: 'none',
  charset: 'utf8', // 保持中文字符串字面量原样（与旧产物 UTF-8 风格一致；默认会转义 \uXXXX）
  logLevel: 'warning',
});
const bundled = result.outputFiles[0].text;

const header = [
  '// GENERATED — 勿手改。源=client/src/（仓库内唯一手工编辑面），命令=node tools/build-client.mjs',
  '// dsh-tree-session client bundle：外壳 window.__ModuleLoader__.load({id:\'dsh-tree-session\', factory(require)}) 不变；',
  '// React 仍从 factory 的 require 取（client/src/ui.js initReact 注入）。',
  '// 改 client/src/ 源码后必须重新构建本文件（DSH 以 link: 装载仓库路径，产物必须在盘上）。',
  '',
].join('\n');

const oldBytes = (() => { try { return fs.statSync(outFile).size; } catch { return null; } })(); // 写入前旧产物大小（同路径=被覆盖的旧版）
fs.writeFileSync(outFile, header + bundled, 'utf8');

const newBytes = fs.statSync(outFile).size;
console.log('[build-client] 模块清单（' + modules.length + '）：');
for (const m of modules) console.log('  - ' + m);
console.log('[build-client] 产物：' + outFile);
console.log('[build-client] 字节数：' + newBytes + (oldBytes !== null ? '（构建前 ' + oldBytes + '）' : ''));