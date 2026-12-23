// vendor.mjs — 从 app.asar 抽取 schemastery 三件套到插件 node_modules（Electron node 跑，ASAR-aware fs）。
// 用途：node 测试侧原生解析（cordis loader 侧另有解析，双保险）。
// 源路径注入：--src PATH 参数或 DSH_ASAR_NODE_MODULES 环境变量（app.asar 内 dsh/node_modules 目录）；
// 目标路径：仓库相对（插件根 node_modules）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)); // <plugin>/tools
const pluginRoot = path.resolve(here, '..');

const argv = process.argv.slice(2);
const srcFlag = argv.indexOf('--src');
const srcArg = srcFlag >= 0 && argv[srcFlag + 1] ? path.resolve(argv[srcFlag + 1]) : null;
const SRC_ROOT = srcArg ?? (process.env.DSH_ASAR_NODE_MODULES ? path.resolve(process.env.DSH_ASAR_NODE_MODULES) : null);
const DST = path.join(pluginRoot, 'node_modules');

if (!SRC_ROOT) {
  console.error('[vendor] 未提供源路径：--src <app.asar 内 dsh/node_modules 目录> 或环境变量 DSH_ASAR_NODE_MODULES。');
  process.exit(1);
}

const PKGS = ['@deepseek-ai/schemastery', '@deepseek-ai/cosmokit', '@standard-schema/spec'];

function walk(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) {
      if (e.name === 'node_modules') continue;
      walk(s, d);
    } else if (e.isFile()) {
      fs.writeFileSync(d, fs.readFileSync(s));
    }
  }
}

for (const p of PKGS) {
  const src = path.join(SRC_ROOT, ...p.split('/'));
  const dst = path.join(DST, ...p.split('/'));
  if (!fs.existsSync(src)) { console.log('MISSING', p); continue; }
  walk(src, dst);
  const st = fs.statSync(path.join(dst, 'package.json'));
  console.log('VENDORED', p, st.size, 'bytes package.json');
}
console.log('DONE');