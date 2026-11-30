import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { DOUYIN_SINGLE_UPLOAD_LIMIT, describeDouyinError, exchangeDouyinCode, publishDouyin } from '../server/adapters/douyin.ts';
import type { PublishContext } from '../server/adapters/types.ts';

const SECRET = 'act.should-not-appear-in-message';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function ctx(overrides: Partial<PublishContext> & { fetchImpl: typeof fetch }): PublishContext {
  return {
    account: {
      id: 'acc',
      displayName: '主号',
      credentials: { access_token: SECRET, open_id: 'open-1', publish_channel: 'openapi' },
    },
    work: { id: 'work', title: '标题', body: '正文', media: [] },
    ...overrides,
    fetchImpl: overrides.fetchImpl,
  };
}

test('错误说明只摘官方错误码，不回显令牌字段', () => {
  const message = describeDouyinError('上传视频', 200, {
    data: { error_code: 28001003, description: 'access_token无效', access_token: SECRET },
    extra: { error_code: 28001003, description: '' },
  });
  assert.match(message, /28001003/);
  assert.match(message, /未记为已发布/);
  assert.equal(message.includes(SECRET), false);
});

test('缺少凭证时不请求抖音', async () => {
  let called = 0;
  const result = await publishDouyin(
    ctx({
      account: { id: 'acc', displayName: '主号', credentials: { publish_channel: 'openapi' } },
      fetchImpl: async () => {
        called += 1;
        throw new Error('不应该请求');
      },
    }),
  );
  assert.equal(called, 0);
  assert.equal(result.status, 'not_configured');
  assert.match(result.message, /未向开放平台发起发布/);
});

test('没有视频、多视频或超过 50MB 时不请求抖音', async () => {
  let called = 0;
  const fetchImpl: typeof fetch = async () => {
    called += 1;
    throw new Error('不应该请求');
  };
  const noVideo = await publishDouyin(ctx({ fetchImpl }));
  assert.equal(noVideo.status, 'failed');
  assert.match(noVideo.message, /没有视频/);

  const many = await publishDouyin(
    ctx({
      fetchImpl,
      work: {
        id: 'work',
        title: '标题',
        body: '正文',
        media: [
          { id: '1', kind: 'video', absolutePath: '/tmp/a.mp4', originalName: 'a.mp4', mimeType: 'video/mp4', sizeBytes: 10 },
          { id: '2', kind: 'video', absolutePath: '/tmp/b.mp4', originalName: 'b.mp4', mimeType: 'video/mp4', sizeBytes: 10 },
        ],
      },
    }),
  );
  assert.match(many.message, /一个视频/);

  const big = await publishDouyin(
    ctx({
      fetchImpl,
      work: {
        id: 'work',
        title: '标题',
        body: '正文',
        media: [
          {
            id: '1',
            kind: 'video',
            absolutePath: '/tmp/a.mp4',
            originalName: 'a.mp4',
            mimeType: 'video/mp4',
            sizeBytes: DOUYIN_SINGLE_UPLOAD_LIMIT + 1,
          },
        ],
      },
    }),
  );
  assert.match(big.message, /分片/);
  assert.equal(called, 0);
});

test('只有上传和创建都返回 error_code 0 且有 item_id 才算已发布', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'gaotai-video-'));
  const file = path.join(dir, 'clip.mp4');
  await writeFile(file, Buffer.from('fake-mp4'));
  const calls: string[] = [];
  try {
    const rejected = await publishDouyin(
      ctx({
        fetchImpl: async (input) => {
          calls.push(String(input));
          return jsonResponse({ data: { error_code: 28001003, description: 'access_token无效' }, extra: { error_code: 28001003 } });
        },
        work: {
          id: 'work',
          title: '标题',
          body: '正文',
          media: [{ id: '1', kind: 'video', absolutePath: file, originalName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 8 }],
        },
      }),
    );
    assert.equal(rejected.status, 'failed');
    assert.equal(calls.length, 1);
    assert.match(calls[0], /\/video\/upload_video\//);
    assert.equal(rejected.message.includes(SECRET), false);

    calls.length = 0;
    const result = await publishDouyin(
      ctx({
        fetchImpl: async (input, init) => {
          const url = String(input);
          calls.push(url);
          assert.equal((init?.headers as Record<string, string>)['access-token'], SECRET);
          if (url.includes('upload_video')) {
            return jsonResponse({
              data: { error_code: 0, description: '', video: { video_id: 'vid-1' } },
              extra: { error_code: 0 },
            });
          }
          const payload = JSON.parse(String(init?.body));
          assert.equal(payload.video_id, 'vid-1');
          assert.match(payload.text, /标题/);
          return jsonResponse({
            data: { error_code: 0, item_id: 'item-1', description: '' },
            extra: { error_code: 0 },
          });
        },
        work: {
          id: 'work',
          title: '标题',
          body: '正文',
          media: [{ id: '1', kind: 'video', absolutePath: file, originalName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 8 }],
        },
      }),
    );
    assert.equal(result.status, 'published');
    assert.equal(result.externalId, 'item-1');
    assert.match(calls[1], /\/video\/create_video\//);

    const missingId = await publishDouyin(
      ctx({
        fetchImpl: async (input) => {
          if (String(input).includes('upload_video')) {
            return jsonResponse({ data: { error_code: 0, video: { video_id: 'vid-1' } }, extra: { error_code: 0 } });
          }
          return jsonResponse({ data: { error_code: 0, description: '' }, extra: { error_code: 0 } });
        },
        work: {
          id: 'work',
          title: '标题',
          body: '正文',
          media: [{ id: '1', kind: 'video', absolutePath: file, originalName: 'clip.mp4', mimeType: 'video/mp4', sizeBytes: 8 }],
        },
      }),
    );
    assert.equal(missingId.status, 'failed');
    assert.equal(missingId.externalId, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('换取令牌失败时不返回 access_token', async () => {
  let called = 0;
  const missing = await exchangeDouyinCode({
    clientKey: '',
    clientSecret: '',
    code: 'abc',
    fetchImpl: async () => {
      called += 1;
      throw new Error('不应该请求');
    },
  });
  assert.equal(missing.ok, false);
  assert.equal(called, 0);

  const failed = await exchangeDouyinCode({
    clientKey: 'ck_test_value',
    clientSecret: 'cs_test_value',
    code: 'once',
    fetchImpl: async () =>
      jsonResponse({
        data: { error_code: 10007, description: '授权码过期', access_token: SECRET },
      }),
  });
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.equal(failed.message.includes(SECRET), false);

  const ok = await exchangeDouyinCode({
    clientKey: 'ck_test_value',
    clientSecret: 'cs_test_value',
    code: 'once',
    fetchImpl: async (_input, init) => {
      const params = new URLSearchParams(String(init?.body));
      assert.equal(params.get('grant_type'), 'authorization_code');
      assert.equal(params.get('code'), 'once');
      return jsonResponse({
        data: { error_code: 0, access_token: SECRET, open_id: 'open-9', expires_in: 120 },
      });
    },
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.token.accessToken, SECRET);
    assert.equal(ok.token.openId, 'open-9');
  }
});
