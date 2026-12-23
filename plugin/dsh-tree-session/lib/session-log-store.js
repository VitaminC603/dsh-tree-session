// dsh-tree-session · 会话日志统一读取层

// 背景：会话日志读取碎片化——message-io 5 个读函数各自扫 ~/.dsh/sessions 目录、
// 各自解压/缓存（2 个无界缓存、3 个函数每次重解压）；路径写死 os.homedir()/.dsh（message-io×5、
// api×1、cascade、prune、diag、settings-section 共 9 处），DSH_HOME 非默认即全瞎。
// 热路径放大：tree-thinking 端点对所有工作区×树×节点调 readSessionThinking，成员端每 2s 轮询。

// 修正：单一 SessionLogStore——
//   - 根路径：DSH_HOME 环境变量优先、回退 ~/.dsh（所有硬编码调用方改走这里）；
//   - sid→path 索引缓存（TTL 5s；miss 强制重建保新建会话新鲜）+ miss 负缓存
//     （TTL 5s 内同 sid 不重扫——防不存在 sid 反复轮询的全目录重扫风暴）；
//   - (mtimeMs,size) 命中解析缓存 + LRU 上限 128（文件增长/变更即失效重解压）；
//   - 一次解压共享给 messages/events/turns/thinking（getSessionEvents 唯一解析入口）。
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import zlib from 'node:zlib';

export const LRU_CAP = 128;

// DSH 根目录：DSH_HOME 环境变量优先（DSH 本体同源），回退 ~/.dsh。
export function dshHome() {
  const h = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : '';
  return h || path.join(os.homedir(), '.dsh');
}

export function sessionsRootPath() {
  return path.join(dshHome(), 'sessions');
}

// ---- sid→path 索引（TTL 缓存；miss 强制重建）----
let indexCache = null; // {at:number, map:Map<sid,{file,mtimeMs,size}>}
const INDEX_TTL_MS = 5000;

// miss 负缓存——sid → miss 时刻戳。
// 无负缓存时 locateSession miss → buildIndex(true) 全目录重扫，对永远不存在的 sid
// 反复轮询（旁问小窗对未注册 sid 拉消息、客户端对非成员会话探测）会形成 350ms 级
// 全目录重扫风暴。故：TTL 5s 内同 sid miss 不强制重扫；过期后允许一次重扫
//（新建会话文件可见窗口 ≤ TTL）；invalidateIndex 即时清空负缓存。
const missCache = new Map();
const MISS_TTL_MS = 5000;

function buildIndex(force) {
  const now = Date.now();
  if (!force && indexCache && now - indexCache.at < INDEX_TTL_MS) return indexCache.map;
  const map = new Map();
  const root = sessionsRootPath();
  try {
    for (const slug of fs.readdirSync(root)) {
      let sids = [];
      try {
        sids = fs.readdirSync(path.join(root, slug), { withFileTypes: true })
          .filter((d) => d.isDirectory()).map((d) => d.name);
      } catch { continue; }
      for (const sid of sids) {
        const f = path.join(root, slug, sid, 'session.v4.jsonl.zstd');
        try { const st = fs.statSync(f); map.set(sid, { file: f, mtimeMs: st.mtimeMs, size: st.size }); } catch { /* stat 竞态 */ }
      }
    }
  } catch { /* 根目录不可读 */ }
  indexCache = { at: now, map };
  return map;
}

export function invalidateIndex() { indexCache = null; missCache.clear(); }

// 定位会话文件路径（找不到返回 null）。miss 时强制重建索引（新建会话文件立即可见），
// 但受 负缓存约束：同 sid 5s 内已 miss 过 → 直接 null 不重扫（防轮询风暴）。
export function locateSession(sid) {
  if (typeof sid !== 'string' || !sid) return null;
  let hit = buildIndex(false).get(sid);
  if (!hit) {
    const now = Date.now();
    const prevMiss = missCache.get(sid);
    if (prevMiss !== undefined && now - prevMiss < MISS_TTL_MS) return null; // 负缓存：TTL 内不重扫
    hit = buildIndex(true).get(sid);
    if (!hit) { missCache.set(sid, now); return null; }
  }
  missCache.delete(sid); // 命中 → 清负缓存条目（该 sid 后续不受负缓存影响）
  return hit.file;
}

// 会话文件 stat（不存在返回 null）。readSessionThinking 新鲜度判据用。
export function sessionFileStat(sid) {
  const f = locateSession(sid);
  if (!f) return null;
  try { return fs.statSync(f); } catch { return null; }
}

// 会话文件是否存在（cascade/prune/sessionExistsOnDisk 用）。
// sessionsRoot 可选覆盖（测试注入 tmp 根）；缺省走 DSH_HOME 感知的索引定位。
export function sessionFileExists(sid, sessionsRoot) {
  if (typeof sessionsRoot === 'string' && sessionsRoot) {
    try {
      for (const slug of fs.readdirSync(sessionsRoot)) {
        if (fs.existsSync(path.join(sessionsRoot, slug, sid, 'session.v4.jsonl.zstd'))) return true;
      }
    } catch { /* ignore */ }
    return false;
  }
  return locateSession(sid) !== null;
}

// ---- (mtimeMs,size) 解析缓存 + LRU ----
const parseCache = new Map(); // sid → {mtimeMs,size,events}

function lruGet(sid) {
  const v = parseCache.get(sid);
  if (v !== undefined) { parseCache.delete(sid); parseCache.set(sid, v); } // touch → 尾=最新
  return v;
}
function lruSet(sid, v) {
  parseCache.set(sid, v);
  while (parseCache.size > LRU_CAP) {
    const oldest = parseCache.keys().next().value;
    parseCache.delete(oldest);
  }
}

// 失效某会话解析缓存（写入路径/测试用）。
export function invalidateSession(sid) { parseCache.delete(sid); }

/**
 * 共享解压+解析：一次读取产出全部原始事件（messages/events/turns/thinking 共用）。
 * (mtimeMs,size) 命中即复用（文件未变）；变更/增长 → 重解压。无文件/解压失败返回 null。
 * @returns {Array<object>|null} 原始事件数组（每行一个 JSON 对象，含 type）
 */
export function getSessionEvents(sid) {
  if (typeof sid !== 'string' || !sid) return null;
  const file = locateSession(sid);
  if (!file) return null;
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const cached = lruGet(sid);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.events;
  let text;
  try { text = zlib.zstdDecompressSync(fs.readFileSync(file)).toString('utf8'); } catch { return null; }
  const events = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o && typeof o.type === 'string') events.push(o);
  }
  lruSet(sid, { mtimeMs: st.mtimeMs, size: st.size, events });
  return events;
}

// 测试/诊断：当前解析缓存条目数。
export function parseCacheSize() { return parseCache.size; }
