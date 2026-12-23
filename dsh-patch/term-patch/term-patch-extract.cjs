// term-patch 提取：从 app.asar 取 ui-primitives client bundle（备份/重美化源）。
// 注意：读 asar 内文件需 ASAR 感知 fs——用 Electron 运行时跑：
//   ELECTRON_RUN_AS_NODE=1 "<DSH exe>" run-asar.cjs term-patch-extract.cjs
// env：TERMPATCH_ASAR 指向目标 app.asar。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ROOT = __dirname;
const OUT = path.join(ROOT, 'work');
const REL = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js';
const ASAR = process.env.TERMPATCH_ASAR;
if (!ASAR) {
  console.error('TERMPATCH_ASAR 未设置——请指向目标 app.asar，例：\n  set TERMPATCH_ASAR=<你的DSH安装目录>\\resources\\app.asar');
  process.exit(1);
}
const SRC = ASAR + '/' + REL;
fs.mkdirSync(OUT, { recursive: true });
const buf = fs.readFileSync(SRC);
fs.writeFileSync(path.join(OUT, 'ui-primitives-client.orig.js'), buf);
console.log('size:', buf.length, 'sha256:', crypto.createHash('sha256').update(buf).digest('hex'));