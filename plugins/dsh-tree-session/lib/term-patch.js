// dsh-tree-session · @@ 智能标记 host 补丁（dsh-term-patch 配方）探针 + 提示词双模开关依据

// 背景：「@@ 智能标记」的渲染变换由 host 补丁配方注入
// （app.asar 内 @deepseek-ai/dsh-client-ui-primitives lib/client.js 的 dshTermify，
// 见随包 INSTALL.md ）。补丁不在位时 @@词@@ 只是普通文本——提示词若仍
// 指示模型写 @@，产出的是裸符号污染。本模块探测补丁是否在位，供 tree-mode
// 人设节双模切换：patched → 智能标记指令开；unpatched/unknown →
// 指令关（改教 per-section terms fence chip 条指令，旁问走 chip 点击/划选右键）。

// 探测原理（纯读，零副作用；与补丁配方手术格式同源，见随包 INSTALL.md）：
//   asar = 16 字节头（offset 4 = headerSize，offset 12 = header json 长度 LE）
//          + header json + 数据区。补丁手术把目标条目改成 {"size":N,
//   "unpacked":true} 并把补丁文件放 app.asar.unpacked/<相对路径>，Electron 按
//   header 的 unpacked:true 重定向读取。故：
//   ① header 里目标条目 unpacked !== true → 文件仍从 asar 读出（pristine）→ unpatched；
//   ② unpacked === true → 读 app.asar.unpacked 下的补丁文件，含
//      [DSH-TERM-PATCH-BEGIN] 标记 → patched，否则 unpatched（marker 缺失=半套状态）。
//   锚定顺序：显式参数 > TREE_SESSION_ASAR（asar 全路径）> TREE_SESSION_DSH_RESOURCES
//   （resources 目录）> process.resourcesPath > execPath 同目录 resources/。
//   全部落空 → unknown（no-asar-anchor）。探针失败一律保守收敛 unpatched 语义
//  （调用方只认 state==='patched'）。

// Electron asar 读取 quirk：Electron 进程内 fs 被 asar patch，
// readFileSync(归档文件自身路径) 被解释为「归档内空相对路径」→ ENOENT "not found in
// <归档>"（tree-diag 实证）。plain node 无此问题（fixture 测试因此测不到）。解法=
// 直接读抛错时回退 spawn plain node 子进程读（子进程 fs 不被 patch）；子进程脚本自带
// 同构判定逻辑（header 解析/走树/unpacked 检查/marker），结果 JSON 回传。
// 测试钩子：options.forceChildReader=true 强制走子进程路径（plain node 下验子进程逻辑）。

// 生命周期：apply 时一次性探测并缓存（asar 手术要求 app 完全退出，运行期状态不会变）；
// 插件重载（set_plugin off/on / HMR）重跑 apply → 重新探测。DSH 升级还原 asar →
// 自动落回 unpatched；重打补丁+重启 → 自动回 patched——丝滑切换，零配置零人工。

// 前瞻注记：若上游 DSH 未来原生支持内联标记（route C 上游化落地），探针需扩展
// （查原生标记/版本门），否则原生能力在场时本探针仍判 unpatched（保守方向，不致错渲）。

// 纯函数模块：可单测（fixture asar 由测试构造）；不依赖 DSH 运行时。

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// 补丁手术目标（相对 asar 根）与注入函数体标记（随包 INSTALL.md 同源）。
export const REL_PATH = ['dsh', 'node_modules', '@deepseek-ai', 'dsh-client-ui-primitives', 'lib', 'client.js'];
export const PATCH_MARKER = '[DSH-TERM-PATCH-BEGIN]';

// 解析 asar header json（16 字节头格式见文件头注）。失败抛错由调用方收敛。
export function parseAsarHeader(buf) {
  if (!buf || buf.length < 16) throw new Error('asar-too-small');
  const jsonLen = buf.readUInt32LE(12);
  if (!Number.isFinite(jsonLen) || jsonLen <= 0 || jsonLen > 16 * 1024 * 1024) throw new Error('asar-header-jsonlen-invalid');
  const json = buf.subarray(16, 16 + jsonLen).toString('utf8');
  return JSON.parse(json);
}

