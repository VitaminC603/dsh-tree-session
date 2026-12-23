// dsh-tree-session · 测试 diag 隔离 helper
// 背景：测试调真函数（runDigest/sideask/select/title-sync 等）时 diagLog 写真实
// ~/.dsh/tree-diag.log——已实证 digest 等 Temp 工作区轨迹污染生产日志。起该
// 日志是带轮转的一等诊断资产，测试噪声稀释排障信噪比。
// 原理：diag.js diagLogPath()→session-log-store dshHome() 在**调用时**读
// process.env.DSH_HOME（非 import 时缓存——grep 实证 lib 全部调用点在函数体内）；
// ESM import 先提升求值，测试文件顶层语句设置 env 早于一切 test 回调执行。
// node --test 每文件独立进程，env 不跨文件泄漏。
// 用法（测试文件顶层）：
//   import { useTempDshHome } from './_tmp-home.mjs';
//   useTempDshHome(); // 或 const cleanup = useTempDshHome(); 显式控制清理时机
// 返回清理函数（恢复原 DSH_HOME + 删 tmp 目录，幂等）；helper 内部已挂
// process 'exit' 兜底清理，调用方不接线也不残留。
// 注意：断言 dshHome 回退行为（无 DSH_HOME 时 ~/.dsh）的测试文件不启用本 helper
// 。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function useTempDshHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-test-'));
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = dir;
  let done = false;
  const cleanup = () => {
    if (done) return;
    done = true;
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  };
  process.once('exit', cleanup); // 兜底：调用方未显式调用 cleanup 也不残留 tmp 目录
  return cleanup;
}