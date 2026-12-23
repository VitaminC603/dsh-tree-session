// /会话日志层单测：
// ① readSessionTurnEnded「最后一个 turn 是否 completed」（turn/start..turn/end 配对，
//    最后一个未闭合 turn=未结束；some(turn/end) 复用会话再追问会误判已结束）；
// ② session-log-store：DSH_HOME 优先路径、(mtimeMs,size) 缓存失效、LRU、共享解压；
// ③ readSessionThinking：open turn + mtime 新鲜=思考中。
// 用 process.env.DSH_HOME 注入 tmp 根（session-log-store 的 dshHome() 每次调用读取）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  readSessionMessages, readSessionTurnEnded, readSessionThinking, readSessionRawEvents, readSessionLogEvents,
} from '../lib/message-io.js';
import { invalidateIndex, parseCacheSize, dshHome, sessionsRootPath, LRU_CAP, locateSession } from '../lib/session-log-store.js';

const ORIG_HOME = process.env.DSH_HOME;

function useHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tree-sls-'));
  process.env.DSH_HOME = home;
  invalidateIndex();
  return home;
}
function restoreHome() {
  if (ORIG_HOME === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = ORIG_HOME;
  invalidateIndex();
}

function writeLog(home, sid, lines) {
  const dir = path.join(home, 'sessions', '--test-slug--', sid);
  fs.mkdirSync(dir, { recursive: true });
  const buf = lines.map((l) => JSON.stringify(l)).join('\n');
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(buf, 'utf8')));
}

const turnStart = (t) => ({ type: 'turn/start', time: t });
const turnEnd = (t) => ({ type: 'turn/end', time: t });
const userMsg = (text, t) => ({ type: 'user/message', time: t, surfaceOp: 'append', data: { content: [{ type: 'text', text }] } });
const asstMsg = (text, t) => ({ type: 'assistant/message', time: t, surfaceOp: 'append', data: { message: { content: [{ type: 'text', text }] } } });

