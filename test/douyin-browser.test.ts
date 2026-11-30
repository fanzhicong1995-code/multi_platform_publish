import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { publishDouyin } from '../server/adapters/douyin.ts';
import {
  classifyCreatorPage,
  classifySubmission,
  classifyUpload,
  readSessionState,
  runCreatorPublish,
  waitUntilCreatorLoggedIn,
  writeSessionReady,
  type CreatorActions,
  type CreatorSnapshot,
} from '../server/adapters/douyin-browser.ts';
import type { PublishContext } from '../server/adapters/types.ts';

const LOGIN_TEXT = '我是创作者\n扫码登录\n验证码登录\n密码登录\n获取验证码';

test('未登录的创作者中心页面不会被当成投稿页', () => {
  assert.equal(classifyCreatorPage({ url: 'https://creator.douyin.com/creator-micro/content/upload', text: LOGIN_TEXT, hasFileInput: false }), 'login');
  assert.equal(
    classifyCreatorPage({
      url: 'https://creator.douyin.com/creator-micro/content/upload',
      text: '请完成验证\n拖动滑块',
      hasFileInput: false,
    }),
    'challenge',
  );
  assert.equal(
    classifyCreatorPage({
      url: 'https://creator.douyin.com/creator-micro/content/upload',
      text: '上传视频\n发布',
      hasFileInput: true,
    }),
    'upload',
  );
});

test('只有页面明确写出投稿成功才算提交', () => {
  const success = classifySubmission({
    url: 'https://creator.douyin.com/creator-micro/content/manage?item_id=aweme123',
    text: '发布成功',
    hasFileInput: false,
  });
  assert.equal(success.kind, 'submitted');
  if (success.kind === 'submitted') assert.equal(success.externalId, 'aweme123');

  const noId = classifySubmission({
    url: 'https://creator.douyin.com/creator-micro/content/manage',
    text: '作品发布成功',
    hasFileInput: false,
  });
  assert.equal(noId.kind, 'submitted');
  if (noId.kind === 'submitted') assert.equal(noId.externalId, undefined);

  assert.equal(
    classifySubmission({
      url: 'https://creator.douyin.com/creator-micro/content/manage',
      text: '内容管理',
      hasFileInput: false,
    }).kind,
    'uncertain',
  );
  assert.equal(classifyUpload({ url: 'https://creator.douyin.com/creator-micro/content/upload', text: '上传失败', hasFileInput: true }), 'upload_failed');
});