// 按路径段走 header files 树；缺失返回 null。
// asar 结构：目录对象含 .files（名字→子条目映射），文件条目含 .size/.offset/.unpacked。
// 逐段：map[seg] 取条目；非末段须为目录（descend 进 entry.files），末段返回条目本体。
function walkEntry(root, segments) {
  let map = root && root.files;
  for (let i = 0; i < segments.length; i++) {
    if (!map || typeof map !== 'object') return null;
    const entry = map[segments[i]];
    if (!entry || typeof entry !== 'object') return null;
    if (i === segments.length - 1) return entry;
    map = entry.files;
  }
  return null;
}

// 直接读路径（plain node 上下文恒可用；Electron 宿主内归档自身读取抛 quirk 错）。
// 抛错 = 需要子进程回退；返回 {state,reason} = 判定完成。
function readStateDirect(asarPath) {
  const buf = fs.readFileSync(asarPath);
  const header = parseAsarHeader(buf);
  const entry = walkEntry(header, REL_PATH);
  if (!entry) return { state: 'unknown', reason: 'entry-missing' };
  if (entry.unpacked !== true) return { state: 'unpatched', reason: 'entry-packed' };
  const unpackedFile = path.join(path.dirname(asarPath), 'app.asar.unpacked', ...REL_PATH);
  let text;
  try { text = fs.readFileSync(unpackedFile, 'utf8'); } catch { return { state: 'unpatched', reason: 'unpacked-file-missing' }; }
  return text.includes(PATCH_MARKER)
    ? { state: 'patched', reason: 'ok' }
    : { state: 'unpatched', reason: 'marker-missing' };
}

// 子进程读脚本（plain node 执行，fs 不被 asar patch）。argv：[asar, ...REL_PATH, marker]。
// 判定逻辑与 readStateDirect 同构（刻意自包含——不 import 父模块，防递归/路径耦合）。
const CHILD_SCRIPT = [
  'const fs=require("fs"),path=require("path");',
  'const argv=process.argv.slice(1);',
  'const asar=argv[0];const rel=argv.slice(1,-1);const marker=argv[argv.length-1];',
  'const emit=(o)=>{console.log(JSON.stringify(o));process.exit(0);};',
  'try{',
  '  const buf=fs.readFileSync(asar);',
  '  if(!buf||buf.length<16)emit({state:"unknown",reason:"child:asar-too-small"});',
  '  const jsonLen=buf.readUInt32LE(12);',
  '  if(!(jsonLen>0&&jsonLen<=16777216))emit({state:"unknown",reason:"child:jsonlen-invalid"});',
  '  const header=JSON.parse(buf.subarray(16,16+jsonLen).toString("utf8"));',
  '  let map=header&&header.files,entry=null;',
  '  for(let i=0;i<rel.length;i++){',
  '    if(!map||typeof map!=="object"){entry=null;break;}',
  '    entry=map[rel[i]];',
  '    if(!entry||typeof entry!=="object"){entry=null;break;}',
  '    if(i<rel.length-1)map=entry.files;',
  '  }',
  '  if(!entry)emit({state:"unknown",reason:"child:entry-missing"});',
  '  if(entry.unpacked!==true)emit({state:"unpatched",reason:"child:entry-packed"});',
  '  const up=path.join(path.dirname(asar),"app.asar.unpacked",...rel);',
  '  let text;try{text=fs.readFileSync(up,"utf8");}catch(e){emit({state:"unpatched",reason:"child:unpacked-file-missing"});}',
  '  emit(text.includes(marker)?{state:"patched",reason:"child:ok"}:{state:"unpatched",reason:"child:marker-missing"});',
  '}catch(e){emit({state:"unknown",reason:"child:error "+((e&&e.message)||e)});}',
].join('');

