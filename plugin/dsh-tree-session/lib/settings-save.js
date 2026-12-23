// dsh-tree-session · 设置保存端点（保存面归 root 级入口持有）

// 官方保存路（dsh-doc references/configuration.md）：configEditor.edit(entry, change)。
//   entry 必须是**可寻址组合项**——configEditor.entries() = loader.entries() 按
//   parent fiber='include' 过滤 + id 去重（dsh-config-editor src/index.ts entries()）。
//   预设栈嵌套行 'tree-tools' 父 fiber 非 include，entries()/loader 扫描永不命中；
//   apply 期捕获的 fiber.entry 重建后又 stale——问题不在解析源，在行结构。
//   config 之家=root 级 'tree-session' 行（cordis.patch.yml）。

// entry 请求时实时解析（不在 apply 期捕获）：editor.synchronize() 以
// entries().includes(entry)（对象同一性）校验，loader 调和重建后旧对象即失效。
// change 收行完整 config（current=该行进位组合 config）+ inherited（写入目标层之下的值），
// 返新完整 config；editor 校验（fiber schema）/序列化写 profile patch/拒上层覆写值，
// 拒绝如实上报用户（configuration.md：report a rejection instead of claiming saved）。

// diag 直写文件（ctx.logger 不落盘老坑复现）；ESM 静态 import——在 ESM
// 模块里 require('node:fs') 得 undefined，异常被静默吞掉，diag 候选 id 行三轮没落盘。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SETTINGS_ENTRY_ID = 'tree-session';

function diag(line) {
  try {
    const file = process.env.TREE_DIAG_FILE || path.join(os.homedir(), '.dsh', 'tree-diag.log');
    fs.appendFileSync(file, `[${new Date().toISOString()}] [dsh-tree-session] ${line}\n`);
  } catch { /* diag 失败不阻断保存路 */ }
}

// 注册 tree-settings-save 端点（client rpc 'tree-settings-save' → /api/tree-session/tree-settings-save）。
// connection/configEditor 任一缺失 → 只记日志不注册（保存面报拒因，其余功能不受影响）。
// onSaved 回调——editor.edit 成功后调用（index.js 注入
// configManager.invalidateLive：主动失效 live 缓存，下一次配置读即新值，不等 TTL）。
export function registerSettingsSave(ctx, { logger, onSaved = null } = {}) {
  try {
    const conn = (ctx.get && ctx.get('connection')) || ctx.connection;
    const editor = (ctx.get && ctx.get('configEditor')) || ctx.configEditor;
    if (!conn || typeof conn.fetch?.register !== 'function' || !editor || typeof editor.edit !== 'function') {
      logger?.info?.('[dsh-tree-session] configEditor/connection 未就绪——tree-settings-save 未注册（保存面将报拒因）');
      return () => {};
    }
    const dispose = conn.fetch.register({
      path: '/api/tree-session/tree-settings-save',
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        let envelope;
        try { envelope = await request.json(); } catch { return new Response('invalid JSON', { status: 400 }); }
        if (!envelope || envelope.type !== 'client-request' || typeof envelope.rpcId !== 'string' || envelope.method !== 'tree-session/tree-settings-save') {
          return new Response('invalid RPC envelope', { status: 400 });
        }
        const values = envelope.payload && typeof envelope.payload.values === 'object' ? envelope.payload.values : {};
        let reply;
        try {
          const entries = typeof editor.entries === 'function' ? Array.from(editor.entries()) : [];
          const entry = entries.find((e) => e && e.options && e.options.id === SETTINGS_ENTRY_ID) || null;
          if (!entry) {
            const ids = entries.map((e) => e && e.options && e.options.id).filter(Boolean).join(',');
            diag(`save miss ${SETTINGS_ENTRY_ID} entry; editor ids: ${ids}`);
            reply = { ok: false, error: `config entry ${SETTINGS_ENTRY_ID} 不可用（entries 扫描未命中，见 tree-diag 候选 id）`, code: 'entry_gone' };
          } else {
            await editor.edit(entry, (current) => Object.assign({}, (current && typeof current === 'object') ? current : {}, values));
            // 保存成功 → 主动失效 live 缓存（失效失败不阻塞保存回执）。
            if (typeof onSaved === 'function') { try { onSaved(); } catch { /* ignore */ } }
            reply = { ok: true, value: { ok: true } };
          }
        } catch (e) {
          const message = String((e && e.message) || e);
          diag(`save rejected: ${message}`);
          reply = { ok: false, error: message, code: 'settings_save_rejected' };
        }
        return Response.json({ type: 'server-response', rpcId: envelope.rpcId, result: { ok: true, value: reply } });
      },
    });
    if (typeof dispose === 'function') ctx.effect?.(() => dispose);
    return () => { try { dispose?.(); } catch { /* ignore */ } };
  } catch (e) {
    logger?.warn?.(`[dsh-tree-session] tree-settings-save 注册失败：${e?.message ?? e}`);
    return () => {};
  }
}
