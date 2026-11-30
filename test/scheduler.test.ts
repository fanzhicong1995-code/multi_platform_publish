import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { douyinAdapter } from '../server/adapters/douyin.ts';
import { stubAdapters } from '../server/adapters/stubs.ts';
import type { PlatformAdapter } from '../server/adapters/types.ts';
import { createApp } from '../server/app.ts';
import { formatShanghaiInput } from '../server/time.ts';

const SECRET = 'local-only-token-value';

async function boot(options: { now?: () => Date; fetchImpl?: typeof fetch; adapters?: PlatformAdapter[]; grace?: number } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gaotai-'));
  let calls = 0;
  const started = createApp({
    dataDir: dir,
    sessionSecret: 'test-session-secret-value',
    autoRun: false,
    now: options.now,
    scheduleGraceMs: options.grace,
    adapters: options.adapters,
    fetchImpl:
      options.fetchImpl ??
      (async () => {
        calls += 1;
        throw new Error('测试不允许访问外部网络');
      }),
  });
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const listening = started.app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const client = new Client(`http://127.0.0.1:${port}`);
  return {
    started,
    client,
    calls: () => calls,
    async close() {
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
      started.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

class Client {
  cookie = '';
  constructor(private readonly base: string) {}

  async send(pathname: string, init?: RequestInit) {
    const headers = new Headers(init?.headers);
    if (this.cookie) headers.set('cookie', this.cookie);
    const response = await fetch(this.base + pathname, { ...init, headers });
    const setCookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
    for (const item of setCookies) {
      const pair = item.split(';')[0];
      if (pair?.startsWith('session=')) this.cookie = pair;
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
    return { status: response.status, body, text };
  }
}

test('调度器执行到期任务，过期太久则不外发', async () => {
  const start = new Date('2026-06-01T02:00:00.000Z');
  let now = new Date(start);
  const rig = await boot({ now: () => now });
  try {
    const setup = await rig.client.send('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'editor', password: 'password-1' }),
    });
    assert.equal(setup.status, 201);

    const account = await rig.client.send('/api/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        platform: 'douyin',
        displayName: '抖音主号',
        credentials: { access_token: SECRET, open_id: 'open-1', publish_channel: 'openapi' },
      }),
    });
    assert.equal(account.status, 201);
    const accountId = (account.body as { account: { id: string } }).account.id;

    const xhs = await rig.client.send('/api/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        platform: 'xiaohongshu',
        displayName: '红书号',
        credentials: { access_token: SECRET },
      }),
    });
    const xhsId = (xhs.body as { account: { id: string } }).account.id;

    const work = await rig.client.send('/api/works', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '周一稿', body: '正文' }),
    });
    assert.equal(work.status, 201);
    const workId = (work.body as { work: { id: string } }).work.id;

    const future = await rig.client.send('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workId,
        accountIds: [xhsId],
        mode: 'scheduled',
        scheduledLocal: formatShanghaiInput(new Date(start.getTime() + 60 * 60 * 1000)),
      }),
    });
    assert.equal(future.status, 201);
    assert.equal((future.body as { job: { status: string } }).job.status, 'scheduled');
    await rig.started.processDueJobs();
    const still = await rig.client.send(`/api/jobs/${(future.body as { job: { id: string } }).job.id}`);
    assert.equal((still.body as { job: { status: string } }).job.status, 'scheduled');

    const due = await rig.client.send('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workId, accountIds: [accountId, xhsId], mode: 'immediate' }),
    });
    const dueId = (due.body as { job: { id: string; status: string } }).job.id;
    assert.equal((due.body as { job: { status: string } }).job.status, 'pending');

    now = new Date(start.getTime() + 2 * 60 * 1000);
    let seen = '';
    await new Promise<void>((resolve, reject) => {
      const timer = setInterval(() => {
        void (async () => {
          await rig.started.processDueJobs();
          const current = await rig.client.send(`/api/jobs/${dueId}`);
          seen = (current.body as { job: { status: string } }).job.status;
          if (seen !== 'pending' && seen !== 'publishing' && seen !== 'scheduled') {
            clearInterval(timer);
            resolve();
          }
        })().catch((error: unknown) => {
          clearInterval(timer);
          reject(error);
        });
      }, 20);
      setTimeout(() => {
        clearInterval(timer);
        reject(new Error(`调度超时，状态仍是 ${seen}`));
      }, 2000);
    });

    const done = await rig.client.send(`/api/jobs/${dueId}`);
    const job = done.body as {
      job: { status: string; targets: Array<{ platform: string; status: string; message: string }> };
    };
    const douyin = job.job.targets.find((target) => target.platform === 'douyin');
    const red = job.job.targets.find((target) => target.platform === 'xiaohongshu');
    assert.equal(douyin?.status, 'failed');
    assert.match(douyin?.message ?? '', /没有视频/);
    assert.equal(red?.status, 'not_configured');
    assert.match(red?.message ?? '', /尚未接入/);
    assert.equal(job.job.status, 'failed');
    assert.equal(rig.calls(), 0);
    assert.equal(done.text.includes(SECRET), false);

    const late = await rig.client.send('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workId, accountIds: [accountId], mode: 'immediate' }),
    });
    const lateId = (late.body as { job: { id: string } }).job.id;
    now = new Date(now.getTime() + 11 * 60 * 1000);
    await rig.started.processDueJobs();
    const lateJob = await rig.client.send(`/api/jobs/${lateId}`);
    const lateTarget = (lateJob.body as { job: { status: string; targets: Array<{ message: string; status: string }> } }).job;
    assert.equal(lateTarget.status, 'failed');
    assert.match(lateTarget.targets[0].message, /未向平台发起发布/);
    assert.match(lateTarget.targets[0].message, /10 分钟/);
    assert.equal(rig.calls(), 0);
  } finally {
    await rig.close();
  }
});

