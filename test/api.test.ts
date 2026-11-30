import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../server/app.ts';
import { formatShanghaiInput } from '../server/time.ts';

const TOKEN = 'act.api-test-token-value';
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

test('账号、作品、多平台任务和授权码换令牌', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gaotai-api-'));
  const started = createApp({
    dataDir: dir,
    sessionSecret: 'test-session-secret-value',
    autoRun: true,
    fetchImpl: async (input, init) => {
      const url = String(input);
      assert.match(url, /oauth\/access_token/);
      const params = new URLSearchParams(String(init?.body));
      assert.equal(params.get('client_key'), 'ck_demo_app');
      assert.equal(params.get('client_secret'), 'cs_demo_secret');
      return new Response(
        JSON.stringify({
          data: { error_code: 0, access_token: TOKEN, open_id: 'open-from-exchange', expires_in: 3600 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    },
  });
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const listening = started.app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;
  let cookie = '';

  async function send(pathname: string, init?: RequestInit) {
    const headers = new Headers(init?.headers);
    if (cookie) headers.set('cookie', cookie);
    const response = await fetch(base + pathname, { ...init, headers });
    for (const item of response.headers.getSetCookie()) {
      const pair = item.split(';')[0];
      if (pair?.startsWith('session=')) cookie = pair;
    }
    const text = await response.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text) as unknown;
      } catch {
        body = text;
      }
    }
    return { status: response.status, body, text, headers: response.headers };
  }

  try {
    const health = await send('/api/health');
    assert.equal(health.status, 200);
    const platforms = await send('/api/platforms');
    assert.equal((platforms.body as { platforms: unknown[] }).platforms.length, 6);

    const setup = await send('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: '编辑', password: 'local-pass' }),
    });
    assert.equal(setup.status, 201);
    assert.equal((await send('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: '另一个', password: 'local-pass' }),
    })).status, 409);

    const anon = await fetch(base + '/api/accounts');
    assert.equal(anon.status, 401);

    const douyin = await send('/api/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        platform: 'douyin',
        displayName: '抖音一号',
        credentials: { client_key: 'ck_demo_app', client_secret: 'cs_demo_secret' },
      }),
    });
    assert.equal(douyin.status, 201);
    const douyinId = (douyin.body as { account: { id: string; credentialsComplete: boolean } }).account.id;
    assert.equal((douyin.body as { account: { credentialsComplete: boolean } }).account.credentialsComplete, false);

    const exchanged = await send(`/api/accounts/${douyinId}/douyin/exchange`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'auth-code-once' }),
    });
    assert.equal(exchanged.status, 200);
    assert.equal(exchanged.text.includes(TOKEN), false);
    assert.equal(exchanged.text.includes('cs_demo_secret'), false);
    assert.match(exchanged.text, /open-from-exchange/);

    const listed = await send('/api/accounts');
    assert.equal(listed.text.includes(TOKEN), false);
    assert.equal(listed.text.includes('cs_demo_secret'), false);
    const account = (listed.body as { accounts: Array<{ id: string; credentials: Array<{ key: string; filled: boolean; value?: string }> }> }).accounts.find(
      (item) => item.id === douyinId,
    );
    const tokenField = account?.credentials.find((field) => field.key === 'access_token');
    const openField = account?.credentials.find((field) => field.key === 'open_id');
    assert.equal(tokenField?.filled, true);
    assert.equal(tokenField?.value, undefined);
    assert.equal(openField?.value, 'open-from-exchange');

    const bili = await send('/api/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform: 'bilibili', displayName: 'B站号', credentials: { access_token: 'bili-reserved-token' } }),
    });
    const biliId = (bili.body as { account: { id: string } }).account.id;
    const afterBili = await send('/api/accounts');
    assert.equal(afterBili.text.includes('bili-reserved-token'), false);

    const form = new FormData();
    form.set('title', '封面测试');
    form.set('body', '一段说明');
    form.append('files', new Blob([PNG], { type: 'image/png' }), '封面.png');
    const work = await send('/api/works', { method: 'POST', body: form });
    assert.equal(work.status, 201);
    const saved = (work.body as { work: { id: string; media: Array<{ id: string; originalName: string; url: string }> } }).work;
    assert.equal(saved.media[0]?.originalName, '封面.png');

    const mediaAnon = await fetch(base + saved.media[0].url);
    assert.equal(mediaAnon.status, 401);
    const media = await send(saved.media[0].url);
    assert.equal(media.status, 200);
    assert.match(media.headers.get('content-type') ?? '', /image\/png/);

    const switched = await send(`/api/accounts/${douyinId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ credentials: { publish_channel: 'openapi' } }),
    });
    assert.equal(switched.status, 200);

    const job = await send('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workId: saved.id, accountIds: [douyinId, biliId], mode: 'immediate' }),
    });
    assert.equal(job.status, 201);
    const created = job.body as {
      job: { status: string; targets: Array<{ platform: string; status: string; message: string }> };
    };
    const douyinTarget = created.job.targets.find((target) => target.platform === 'douyin');
    const biliTarget = created.job.targets.find((target) => target.platform === 'bilibili');
    assert.equal(douyinTarget?.status, 'failed');
    assert.match(douyinTarget?.message ?? '', /没有视频/);
    assert.equal(biliTarget?.status, 'not_configured');
    assert.match(biliTarget?.message ?? '', /尚未接入/);
    assert.equal(created.job.status, 'failed');
    assert.equal(job.text.includes(TOKEN), false);

    const when = formatShanghaiInput(new Date(Date.now() + 2 * 60 * 60 * 1000));
    const scheduled = await send('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workId: saved.id, accountIds: [biliId], mode: 'scheduled', scheduledLocal: when }),
    });
    assert.equal(scheduled.status, 201);
    const scheduledJob = scheduled.body as { job: { id: string; status: string; scheduledAtText: string } };
    assert.equal(scheduledJob.job.status, 'scheduled');
    assert.match(scheduledJob.job.scheduledAtText, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

    const cancelled = await send(`/api/jobs/${scheduledJob.job.id}/cancel`, { method: 'POST' });
    assert.equal((cancelled.body as { job: { status: string; targets: Array<{ message: string }> } }).job.status, 'cancelled');
    assert.match((cancelled.body as { job: { targets: Array<{ message: string }> } }).job.targets[0].message, /未向平台发起发布/);

    const past = await send('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workId: saved.id,
        accountIds: [biliId],
        mode: 'scheduled',
        scheduledLocal: '2020-01-01T08:00',
      }),
    });
    assert.equal(past.status, 400);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    started.close();
    await rm(dir, { recursive: true, force: true });
  }
});
