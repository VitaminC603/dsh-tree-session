// boot 竞态重试单测：服务未就绪→退避重试至就绪/放弃；per-sid 去重 reschedule。
import test from 'node:test';
import assert from 'node:assert/strict';
import { syncSessionTitle } from '../lib/session-title-sync.js';
import { useTempDshHome } from './_tmp-home.mjs';
// diag 隔离——DSH_HOME → tmp 目录，测试 diag 行不写生产 ~/.dsh/tree-diag.log（原理见 helper 头注）
useTempDshHome();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mockCtx() {
  const state = { rename: false, calls: [] };
  const ctx = {
    get: (name) => (name === 'sessionController'
      ? { rename: state.rename ? (arg) => { state.calls.push(arg); return Promise.resolve(); } : undefined }
      : undefined),
  };
  return { ctx, state };
}

test('服务未就绪 → 退避重试至就绪后同步成功', async () => {
  const { ctx, state } = mockCtx();
  await syncSessionTitle(ctx, 'session-aaaa1111-bbbb', '标题', { backoffs: [15, 15, 15, 15] });
  assert.equal(state.calls.length, 0, '首调服务未就绪不得立即调 rename');
  await sleep(20); // 第一档退避过、仍未就绪 → 已排下一档
  state.rename = true; // 某档期间服务就绪
  await sleep(60);
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].title, '标题');
  assert.ok(String(state.calls[0].sessionId).startsWith('session-aaaa1111'));
});

test('始终未就绪 → 上限后放弃（不无限重试），放弃后新调用重开链', async () => {
  const { ctx, state } = mockCtx();
  await syncSessionTitle(ctx, 'session-cccc2222-dddd', '标题', { backoffs: [10, 10, 10] });
  await sleep(80); // 三档退避走完 → give-up
  assert.equal(state.calls.length, 0);
  state.rename = true;
  await syncSessionTitle(ctx, 'session-cccc2222-dddd', '标题', { backoffs: [10] });
  await sleep(40);
  assert.equal(state.calls.length, 1);
});

test('per-sid 去重：重复调用只保留最新标题（reschedule 不叠链）', async () => {
  const { ctx, state } = mockCtx();
  await syncSessionTitle(ctx, 'session-eeee3333-ffff', '旧标题', { backoffs: [30] });
  await sleep(10);
  await syncSessionTitle(ctx, 'session-eeee3333-ffff', '新标题', { backoffs: [30] });
  state.rename = true;
  await sleep(60);
  assert.equal(state.calls.length, 1, '单链');
  assert.equal(state.calls[0].title, '新标题', '最新标题赢');
});

test('空标题/空 sid 直接跳过（不占重试链）', async () => {
  const { ctx, state } = mockCtx();
  state.rename = true;
  await syncSessionTitle(ctx, '', '标题', { backoffs: [10] });
  await syncSessionTitle(ctx, 'session-gggg4444-hhhh', '   ', { backoffs: [10] });
  await sleep(40);
  assert.equal(state.calls.length, 0);
});