// 子进程回退读：候选 node 可执行序=显式参 > env > PATH 'node' > 常见绝对路径；
// 逐个尝试（ENOENT 等 → 下一个）。结果 reason 带 child: 前缀供 diag 区分路径。
function readStateViaChild(asarPath, preferredNodeExe) {
  const cands = [];
  if (preferredNodeExe) cands.push(preferredNodeExe);
  if (typeof process !== 'undefined' && process.env && process.env.TREE_SESSION_NODE_EXE) cands.push(process.env.TREE_SESSION_NODE_EXE);
  cands.push('node');
  cands.push('C:\\Program Files\\nodejs\\node.exe');
  let lastErr = null;
  for (const exe of cands) {
    try {
      const out = execFileSync(exe, ['-e', CHILD_SCRIPT, asarPath, ...REL_PATH, PATCH_MARKER], { encoding: 'utf8', timeout: 8000, windowsHide: true });
      const parsed = JSON.parse(String(out).trim());
      return { state: parsed.state || 'unknown', reason: parsed.reason || 'child:no-output' };
    } catch (e) { lastErr = e; }
  }
  return { state: 'unknown', reason: `child-read-failed: ${(lastErr && lastErr.message) || lastErr}` };
}

// 锚定解析：返回 { asarPath } 或 null（全部锚落空）。
function resolveAsarPath(options = {}) {
  if (typeof options.asarPath === 'string' && options.asarPath) return options.asarPath;
  const envAsar = typeof process !== 'undefined' ? process.env && process.env.TREE_SESSION_ASAR : undefined;
  if (envAsar) return envAsar;
  const candidates = [];
  if (typeof options.resourcesDir === 'string' && options.resourcesDir) candidates.push(options.resourcesDir);
  const envRes = typeof process !== 'undefined' ? process.env && process.env.TREE_SESSION_DSH_RESOURCES : undefined;
  if (envRes) candidates.push(envRes);
  try {
    if (typeof process !== 'undefined' && process.resourcesPath) candidates.push(process.resourcesPath);
    if (typeof process !== 'undefined' && process.execPath) {
      // execPath 锚：Electron 系进程（main/utility）execPath=应用 exe；裸 node 跑测试时跳过。
      const exeBase = path.basename(process.execPath);
      if (!/^node(\.exe)?$/i.test(exeBase)) candidates.push(path.join(path.dirname(process.execPath), 'resources'));
    }
  } catch { /* 进程环境异常 → 只用已有候选 */ }
  for (const res of candidates) {
    const asar = path.join(res, 'app.asar');
    try { if (fs.existsSync(asar)) return asar; } catch { /* 探测性访问失败 → 下一候选 */ }
  }
  return null;
}

/**
 * 探测 dsh-term-patch @@ 补丁是否在位。
 * @returns {{ state: 'patched'|'unpatched'|'unknown', reason: string }}
 *   state==='patched' 当且仅当：header 条目 unpacked:true ∧ unpacked 文件在 ∧ 含标记。
 *   其余一切（含探针自身失败）收敛 unpatched/unknown——调用方按「非 patched 即关指令」消费。
 *   直接读抛错（Electron asar quirk 等）→ 自动子进程回退；options.forceChildReader 强制子进程。
 */
export function probeTermPatch(options = {}) {
  try {
    const asarPath = resolveAsarPath(options);
    if (!asarPath) return { state: 'unknown', reason: 'no-asar-anchor' };
    if (!options.forceChildReader) {
      try { return readStateDirect(asarPath); } catch { /* Electron asar quirk / 读失败 → 子进程回退 */ }
    }
    return readStateViaChild(asarPath, options.nodeExe);
  } catch (e) {
    return { state: 'unknown', reason: `probe-error: ${(e && e.message) || e}` };
  }
}

// 消费侧便捷判据：只有明确 patched 才开 @@ 指令。
export function isTermPatchActive(probeResult) {
  return !!(probeResult && probeResult.state === 'patched');
}