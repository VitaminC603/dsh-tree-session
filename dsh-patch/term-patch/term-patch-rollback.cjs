// term-patch 回滚：恢复备份 asar（unpacked 里的补丁文件留着无害——原 header 不认它）。
// env：TERMPATCH_RES 指向 DSH resources 目录；或设 TERMPATCH_ASAR 指向 app.asar（RES 由其目录推导）。
//   例：set TERMPATCH_RES=<你的DSH安装目录>\resources
const fs = require('node:fs');
const path = require('node:path');
const RES = process.env.TERMPATCH_RES || (process.env.TERMPATCH_ASAR ? path.dirname(process.env.TERMPATCH_ASAR) : '');
if (!RES) {
  console.error('TERMPATCH_RES 未设置——例：set TERMPATCH_RES=<你的DSH安装目录>\\resources（或设 TERMPATCH_ASAR 指向 app.asar）');
  process.exit(1);
}
const ASAR = path.join(RES, 'app.asar');
const BACKUP = path.join(RES, 'app.asar.pre-term-patch');
if (!fs.existsSync(BACKUP)) { console.error('no backup'); process.exit(1); }
fs.renameSync(BACKUP, ASAR);
console.log('rolled back to original asar.');