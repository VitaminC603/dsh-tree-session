// dsh-tree-session · 落盘诊断
// 本部署 ctx.logger 不落盘（desktop stdout 丢失）→ host 侧排障直写 tree-diag.log
// （与 client setDiag 同文件）。preset select/清扫静默失败曾全不可见（用户截图实证：
// 卡片会话 prompt 提 tree 工具但工具列表没有），补持久化通道。
// 路径收敛到 session-log-store 的 dshHome()（DSH_HOME 优先、
// 回退 ~/.dsh）——写死 os.homedir()/.dsh 则 DSH_HOME 非默认即诊断盲。
// 轮转——append 前检查文件大小，>1MB 滚动
// （.2 删、.1→.2、current→.1）。热路径降噪：高频低值行走
// diagLogSampled 降采样（ERR/give-up/失败行必须保留——排障依赖）。
import fs from 'node:fs';
import path from 'node:path';
import { dshHome } from './session-log-store.js';

export const DIAG_MAX_BYTES = 1024 * 1024; // 轮转阈值 1MB

export function diagLogPath() {
  return path.join(dshHome(), 'tree-diag.log');
}

// 轮转（append 前调用）：current>阈值 → .2 删、.1→.2、current→.1。失败静默
// （诊断通道失败不影响主链路；下次 append 再试）。
function rotateIfNeeded(p) {
  try {
    const st = fs.statSync(p);
    if (st.size <= DIAG_MAX_BYTES) return;
  } catch { return; } // 不存在/不可 stat → 无需轮转
  try { fs.rmSync(p + '.2', { force: true }); } catch { /* ignore */ }
  try { if (fs.existsSync(p + '.1')) fs.renameSync(p + '.1', p + '.2'); } catch { /* ignore */ }
  try { fs.renameSync(p, p + '.1'); } catch { /* ignore */ }
}

export function diagLog(tag, msg) {
  try {
    const p = diagLogPath();
    rotateIfNeeded(p);
    fs.appendFileSync(p, `[${new Date().toISOString()}] [${tag}] ${msg}\n`);
  } catch { /* 诊断通道失败不影响主链路 */ }
}

// 热路径降噪：降采样记录——key 计数，首条必留 + 每 every 条留 1。
// 适用：高频低值行（title-sync ok / select begin/ok）；ERR/give-up/失败行禁用本函数。
const sampleCounters = new Map(); // key → 计数
export function diagLogSampled(key, every, tag, msg) {
  try {
    const n = (sampleCounters.get(key) ?? 0) + 1;
    sampleCounters.set(key, n);
    if (n !== 1 && n % Math.max(1, every) !== 0) return;
    diagLog(tag, msg);
  } catch { /* ignore */ }
}
