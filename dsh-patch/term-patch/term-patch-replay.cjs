// term-patch 重放脚本（DSH 升级后重打 ui-primitives bundle 补丁）：
// 用法：设置 TERMPATCH_ASAR=<你的DSH安装目录>\resources\app.asar 后，node term-patch-replay.cjs [--dry]
// 两分支：
//   ① 当前 asar 内 bundle hash == PATCHED_SHA → 已补丁，no-op；
//   ② 其它（基线未变，或 DSH 升级漂移了 bundle）→ 现场美化当前 bundle → 重放注入配方
//      （函数体从随包 dsh-term-patch-snippet.js 的 [DSH-TERM-PATCH-BEGIN/END] 标记段切出
//      + 两处调用点 wrap）→ 新 beauty → header 手术。
// 手术（内联自 term-patch-header-surgery.cjs）：header json 条目改 {"size":N,"unpacked":true}，
//   尾随空格 pad 回原 jsonLen（同尺寸 splice，offset 全不变）；产出 app-surgery.asar +
//   app-surgery.asar.unpacked/<rel>；swap 需 app 退出（脚本只产产物+打印 swap 指令）。
// 依赖：重建分支需 js-beautify 2.0.3（解析顺序：env TERMPATCH_BEAUTIFY > 本目录 node_modules >
//   相邻 deps/node_modules；未找到时报错并给出安装指引）。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
const WORK = path.join(ROOT, 'work');
const SNIPPET = path.join(ROOT, 'dsh-term-patch-snippet.js');
const SRC = process.env.TERMPATCH_ASAR;
const REL = 'dsh/node_modules/@deepseek-ai/dsh-client-ui-primitives/lib/client.js';
const ORIG_SHA = '79a7d771fc166c37a5a5c2b0af7943781982d621a6e0b2fbcfb53c4a23865f4b';
const PATCHED_SHA = '2d1b53bbbcdb6ad2c4ebf2a2dfa64d037788ee01c39e08bfdc1f762495dc4cde';
const BEGIN_MARK = '// [DSH-TERM-PATCH-BEGIN]';
const END_MARK = '// [DSH-TERM-PATCH-END]';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const dry = process.argv.includes('--dry');

if (!SRC) {
  console.error('TERMPATCH_ASAR 未设置——请指向目标 app.asar，例：\n  set TERMPATCH_ASAR=<你的DSH安装目录>\\resources\\app.asar');
  process.exit(1);
}

// ---- 读当前 asar：header + bundle 字节 ----
const buf = fs.readFileSync(SRC);
const head = Buffer.alloc(16);
buf.copy(head, 0, 0, 16);
const jsonLen = head.readUInt32LE(12);
const jsonStr = buf.slice(16, 16 + jsonLen).toString('utf8');
const headerObj = JSON.parse(jsonStr);
function nav(segs) {
  let cur = headerObj;
  for (const s of segs.slice(0, -1)) {
    cur = cur.files && cur.files[s];
    if (!cur) return null;
  }
  return cur && cur.files ? cur.files[segs[segs.length - 1]] : null;
}
const entry = nav(REL.split('/'));
if (!entry || entry.unpacked) { console.error('entry missing or already unpacked (patched?)'); process.exit(1); }
const dataStart = 8 + head.readUInt32LE(4);
const curBytes = buf.slice(dataStart + Number(entry.offset), dataStart + Number(entry.offset) + Number(entry.size));
const curSha = sha(curBytes);
console.log('current bundle sha:', curSha.slice(0, 16), '| size:', curBytes.length);

if (curSha === PATCHED_SHA) {
  console.log('ALREADY PATCHED — no-op.');
  process.exit(0);
}

// ---- 重建分支（②基线未变 / ③漂移，同流程现场重建）：美化 → 注入 → wrap ----
console.log(curSha === ORIG_SHA
  ? 'baseline unchanged — rebuilding from pristine bundle.'
  : 'DRIFT detected — rebase injection onto new bundle.');
fs.mkdirSync(WORK, { recursive: true });

// 注入配方材料：随包 snippet（[DSH-TERM-PATCH-BEGIN/END] 标记段，函数体逐字节使用）
const snippet = fs.readFileSync(SNIPPET, 'utf8');
const b = snippet.indexOf(BEGIN_MARK);
const e = snippet.indexOf(END_MARK);
if (b < 0 || e < 0) { console.error('markers missing in snippet'); process.exit(1); }
const funcBlock = snippet.slice(b, e + END_MARK.length);

