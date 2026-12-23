// term-patch.js 单测：fixture asar 构造 + 探针六态 + 消费判据。
// asar 头格式与补丁配方手术同源（随包 INSTALL.md：offset 4 = headerSize，offset 12 = json 长度 LE）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probeTermPatch, isTermPatchActive, parseAsarHeader, PATCH_MARKER, REL_PATH } from '../lib/term-patch.js';

// 构造最小 fixture asar：16 字节头 + header json（数据区空——探针不读数据区）。
// files 树按 REL_PATH 程序化生成（单一事实源，免手数嵌套括号）。
function buildAsar(dir, entry) {
  fs.mkdirSync(dir, { recursive: true });
  const root = { files: {} };
  let node = root;
  for (const seg of REL_PATH.slice(0, -1)) {
    node.files[seg] = { files: {} };
    node = node.files[seg];
  }
  node.files[REL_PATH[REL_PATH.length - 1]] = entry;
  const jsonBuf = Buffer.from(JSON.stringify(root), 'utf8');
  const header = Buffer.alloc(16);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(4 + jsonBuf.length, 4);
  header.writeUInt32LE(4 + jsonBuf.length, 8);
  header.writeUInt32LE(jsonBuf.length, 12);
  fs.writeFileSync(path.join(dir, 'app.asar'), Buffer.concat([header, jsonBuf]));
}

// 写 unpacked 补丁文件（marker 可选）。
function writeUnpacked(resourcesDir, text) {
  const p = path.join(resourcesDir, 'app.asar.unpacked', ...REL_PATH);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}

function withEnvIsolated(fn) {
  const saved = { asar: process.env.TREE_SESSION_ASAR, res: process.env.TREE_SESSION_DSH_RESOURCES };
  delete process.env.TREE_SESSION_ASAR;
  delete process.env.TREE_SESSION_DSH_RESOURCES;
  try { return fn(); } finally {
    if (saved.asar !== undefined) process.env.TREE_SESSION_ASAR = saved.asar;
    if (saved.res !== undefined) process.env.TREE_SESSION_DSH_RESOURCES = saved.res;
  }
}