test('readSessionTurnEnded：最后一个 turn completed 语义（多 turn 配对）', () => {
  const home = useHome();
  try {
    // ① 单 turn 已闭合 → true
    writeLog(home, 'sid-ended', [turnStart(1), userMsg('q', 2), asstMsg('a', 3), turnEnd(4)]);
    assert.equal(readSessionTurnEnded('sid-ended'), true, '闭合 turn → 已结束');
    // ② 闭合 turn + 新 open turn（复用会话再追问）→ false（核心修复点）
    writeLog(home, 'sid-reuse', [turnStart(1), userMsg('q1', 2), asstMsg('a1', 3), turnEnd(4), turnStart(5), userMsg('q2', 6)]);
    assert.equal(readSessionTurnEnded('sid-reuse'), false, '最后一个 turn 未闭合 → 未结束（否则会误判 true）');
    // ③ 无任何 turn 事件（纯消息）→ false（无结束记录）
    writeLog(home, 'sid-noturn', [userMsg('q', 1), asstMsg('a', 2)]);
    assert.equal(readSessionTurnEnded('sid-noturn'), false, '无 turn 事件 → 未结束');
    // ④ open turn（只有 turn/start）→ false
    writeLog(home, 'sid-open', [turnStart(1), userMsg('q', 2)]);
    assert.equal(readSessionTurnEnded('sid-open'), false, 'open turn → 未结束');
    // ⑤ 两个闭合 turn → true
    writeLog(home, 'sid-two', [turnStart(1), userMsg('q1', 2), turnEnd(3), turnStart(4), userMsg('q2', 5), turnEnd(6)]);
    assert.equal(readSessionTurnEnded('sid-two'), true, '最后 turn 闭合 → 已结束');
    // ⑥ 文件不存在 → false
    assert.equal(readSessionTurnEnded('sid-ghost'), false, '无文件 → false');
  } finally { restoreHome(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('DSH_HOME 优先：dshHome/sessionsRootPath 读环境变量', () => {
  const home = useHome();
  try {
    assert.equal(dshHome(), home, 'dshHome=DSH_HOME');
    assert.equal(sessionsRootPath(), path.join(home, 'sessions'));
    writeLog(home, 'sid-home', [userMsg('hi', 1)]);
    const msgs = readSessionMessages('sid-home');
    assert.ok(Array.isArray(msgs) && msgs.length === 1 && msgs[0].text === 'hi', 'DSH_HOME 下读到消息');
  } finally { restoreHome(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('缓存失效：文件增长（mtime/size 变）→ 重读见新内容；共享解压', () => {
  const home = useHome();
  try {
    const sid = 'sid-grow';
    writeLog(home, sid, [userMsg('第一问', 1), asstMsg('第一答', 2)]);
    const m1 = readSessionMessages(sid);
    assert.equal(m1.length, 2);
    // 追加一轮（文件增长）→ 缓存按 (mtimeMs,size) 失效应重解压
    // 确保 mtime 变化：写入不同内容
    writeLog(home, sid, [userMsg('第一问', 1), asstMsg('第一答', 2), userMsg('第二问', 3), asstMsg('第二答', 4)]);
    const m2 = readSessionMessages(sid);
    assert.equal(m2.length, 4, '文件增长后重读见新内容（缓存失效）');
    // readSessionRawEvents 与 readSessionMessages 共享同一次解析（getSessionEvents）
    const raw = readSessionRawEvents(sid);
    assert.ok(Array.isArray(raw) && raw.length >= 4, 'raw events 共享解析');
  } finally { restoreHome(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('LRU 上限：解析缓存条目不超 LRU_CAP', () => {
  const home = useHome();
  try {
    const n = LRU_CAP + 20;
    for (let i = 0; i < n; i++) {
      const sid = `sid-lru-${String(i).padStart(4, '0')}`;
      writeLog(home, sid, [userMsg('q', i)]);
      readSessionMessages(sid);
    }
    assert.ok(parseCacheSize() <= LRU_CAP, `缓存条目 ${parseCacheSize()} ≤ ${LRU_CAP}`);
  } finally { restoreHome(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('locateSession 负缓存：不存在 sid 连续 10 次只 1 次强制重扫（防轮询重扫风暴）', () => {
  const home = useHome();
  fs.mkdirSync(path.join(home, 'sessions'), { recursive: true }); // 空 sessions 根
  const sessionsRoot = sessionsRootPath();
  // 计数 sessions 根目录的全目录扫描（buildIndex 每次 = 1 次根 readdir）
  const origReaddir = fs.readdirSync;
  let rootScans = 0;
  fs.readdirSync = function patched(...args) {
    if (args[0] === sessionsRoot) rootScans += 1;
    return origReaddir.apply(fs, args);
  };
  try {
    const sid = 'session-never-exists-xyz';
    // 第 1 次（冷启动）：初始建索引（1 扫）+ miss 强制重建（1 扫）= 2 扫；
    // 强制重扫（buildIndex(true)）共 1 次。
    assert.equal(locateSession(sid), null);
    const afterFirst = rootScans;
    assert.equal(afterFirst, 2, '冷启动：初始建索引 + 1 次强制重扫');
    // 第 2-10 次：负缓存 TTL 内拦截全部重扫尝试（0 新扫描——否则每次 miss 都全目录重扫）
    for (let i = 0; i < 9; i++) assert.equal(locateSession(sid), null);
    assert.equal(rootScans, afterFirst, '第 2-10 次：负缓存拦截，0 新扫描');
    // invalidateIndex 清负缓存（新建会话可见性不被负缓存锁死）：清后首次调用重新强制重扫
    invalidateIndex();
    locateSession(sid);
    assert.ok(rootScans > afterFirst, 'invalidateIndex 清负缓存后可见性恢复');
    // 命中路径清负缓存条目：真实会话文件创建后（未经 invalidate）首次查询即命中
    const realSid = 'sid-real-after-miss';
    writeLog(home, realSid, [userMsg('q', 1)]);
    assert.ok(locateSession(realSid), '真实会话定位命中（负缓存不误伤未 miss 过的 sid）');
    assert.equal(locateSession(realSid), locateSession(realSid), '重复定位稳定');
  } finally {
    fs.readdirSync = origReaddir;
    restoreHome(); fs.rmSync(home, { recursive: true, force: true });
  }
});

test('readSessionThinking：open turn + mtime 新鲜=思考中；闭合/陈旧=false', () => {
  const home = useHome();
  try {
    // open turn + 新鲜 → true
    writeLog(home, 'sid-think', [turnStart(Date.now() - 1000), userMsg('q', Date.now() - 500)]);
    assert.equal(readSessionThinking('sid-think', 15000), true, 'open turn + 新鲜 → 思考中');
    // 闭合 turn → false
    writeLog(home, 'sid-idle', [turnStart(Date.now() - 5000), userMsg('q', Date.now() - 4000), turnEnd(Date.now() - 3000)]);
    assert.equal(readSessionThinking('sid-idle', 15000), false, '闭合 turn → 非思考');
    // open turn 但 mtime 陈旧 → false（死 turn 残留）
    const sidStale = 'sid-stale';
    writeLog(home, sidStale, [turnStart(1), userMsg('q', 2)]);
    // 把 mtime 改旧（utimeMs 第二参=mtime）
    const f = path.join(home, 'sessions', '--test-slug--', sidStale, 'session.v4.jsonl.zstd');
    const old = (Date.now() - 60000) / 1000;
    fs.utimesSync(f, old, old);
    assert.equal(readSessionThinking(sidStale, 15000), false, 'mtime 陈旧 → 非思考');
  } finally { restoreHome(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('readSessionLogEvents：缺 time 保持 null（「null=不可判定」延伸，不再 Date.now() 回退）', () => {
  const home = useHome();
  try {
    const sid = 'sid-notime';
    writeLog(home, sid, [
      { type: 'user/message', surfaceOp: 'append', data: { content: [{ type: 'text', text: '无时间问题' }] } },
      userMsg('有时间回答', 100),
      { type: 'tool/call', data: { name: 'read', arguments: '{}' } }, // tool/call 无 surfaceOp/time
    ]);
    const evs = readSessionLogEvents(sid);
    assert.ok(Array.isArray(evs) && evs.length === 3, '三事件全收（tool/call 不过 surfaceOp 滤）');
    assert.equal(evs[0].time, null, '缺 time → null（不可判定）');
    assert.equal(evs[1].time, 100, '有 time → 原值');
    assert.equal(evs[2].time, null, 'tool/call 缺 time → null');
    assert.equal(evs[0].data.content[0].text, '无时间问题', 'log 序 1');
    assert.equal(evs[1].data.content[0].text, '有时间回答', 'log 序 2');
    assert.equal(evs[2].data.name, 'read', 'log 序 3（tool/call）');
    // 两次读取时间一致（旧 Date.now() 回退则两次不同）
    const again = readSessionLogEvents(sid);
    assert.equal(again[0].time, evs[0].time, '重复读取确定性');
  } finally { restoreHome(); fs.rmSync(home, { recursive: true, force: true }); }
});