test('没有外部编号的成功会被改判为失败，说明里的凭证会被隐藏', async () => {
  const leaking = 'weibo-token-should-stay-local';
  const adapters = [
    douyinAdapter,
    ...stubAdapters.map((adapter) => {
      if (adapter.id !== 'weibo') return adapter;
      const replaced: PlatformAdapter = {
        ...adapter,
        async publish(input) {
          if (input.account.credentials.access_token === 'missing-id') {
            return { status: 'published', message: '假成功' };
          }
          return { status: 'published', message: `已发出 ${input.account.credentials.access_token}`, externalId: 'wb-1' };
        },
      };
      return replaced;
    }),
  ];
  const rig = await boot({ adapters });
  try {
    await rig.client.send('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'editor', password: 'password-1' }),
    });
    const hidden = await rig.client.send('/api/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform: 'weibo', displayName: '微博甲', credentials: { access_token: leaking } }),
    });
    const plain = await rig.client.send('/api/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform: 'weibo', displayName: '微博乙', credentials: { access_token: 'missing-id' } }),
    });
    const work = await rig.client.send('/api/works', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '短讯', body: '你好' }),
    });
    const workId = (work.body as { work: { id: string } }).work.id;
    const firstId = (hidden.body as { account: { id: string } }).account.id;
    const secondId = (plain.body as { account: { id: string } }).account.id;
    const created = await rig.client.send('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ workId, accountIds: [firstId, secondId], mode: 'immediate' }),
    });
    await rig.started.processDueJobs();
    const jobId = (created.body as { job: { id: string } }).job.id;
    const loaded = await rig.client.send(`/api/jobs/${jobId}`);
    const targets = (loaded.body as { job: { status: string; targets: Array<{ accountName: string; status: string; message: string; externalId: string | null }> } }).job.targets;
    const ok = targets.find((target) => target.accountName === '微博甲');
    const bad = targets.find((target) => target.accountName === '微博乙');
    assert.equal(ok?.status, 'published');
    assert.equal(ok?.externalId, 'wb-1');
    assert.equal(ok?.message.includes(leaking), false);
    assert.match(ok?.message ?? '', /已隐藏/);
    assert.equal(bad?.status, 'failed');
    assert.match(bad?.message ?? '', /未记为已发布/);
    assert.equal(loaded.text.includes(leaking), false);
  } finally {
    await rig.close();
  }
});

test('发布中断后不会被记成已发布', async () => {
  const rig = await boot();
  try {
    await rig.client.send('/api/auth/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'editor', password: 'password-1' }),
    });
    const account = await rig.client.send('/api/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform: 'kuaishou', displayName: '快手号', credentials: {} }),
    });
    const work = await rig.client.send('/api/works', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: '中断稿', body: '' }),
    });
    const created = await rig.client.send('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workId: (work.body as { work: { id: string } }).work.id,
        accountIds: [(account.body as { account: { id: string } }).account.id],
        mode: 'immediate',
      }),
    });
    const jobId = (created.body as { job: { id: string } }).job.id;
    rig.started.db.run(`UPDATE jobs SET status = 'publishing' WHERE id = ?`, jobId);
    rig.started.db.run(`UPDATE job_targets SET status = 'publishing' WHERE job_id = ?`, jobId);
    const recovered = rig.started.recoverInterrupted();
    assert.ok(recovered > 0);
    const loaded = await rig.client.send(`/api/jobs/${jobId}`);
    const job = loaded.body as { job: { status: string; targets: Array<{ status: string; message: string }> } };
    assert.equal(job.job.status, 'failed');
    assert.match(job.job.targets[0].message, /未能确认/);
    assert.doesNotMatch(job.job.targets[0].message, /已发布/);
  } finally {
    await rig.close();
  }
});
