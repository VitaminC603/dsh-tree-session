// term-patch 替换脚本（app 退出后执行）：备份原 asar → 换 surgery asar → 放 unpacked 补丁文件 → 校验。
// 运行：node term-patch-swap.cjs   （需 DeepSeek Harness 已退出）
// 回滚：node term-patch-rollback.cjs
// env：TERMPATCH_RES 指向 DSH resources 目录；或设 TERMPATCH_ASAR 指向 app.asar（RES 由其目录推导）。
//   例：set TERMPATCH_RES=<你的DSH安装目录>\resources
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ROOT = __dirname;
const RES = process.env.TERMPATCH_RES || (process.env.TERMPATCH_ASAR ? path.dirname(process.env.TERMPATCH_ASAR) : '');
const ASAR = path.join(RES, 'app.asar');
const BACKUP = path.join(RES, 'app.asar.pre-term-patch');
const SURGERY = path.join(ROOT, 'app-surgery.asar');
const PATCHED = path.join(ROOT, 'work', 'ui-primitives-client.beauty.js');
const UNPACKED_REL = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js';
const PATCHED_SHA = '2d1b53bbbcdb6ad2c4ebf2a2dfa64d037788ee01c39e08bfdc1f762495dc4cde';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

if (!RES) {
  console.error('TERMPATCH_RES 未设置——例：set TERMPATCH_RES=<你的DSH安装目录>\\resources（或设 TERMPATCH_ASAR 指向 app.asar）');
  process.exit(1);
}
if (fs.existsSync(BACKUP)) { console.error('backup already exists — swap already done?'); process.exit(1); }
fs.renameSync(ASAR, BACKUP);
console.log('backup:', BACKUP, sha(fs.readFileSync(BACKUP)).slice(0, 12));
fs.copyFileSync(SURGERY, ASAR);
console.log('new asar:', sha(fs.readFileSync(ASAR)).slice(0, 12), '(surgery', sha(fs.readFileSync(SURGERY)).slice(0, 12) + ')');
const upDir = path.join(path.join(RES, 'app.asar.unpacked'), path.dirname(UNPACKED_REL));
fs.mkdirSync(upDir, { recursive: true });
fs.copyFileSync(PATCHED, path.join(upDir, path.basename(UNPACKED_REL)));
console.log('unpacked patched file:', sha(fs.readFileSync(path.join(upDir, path.basename(UNPACKED_REL)))).slice(0, 12), '(expect', PATCHED_SHA.slice(0, 12) + ')');
console.log('SWAP DONE — start DeepSeek Harness to activate.');