test('没有本机会话时不打开浏览器', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gaotai-dy-'));
  let opened = 0;
  try {
    const result = await publishDouyin(browserContext(dir, async () => {
      opened += 1;
      throw new Error('不应该打开浏览器');
    }));
    assert.equal(opened, 0);
    assert.equal(result.status, 'needs_login');
    assert.match(result.message, /未打开投稿页/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('登录页、上传失败和明确成功的浏览器流程', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gaotai-dy-'));
  const accountId = randomUUID();
  await writeSessionReady(dir, accountId, '2026-11-30T03:00:00.000Z');
  const stateText = await readFile(path.join(dir, accountId, 'state.json'), 'utf8');
  assert.equal(stateText.includes('sessionid'), false);
  try {
    const login = await publishDouyin(
      browserContext(dir, async () => scripted({
        url: 'https://creator.douyin.com/creator-micro/content/upload',
        text: LOGIN_TEXT,
        hasFileInput: false,
      }), accountId),
    );
    assert.equal(login.status, 'needs_login');
    assert.equal((await readSessionState(dir, accountId)).status, 'absent');

    await writeSessionReady(dir, accountId, '2026-11-30T03:00:00.000Z');
    const uploaded = await publishDouyin(
      browserContext(dir, async () => ({
        async open() {
          return { url: 'https://creator.douyin.com/creator-micro/content/upload', text: '选择视频', hasFileInput: true };
        },
        async upload() {
          return { url: 'https://creator.douyin.com/creator-micro/content/upload', text: '上传失败', hasFileInput: true };
        },
        async fillAndSubmit() {
          throw new Error('失败时不应该点击发布');
        },
        async close() {
          return undefined;
        },
      }), accountId),
    );
    assert.equal(uploaded.status, 'failed');
    assert.match(uploaded.message, /未点击发布/);

    await writeSessionReady(dir, accountId, '2026-11-30T03:00:00.000Z');
    const published = await publishDouyin(
      browserContext(dir, async () => ({
        async open() {
          return { url: 'https://creator.douyin.com/creator-micro/content/upload', text: '选择视频', hasFileInput: true };
        },
        async upload(videoPath: string) {
          assert.match(videoPath, /clip\.mp4$/);
          return { url: 'https://creator.douyin.com/creator-micro/content/upload', text: '上传完成', hasFileInput: true };
        },
        async fillAndSubmit(caption: string) {
          assert.match(caption, /标题/);
          return { url: 'https://creator.douyin.com/creator-micro/content/manage?item_id=item-9', text: '发布成功', hasFileInput: false };
        },
        async close() {
          return undefined;
        },
      }), accountId),
    );
    assert.equal(published.status, 'published');
    assert.equal(published.externalId, 'item-9');

    const vague = await runCreatorPublish(
      {
        async open() {
          return { url: 'https://creator.douyin.com/creator-micro/content/upload', text: '选择视频', hasFileInput: true };
        },
        async upload() {
          return { url: 'https://creator.douyin.com/creator-micro/content/upload', text: '上传完成', hasFileInput: true };
        },
        async fillAndSubmit() {
          return { url: 'https://creator.douyin.com/creator-micro/content/manage', text: '内容管理', hasFileInput: false };
        },
        async close() {
          return undefined;
        },
      },
      '/tmp/clip.mp4',
      '标题',
    );
    assert.equal(vague.status, 'failed');
    assert.match(vague.message, /未记为已发布/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('登录等待只在离开登录页后算完成', async () => {
  const reads: CreatorSnapshot[] = [
    { url: 'https://creator.douyin.com/creator-micro/content/upload', text: LOGIN_TEXT, hasFileInput: false },
    { url: 'https://creator.douyin.com/creator-micro/content/upload', text: '选择视频\n发布', hasFileInput: true },
  ];
  let closed = 0;
  const result = await waitUntilCreatorLoggedIn(
    {
      async open() {
        return undefined;
      },
      async read() {
        return reads.shift() ?? reads[0];
      },
      async close() {
        closed += 1;
      },
    },
    { timeoutMs: 1000, intervalMs: 1, sleep: async () => undefined },
  );
  assert.equal(result, 'ready');
  assert.equal(closed, 1);

  const timeout = await waitUntilCreatorLoggedIn(
    {
      async open() {
        return undefined;
      },
      async read() {
        return { url: 'https://creator.douyin.com/', text: LOGIN_TEXT, hasFileInput: false };
      },
      async close() {
        return undefined;
      },
    },
    { timeoutMs: 0, intervalMs: 1, sleep: async () => undefined, now: () => 10 },
  );
  assert.equal(timeout, 'timeout');
});

function scripted(snapshot: CreatorSnapshot): CreatorActions {
  return {
    async open() {
      return snapshot;
    },
    async upload() {
      throw new Error('登录页不应该上传');
    },
    async fillAndSubmit() {
      throw new Error('登录页不应该发布');
    },
    async close() {
      return undefined;
    },
  };
}

function browserContext(root: string, createDouyinBrowser: () => Promise<CreatorActions>, accountId = randomUUID()): PublishContext {
  return {
    account: { id: accountId, displayName: '主号', credentials: { publish_channel: 'browser' } },
    work: {
      id: 'work',
      title: '标题',
      body: '正文',
      media: [{ id: '1', kind: 'video', absolutePath: '/tmp/clip.mp4', originalName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 8 }],
    },
    fetchImpl: async () => {
      throw new Error('浏览器发布不应该请求开放平台');
    },
    douyinSessionsRoot: root,
    createDouyinBrowser,
  };
}