test('probeTermPatch: unpacked+marker → patched', () => withEnvIsolated(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-patched-'));
  try {
    buildAsar(dir, { size: 100, unpacked: true });
    writeUnpacked(dir, `// ${PATCH_MARKER} host 补丁\nfunction dshTermify(root) { return root; }\n`);
    const r = probeTermPatch({ resourcesDir: dir });
    assert.equal(r.state, 'patched');
    assert.equal(r.reason, 'ok');
    assert.ok(isTermPatchActive(r));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test('probeTermPatch: 条目仍 packed（未手术/已回滚）→ unpatched entry-packed', () => withEnvIsolated(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-packed-'));
  try {
    buildAsar(dir, { size: 100 }); // 无 unpacked 标记
    const r = probeTermPatch({ resourcesDir: dir });
    assert.equal(r.state, 'unpatched');
    assert.equal(r.reason, 'entry-packed');
    assert.ok(!isTermPatchActive(r));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test('probeTermPatch: unpacked 文件缺 marker → unpatched marker-missing', () => withEnvIsolated(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-nomarker-'));
  try {
    buildAsar(dir, { size: 100, unpacked: true });
    writeUnpacked(dir, 'function pristineClientJs() {}\n');
    const r = probeTermPatch({ resourcesDir: dir });
    assert.equal(r.state, 'unpatched');
    assert.equal(r.reason, 'marker-missing');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test('probeTermPatch: header unpacked 但文件缺失 → unpatched unpacked-file-missing', () => withEnvIsolated(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-nofile-'));
  try {
    buildAsar(dir, { size: 100, unpacked: true }); // 不写 unpacked 文件
    const r = probeTermPatch({ resourcesDir: dir });
    assert.equal(r.state, 'unpatched');
    assert.equal(r.reason, 'unpacked-file-missing');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test('probeTermPatch: header 缺目标条目 → unknown entry-missing', () => withEnvIsolated(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-noentry-'));
  try {
    // 只造到 @deepseek-ai 层，缺 dsh-client-ui-primitives 条目。
    const root = { files: { dsh: { files: { node_modules: { files: { '@deepseek-ai': { files: {} } } } } } } };
    const jsonBuf = Buffer.from(JSON.stringify(root), 'utf8');
    const header = Buffer.alloc(16);
    header.writeUInt32LE(4, 0);
    header.writeUInt32LE(4 + jsonBuf.length, 4);
    header.writeUInt32LE(4 + jsonBuf.length, 8);
    header.writeUInt32LE(jsonBuf.length, 12);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'app.asar'), Buffer.concat([header, jsonBuf]));
    const r = probeTermPatch({ resourcesDir: dir });
    assert.equal(r.state, 'unknown');
    assert.equal(r.reason, 'entry-missing');
    assert.ok(!isTermPatchActive(r));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test('probeTermPatch: 无 asar 锚（空目录）→ unknown no-asar-anchor', () => withEnvIsolated(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-empty-'));
  try {
    const r = probeTermPatch({ resourcesDir: dir });
    assert.equal(r.state, 'unknown');
    assert.equal(r.reason, 'no-asar-anchor');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));

test('probeTermPatch: TREE_SESSION_ASAR 环境变量锚 + 显式 asarPath 优先', () => {
  const saved = { asar: process.env.TREE_SESSION_ASAR };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-env-'));
  try {
    buildAsar(dir, { size: 100, unpacked: true });
    writeUnpacked(dir, `// ${PATCH_MARKER}\n`);
    process.env.TREE_SESSION_ASAR = path.join(dir, 'app.asar');
    const r1 = probeTermPatch();
    assert.equal(r1.state, 'patched', 'env 锚生效');
    // 显式 asarPath 压过 env：指向不存在的 asar → 读取失败收敛 unknown。
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-env2-'));
    const r2 = probeTermPatch({ asarPath: path.join(empty, 'app.asar') });
    assert.equal(r2.state, 'unknown');
    fs.rmSync(empty, { recursive: true, force: true });
  } finally {
    if (saved.asar !== undefined) process.env.TREE_SESSION_ASAR = saved.asar; else delete process.env.TREE_SESSION_ASAR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('parseAsarHeader: 合法头解析 / 过小 / jsonLen 非法均抛', () => {
  const jsonBuf = Buffer.from(JSON.stringify({ files: {} }), 'utf8');
  const header = Buffer.alloc(16);
  header.writeUInt32LE(jsonBuf.length, 12);
  const buf = Buffer.concat([header, jsonBuf]);
  assert.deepEqual(parseAsarHeader(buf), { files: {} });
  assert.throws(() => parseAsarHeader(Buffer.alloc(8)), /asar-too-small/);
  const bad = Buffer.alloc(16);
  bad.writeUInt32LE(99 * 1024 * 1024, 12);
  assert.throws(() => parseAsarHeader(bad), /jsonlen-invalid/);
});

test('isTermPatchActive: 只有 patched 为 true', () => {
  assert.ok(isTermPatchActive({ state: 'patched' }));
  assert.ok(!isTermPatchActive({ state: 'unpatched' }));
  assert.ok(!isTermPatchActive({ state: 'unknown' }));
  assert.ok(!isTermPatchActive(null));
  assert.ok(!isTermPatchActive(undefined));
});

// ----  Electron asar quirk 回退：forceChildReader 子进程路径 ----
// 宿主实证：Electron 内 readFileSync(归档自身) → ENOENT 空路径错；子进程（plain node fs）正常。
// plain node 测试环境直接读恒可用，故用 forceChildReader 强制验证子进程判定逻辑同构。
test('forceChildReader: 子进程路径判定与直接读同构（patched/entry-packed/entry-missing）', () => withEnvIsolated(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-child-'));
  try {
    // patched fixture
    buildAsar(dir, { size: 100, unpacked: true });
    writeUnpacked(dir, `// ${PATCH_MARKER}\n`);
    const r1 = probeTermPatch({ resourcesDir: dir, forceChildReader: true });
    assert.equal(r1.state, 'patched', 'child: patched fixture');
    assert.match(r1.reason, /^child:/, 'reason 带 child: 前缀（diag 可辨路径）');
    // packed fixture（同目录重建 asar，去掉 unpacked 标记与文件）
    fs.rmSync(path.join(dir, 'app.asar.unpacked'), { recursive: true, force: true });
    buildAsar(dir, { size: 100 });
    const r2 = probeTermPatch({ resourcesDir: dir, forceChildReader: true });
    assert.equal(r2.state, 'unpatched');
    assert.equal(r2.reason, 'child:entry-packed');
    // 缺条目 fixture
    const root = { files: { dsh: { files: {} } } };
    const jsonBuf = Buffer.from(JSON.stringify(root), 'utf8');
    const header = Buffer.alloc(16);
    header.writeUInt32LE(4 + jsonBuf.length, 4);
    header.writeUInt32LE(4 + jsonBuf.length, 8);
    header.writeUInt32LE(jsonBuf.length, 12);
    fs.writeFileSync(path.join(dir, 'app.asar'), Buffer.concat([header, jsonBuf]));
    const r3 = probeTermPatch({ resourcesDir: dir, forceChildReader: true });
    assert.equal(r3.state, 'unknown');
    assert.equal(r3.reason, 'child:entry-missing');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}));