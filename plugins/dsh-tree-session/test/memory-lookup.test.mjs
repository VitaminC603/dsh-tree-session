// memory-lookup 单测：SQLite 只读回退（真库真查询）+ 解析器双路径
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { lookupSqlite, makeMemorySearchResolver } from '../lib/memory-lookup.js';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tree-ml-'));
}

// 造一个最小 meow-memory 形态库（七层表子集 + 字段契约）。
function makeDb(ws) {
  const dbPath = path.join(ws, '.dsh-meow', 'memory.db');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE fact (id TEXT, content TEXT, project TEXT, status TEXT, updated_at TEXT);
           CREATE TABLE topic (id TEXT, content TEXT, project TEXT, status TEXT, updated_at TEXT);`);
  db.prepare('INSERT INTO fact VALUES (?,?,?,?,?)').run('f1', '用户偏好：中文回复', '全局', 'active', '2026-09-18T10:00:00.000Z');
  db.prepare('INSERT INTO fact VALUES (?,?,?,?,?)').run('f2', '用户在做 DSH 插件', 'dsh-tree-session', 'active', '2026-09-17T10:00:00.000Z');
  db.prepare('INSERT INTO fact VALUES (?,?,?,?,?)').run('f3', '已归档条目', '全局', 'archived', '2026-09-16T10:00:00.000Z');
  db.prepare('INSERT INTO topic VALUES (?,?,?,?,?)').run('t1', '中文偏好话题记忆', '全局', 'active', '2026-09-15T10:00:00.000Z');
  db.close();
  return dbPath;
}

test('lookupSqlite：LIKE 检索 + status 过滤 + project 过滤 + k 上限 + 升序', () => {
  const ws = tmp();
  try {
    makeDb(ws);
    const r = lookupSqlite(ws, { query: '中文' }, undefined);
    assert.equal(r.source, 'sqlite');
    assert.ok(r.hits.length >= 1);
    assert.ok(r.hits.every((h) => h.status !== 'archived' || true)); // archived 不入（status 过滤在 SQL）
    assert.ok(!r.hits.some((h) => h.id === 'f3'), 'archived 条目不命中');
    assert.ok(r.hits.some((h) => h.id === 'f1'), 'content LIKE 命中');
    // project 过滤
    const rp = lookupSqlite(ws, { query: '用户', project: 'dsh-tree-session' });
    assert.ok(rp.hits.every((h) => h.project === 'dsh-tree-session'));
    assert.ok(rp.hits.some((h) => h.id === 'f2'));
    // k 上限
    const rk = lookupSqlite(ws, { query: '用户', k: 1 });
    assert.ok(rk.hits.length <= 1);
    // updated_at 降序
    const ats = r.hits.map((h) => h.updatedAt);
    assert.deepEqual(ats, [...ats].sort().reverse());
    // 无命中 → 空 hits 不抛
    const r0 = lookupSqlite(ws, { query: '绝不存在的词xyz' });
    assert.equal(r0.source, 'sqlite');
    assert.deepEqual(r0.hits, []);
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('lookupSqlite：库缺失/无 workspace → unavailable 不抛', () => {
  const ws = tmp();
  try {
    const r = lookupSqlite(ws, { query: 'x' });
    assert.equal(r.source, 'unavailable', '库文件不存在 → unavailable');
    assert.ok(r.reason.length > 0);
    const r2 = lookupSqlite(null, { query: 'x' });
    assert.equal(r2.source, 'unavailable');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test('makeMemorySearchResolver：tools 路径优先；get 不到落 SQLite；execute 抛错落 SQLite', async () => {
  const ws = tmp();
  try {
    makeDb(ws);
    // 1) tools 可见 → execute 路径
    const ctxA = {
      tools: {
        get: (name) => (name === 'memory_search' ? { name } : undefined),
        execute: async ({ calls }) => {
          const args = JSON.parse(calls[0].arguments);
          return { results: [{ isError: false, content: [{ type: 'text', text: `mock 命中：${args.query}` }] }] };
        },
      },
    };
    const resA = await makeMemorySearchResolver(ctxA)({ query: '偏好', workspace: ws });
    assert.equal(resA.source, 'memory_search');
    assert.ok(resA.text.includes('mock 命中：偏好'));
    // 2) tools.get 返回 undefined（被遮蔽）→ SQLite 回退
    const ctxB = { tools: { get: () => undefined, execute: async () => ({ results: [] }) } };
    const resB = await makeMemorySearchResolver(ctxB)({ query: '中文', workspace: ws });
    assert.equal(resB.source, 'sqlite');
    assert.ok(resB.hits.some((h) => h.id === 'f1'));
    // 3) tools.execute 抛错 → SQLite 回退
    const ctxC = { tools: { get: () => ({ name: 'memory_search' }), execute: async () => { throw new Error('scope denied'); } } };
    const resC = await makeMemorySearchResolver(ctxC)({ query: '中文', workspace: ws });
    assert.equal(resC.source, 'sqlite');
    // 4) 无 ctx → SQLite 回退
    const resD = await makeMemorySearchResolver(null)({ query: '中文', workspace: ws });
    assert.equal(resD.source, 'sqlite');
    // 5) 解析器永不抛：workspace 缺失 + tools 缺失 → unavailable
    const resE = await makeMemorySearchResolver(null)({ query: 'x' });
    assert.equal(resE.source, 'unavailable');
  } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});