// 美化器解析：env 优先，其次候选目录逐个尝试
const beautifyCands = [];
if (process.env.TERMPATCH_BEAUTIFY) beautifyCands.push(process.env.TERMPATCH_BEAUTIFY);
beautifyCands.push(path.join(ROOT, 'node_modules', 'js-beautify'));
beautifyCands.push(path.join(ROOT, '..', 'deps', 'node_modules', 'js-beautify'));
beautifyCands.push(path.join(ROOT, '..', '..', 'deps', 'node_modules', 'js-beautify'));
let beautify = null;
for (const c of beautifyCands) {
  try { beautify = require(c); break; } catch (err) { /* 试下一候选 */ }
}
if (!beautify) {
  console.error('js-beautify not found. Tried:\n  ' + beautifyCands.join('\n  ') +
    '\n先安装钉死版本：npm i js-beautify@2.0.3\n（必须 v2.0.3；indent_size 必须为 2——其它值会漂移产物 hash/行号）');
  process.exit(1);
}
const beautified = beautify(curBytes.toString('utf8'), { indent_size: 2 });
// 配方 A：函数体插入（parseGfm 定义前）
const anchor = 'function parseGfm(text) {';
if (!beautified.includes(anchor)) { console.error('anchor parseGfm missing — manual rebase needed'); process.exit(1); }
let out = beautified.replace(anchor, funcBlock + '\n\n    ' + anchor); // anchor 行自带 4-space 缩进前缀
// 配方 B：两处调用点 wrap（recoverLocalImages(fromMarkdown(text, { … }), text) → dshTermify 包一层）
const wrapRe = /recoverLocalImages\(fromMarkdown\(text, \{([\s\S]*?)\}\), text\)/g;
let wrapped = 0;
out = out.replace(wrapRe, (m) => {
  wrapped += 1;
  return m
    .replace('recoverLocalImages(fromMarkdown(', 'recoverLocalImages(dshTermify(fromMarkdown(')
    .replace('}), text)', '})), text)');
});
// wrap 后函数定义里的 fromMarkdown 调用不受影响（配方只匹配 recoverLocalImages( 开头）
if (wrapped !== 2) { console.error('call-site wrap count=' + wrapped + ' (expect 2) — manual rebase needed'); process.exit(1); }
const beautyPath = path.join(WORK, 'ui-primitives-client.beauty.js');
fs.writeFileSync(beautyPath, out);
console.log('beauty written:', beautyPath, sha(fs.readFileSync(beautyPath)).slice(0, 16));

// ---- 手术（内联，参数化 beauty 路径） ----
const patched = fs.readFileSync(beautyPath);
const patchedSha = sha(patched);
let cur2 = headerObj;
for (const s of REL.split('/').slice(0, -1)) cur2 = cur2.files[s];
cur2.files[REL.split('/').pop()] = { size: patched.length, unpacked: true };
let newJson = JSON.stringify(headerObj);
const delta = newJson.length - jsonStr.length;
if (delta > 0) { console.error('header would grow by', delta, '— pad-up unsupported; manual surgery needed'); process.exit(1); }
newJson = newJson + ' '.repeat(-delta);
if (Buffer.byteLength(newJson, 'utf8') !== jsonLen) { console.error('pad length mismatch'); process.exit(1); }
const outBuf = Buffer.from(buf);
outBuf.write(newJson, 16, 'utf8');
const surgeryPath = path.join(ROOT, 'app-surgery.asar');
const unpackedDir = path.join(ROOT, 'app-surgery.asar.unpacked', path.dirname(REL));
if (dry) {
  console.log('[dry] would write', surgeryPath, '+ unpacked', path.join(unpackedDir, path.basename(REL)));
  console.log('[dry] patched sha:', patchedSha.slice(0, 16), 'size:', patched.length);
  process.exit(0);
}
fs.writeFileSync(surgeryPath, outBuf);
fs.mkdirSync(unpackedDir, { recursive: true });
fs.writeFileSync(path.join(unpackedDir, path.basename(REL)), patched);
console.log('ARTIFACTS:');
console.log(' ', surgeryPath, sha(outBuf).slice(0, 16), outBuf.length);
console.log(' ', path.join(unpackedDir, path.basename(REL)), patchedSha.slice(0, 16), patched.length);
console.log('SWAP（需 app 退出）：');
console.log('  1) 备份：copy <你的DSH安装目录>\\resources\\app.asar → 备份名（如 app.asar.pre-term-patch）');
console.log('  2) copy', surgeryPath, '→ <你的DSH安装目录>\\resources\\app.asar');
console.log('  3) 放置 unpacked 文件 → <你的DSH安装目录>\\resources\\app.asar.unpacked\\' + REL);
console.log('  4) 启动后验：diag 日志 boot 标记 + @@term@@ 渲染 + 点击链');