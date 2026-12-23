// term-patch header 手术（零重打包，独立版——参考/单步重做用；常规流程走 term-patch-replay.cjs）：
// ① 读原始 asar header json（@16，len=LE(12)）；
// ② 把 ui-primitives client.js 条目替换为 {"size":N,"unpacked":true}（去 offset/integrity）；
// ③ 新 json 用尾随空格 pad 回原长度 → jsonLen/headerSize/dataStart/全部 offset 不变；
// ④ 产出 app-surgery.asar（同尺寸 splice）；补丁文件另放 app-surgery.asar.unpacked/<relpath>。
// 验证门（替换前）：Electron fs 读 surgery asar 的补丁文件=补丁 hash；抽样 in-archive 文件 hash 不变。
// 前置：env TERMPATCH_ASAR 指向目标 app.asar；work/ui-primitives-client.beauty.js 为补丁产物
// （由 term-patch-replay.cjs 生成——不入发布包，按配方重建）。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ROOT = __dirname;
const WORK = path.join(ROOT, 'work');
const SRC = process.env.TERMPATCH_ASAR;
const OUT = path.join(ROOT, 'app-surgery.asar');
const PATCHED = path.join(WORK, 'ui-primitives-client.beauty.js');
const REL = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js';

if (!SRC) {
  console.error('TERMPATCH_ASAR 未设置——请指向目标 app.asar，例：\n  set TERMPATCH_ASAR=<你的DSH安装目录>\\resources\\app.asar');
  process.exit(1);
}
if (!fs.existsSync(PATCHED)) {
  console.error('补丁 beauty 缺失：', PATCHED, '——先跑 term-patch-replay.cjs 生成');
  process.exit(1);
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const buf = fs.readFileSync(SRC);
const head = Buffer.alloc(16);
buf.copy(head, 0, 0, 16);
const jsonLen = head.readUInt32LE(12);
const jsonStr = buf.slice(16, 16 + jsonLen).toString('utf8');

// 嵌套树导航：dsh/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib 的 files.client.js
const patched = fs.readFileSync(PATCHED);
const headerObj = JSON.parse(jsonStr);
let cur = headerObj;
for (const seg of REL.split('/').slice(0, -1)) {
  cur = cur && cur.files && cur.files[seg];
  if (!cur) { console.error('nav failed at', seg); process.exit(1); }
}
const leafName = REL.split('/').pop();
const oldNode = cur.files && cur.files[leafName];
if (!oldNode) { console.error('leaf node not found'); process.exit(1); }
console.log('old node:', JSON.stringify(oldNode).slice(0, 120));
cur.files[leafName] = { size: patched.length, unpacked: true };
const newJsonStr = JSON.stringify(headerObj);
const delta = Buffer.byteLength(newJsonStr, 'utf8') - jsonLen;
console.log('json delta:', delta);
if (delta > 0) { console.error('delta positive — abort'); process.exit(1); }
const newJson = newJsonStr + ' '.repeat(-delta); // pad 回原长度（JSON 尾随空白合法）
if (Buffer.byteLength(newJson, 'utf8') !== jsonLen) { console.error('pad length mismatch'); process.exit(1); }

const out = Buffer.from(buf); // 全量复制后只覆盖 header json 区（长度不变 → 数据段位置不变）
out.write(newJson, 16, 'utf8');
fs.writeFileSync(OUT, out);
console.log('surgery asar size:', out.length, '(orig', buf.length + ')');
console.log('patched file sha:', sha(patched), 'size:', patched.length);
fs.mkdirSync(WORK, { recursive: true });
fs.writeFileSync(path.join(WORK, 'surgery-meta.json'), JSON.stringify({ jsonLen, delta, rel: REL, patchedSha: sha(patched), patchedSize: patched.length }));