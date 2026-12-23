// run-asar.cjs <script.cjs> [args...]
// 由 ELECTRON_RUN_AS_NODE=1 的 Electron 运行时执行，具备 ASAR 感知 fs。
// 用法：Start-Process -FilePath $env:DSH_NODE_EXECUTABLE -ArgumentList 'run-asar.cjs','target.cjs' -Wait ...
const path = require('node:path');
const target = process.argv[2];
if (!target) { console.error('usage: run-asar.cjs <script.cjs> [args...]'); process.exit(2); }
process.argv = [process.argv[0], path.resolve(target), ...process.argv.slice(3)];
require(path.resolve(target));