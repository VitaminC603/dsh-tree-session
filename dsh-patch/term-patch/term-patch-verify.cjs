// term-patch 验证：Electron asar fs 读两个 asar 的指定文件对比 hash。
// 运行：ELECTRON_RUN_AS_NODE=1 <DSH exe> run-asar.cjs term-patch-verify.cjs <asarA> <asarB>
// （run-asar.cjs 与本脚本同目录；Electron asar 感知 fs 经 run-asar 注入）
const fs = require('node:fs');
const crypto = require('node:crypto');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const REL = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js';
const REL2 = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js';
const REL3 = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js';
const [a, b] = process.argv.slice(2);
for (const [tag, p] of [['A', a], ['B', b]]) {
  if (!p) continue;
  try {
    const h1 = sha(fs.readFileSync(p + '/' + REL));
    const h2 = sha(fs.readFileSync(p + '/' + REL2));
    const h3 = sha(fs.readFileSync(p + '/' + REL3));
    console.log(tag, p, 'primitives=', h1.slice(0, 12), 'chat=', h2.slice(0, 12), 'conv=', h3.slice(0, 12));
  } catch (e) {
    console.log(tag, p, 'READ FAIL:', String(e && e.message || e).slice(0, 120));
  }
}