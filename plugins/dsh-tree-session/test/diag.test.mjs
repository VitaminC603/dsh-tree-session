// diag 日志轮转 + 热路径降采样单测
// 背景：tree-diag.log 活跃期可长得很快，无轮转会只增不减。
// append 前 >1MB 滚动（.2 删、.1→.2、current→.1）；
// 高频低值行（title-sync ok / select begin/ok）降采样 1/5，ERR/give-up/失败行保留。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { diagLog, diagLogSampled, diagLogPath, DIAG_MAX_BYTES } from '../lib/diag.js';
import { useTempDshHome } from './_tmp-home.mjs';

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-diag-'));
}

// diag 隔离确定性测试——DSH_HOME 设定后 diagLog 落 <DSH_HOME>。
// 本文件不启用 useTempDshHome 顶层接线（逐测试自带 env 管理，实证不写生产日志）。
test('确定性：设置 DSH_HOME 后 diagLog 写入 <DSH_HOME>/tree-diag.log', () => {
  const home = tmpHome();
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    assert.equal(diagLogPath(), path.join(home, 'tree-diag.log'), 'diagLogPath=DSH_HOME/tree-diag.log');
    diagLog('fx-01', 'isolation-probe');
    const p = path.join(home, 'tree-diag.log');
    assert.ok(fs.existsSync(p), 'diag 日志落在 DSH_HOME 下');
    assert.ok(fs.readFileSync(p, 'utf8').includes('[fx-01] isolation-probe'), '行内容正确');
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('_tmp-home helper：useTempDshHome 设 env / cleanup 恢复原值并删目录（幂等）', () => {
  const prev = process.env.DSH_HOME;
  const cleanup = useTempDshHome();
  const dir = process.env.DSH_HOME;
  try {
    assert.ok(dir && dir.startsWith(path.join(os.tmpdir(), 'tree-test-')), `DSH_HOME=tree-test-* tmp 目录（实得 ${dir}）`);
    assert.ok(fs.existsSync(dir), 'tmp 目录已创建');
    diagLog('helper-probe', 'in-temp-home');
    assert.ok(fs.existsSync(path.join(dir, 'tree-diag.log')), 'diag 落 helper tmp 目录（隔离生效）');
  } finally {
    cleanup();
    assert.equal(process.env.DSH_HOME, prev, 'cleanup 恢复原 DSH_HOME');
    assert.ok(!fs.existsSync(dir), 'cleanup 删除 tmp 目录');
    cleanup(); // 二次调用幂等（exit 兜底钩子同款守卫）
  }
});

test('diagLog 轮转：>1MB → current→.1、.1→.2、.2 删、新 current 只含本次行', () => {
  const home = tmpHome();
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const p = diagLogPath();
    assert.equal(p, path.join(home, 'tree-diag.log'), 'dshHome() 走 DSH_HOME');
    // 预置：current 超阈值 + 旧 .1/.2 在位
    fs.writeFileSync(p, 'CUR'.repeat(Math.ceil((DIAG_MAX_BYTES + 100) / 3)), 'utf8');
    fs.writeFileSync(p + '.1', 'OLD1');
    fs.writeFileSync(p + '.2', 'OLD2');
    diagLog('probe', 'after-rotate');
    // .2（OLD2）被删；旧 .1（OLD1）升 .2；旧 current 升 .1；新 current 只有本次行
    assert.equal(fs.readFileSync(p + '.2', 'utf8'), 'OLD1', '.1→.2（OLD2 被删、OLD1 升 .2）');
    assert.equal(fs.readFileSync(p + '.1', 'utf8').startsWith('CUR'), true, '旧 current→.1');
    const cur = fs.readFileSync(p, 'utf8');
    assert.ok(cur.includes('[probe] after-rotate'), '新 current 只含轮转后的行');
    assert.ok(!cur.includes('CUR'), '轮转前内容已移走');
    assert.ok(fs.statSync(p).size < DIAG_MAX_BYTES, '新 current 在阈值内');
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('diagLog 轮转：≤阈值不滚动（无 .1 产生）', () => {
  const home = tmpHome();
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const p = diagLogPath();
    fs.writeFileSync(p, 'x'.repeat(1024));
    diagLog('probe', 'small');
    assert.ok(!fs.existsSync(p + '.1'), '未超阈值不轮转');
    const cur = fs.readFileSync(p, 'utf8');
    assert.ok(cur.includes('[probe] small'));
    assert.ok(cur.startsWith('x'.repeat(1024)), '小文件继续 append');
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('diagLogSampled 降采样：首条必留 + 每 5 条留 1（11 次调用留 3 行）', () => {
  const home = tmpHome();
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    const key = 'sample-test-' + Date.now(); // 唯一 key（计数 Map 模块级，避免测试间串扰）
    for (let i = 0; i < 11; i++) diagLogSampled(key, 5, 'hot', 'm' + i);
    const cur = fs.readFileSync(diagLogPath(), 'utf8').trim().split('\n');
    // 保留 n=1（首条）、n=5、n=10 → 3 行：m0、m4、m9
    assert.equal(cur.length, 3, `11 次降采样后留 3 行，实得 ${cur.length}`);
    assert.ok(cur[0].includes('[hot] m0'), '首条必留');
    assert.ok(cur[1].includes('[hot] m4'), '第 5 条留');
    assert.ok(cur[2].includes('[hot] m9'), '第 10 条留');
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
});