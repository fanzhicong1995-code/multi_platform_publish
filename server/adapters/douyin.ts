import { readFile } from 'node:fs/promises';

import {
  accountSessionPaths,
  douyinBrowserCaption,
  readSessionState,
  resolveDouyinChannel,
  runCreatorPublish,
  writeSessionAbsent,
} from './douyin-browser.ts';
import { createChromeCreatorActions, holdDouyinBrowser } from './douyin-browser-chrome.ts';
import type { PlatformAdapter, PublishContext, PublishResult } from './types.ts';

/**
 * 抖音开放平台「上传视频」「创建视频」。
 * https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/video-management/douyin/create-video/upload-video
 * https://developer.open-douyin.com/docs/resource/zh-CN/dop/develop/openapi/video-management/douyin/create-video/video-create
 *
 * 只有 data.error_code 与 extra.error_code 都明确为 0，且创建结果带有 item_id，才返回 published。
 */

const UPLOAD_URL = 'https://open.douyin.com/api/douyin/v1/video/upload_video/';
const CREATE_URL = 'https://open.douyin.com/api/douyin/v1/video/create_video/';
const TOKEN_URL = 'https://open.douyin.com/oauth/access_token/';

/** 官方建议超过 50MB 改用分片上传。分片尚未实现，因此直接拒绝。 */
export const DOUYIN_SINGLE_UPLOAD_LIMIT = 50 * 1024 * 1024;

interface DouyinEnvelope {
  data?: {
    error_code?: number;
    description?: string;
    item_id?: string;
    video?: { video_id?: string };
    access_token?: string;
    open_id?: string;
    expires_in?: number;
  };
  extra?: {
    error_code?: number;
    description?: string;
    sub_error_code?: number;
    sub_description?: string;
  };
  message?: string;
}

function asRecord(value: unknown): DouyinEnvelope | null {
  if (!value || typeof value !== 'object') return null;
  return value as DouyinEnvelope;
}

export function describeDouyinError(stage: string, httpStatus: number, body: unknown): string {
  const json = asRecord(body);
  const dataCode = json?.data?.error_code;
  const extraCode = json?.extra?.error_code;
  const parts = [`抖音${stage}被拒绝`, `HTTP ${httpStatus}`];
  if (typeof dataCode === 'number') parts.push(`error_code ${dataCode}`);
  if (typeof extraCode === 'number' && extraCode !== dataCode) parts.push(`extra ${extraCode}`);
  const desc = json?.data?.description || json?.extra?.description || json?.extra?.sub_description;
  if (desc) parts.push(String(desc).slice(0, 180));
  if (!json) parts.push('响应不是 JSON');
  return `${parts.join('，')}。未记为已发布。`;
}

function accepted(body: unknown, id: unknown): boolean {
  const json = asRecord(body);
  if (!json) return false;
  if (json.data?.error_code !== 0) return false;
  if (json.extra && json.extra.error_code !== 0) return false;
  return typeof id === 'string' && id.length > 0;
}

function caption(title: string, body: string): { text: string } | { error: string } {
  const text = [title.trim(), body.trim()].filter(Boolean).join('\n');
  if (!text) return { error: '标题和正文都是空的，抖音创建视频需要文案。未发起发布。' };
  if (text.length > 1000) return { error: '标题和正文合计超过 1000 字，超出抖音创建视频的限制。未发起发布。' };
  return { text };
}

function unsafeHeader(value: string): boolean {
  return /[\r\n\0]/.test(value);
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export async function publishDouyin(ctx: PublishContext): Promise<PublishResult> {
  if (resolveDouyinChannel(ctx.account.credentials) === 'browser') return publishDouyinInBrowser(ctx);
  return publishDouyinOpenApi(ctx);
}

async function publishDouyinInBrowser(ctx: PublishContext): Promise<PublishResult> {
  const root = ctx.douyinSessionsRoot;
  if (!root) return { status: 'failed', message: '服务没有配置创作者中心会话目录。未打开投稿页。' };
  const session = await readSessionState(root, ctx.account.id);
  if (session.status !== 'ready') {
    return {
      status: 'needs_login',
      message: '尚未在本机登录创作者中心。请先在账号页打开浏览器登录。未打开投稿页。',
    };
  }
  const videos = ctx.work.media.filter((item) => item.kind === 'video');
  if (videos.length === 0) {
    return { status: 'failed', message: '创作者中心投稿需要一个视频。未打开投稿页。' };
  }
  if (videos.length > 1) {
    return { status: 'failed', message: '创作者中心一次只提交一个视频。该作品有多个视频，未打开投稿页。' };
  }
  const caption = douyinBrowserCaption(ctx.work.title, ctx.work.body);
  if ('error' in caption) return { status: 'failed', message: caption.error };
  const paths = accountSessionPaths(root, ctx.account.id);
  if (!paths) return { status: 'failed', message: '账号编号不正确。未打开投稿页。' };
  const release = holdDouyinBrowser(ctx.account.id);
  if (!release) return { status: 'failed', message: '创作者中心窗口正在使用。本次未投稿。' };
  const video = videos[0];
  try {
    const actions = ctx.createDouyinBrowser ? await ctx.createDouyinBrowser() : createChromeCreatorActions(paths.profileDir);
    const result = await runCreatorPublish(actions, video.absolutePath, caption.text);
    if (result.status === 'needs_login') await writeSessionAbsent(root, ctx.account.id);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const secret = ctx.account.credentials.access_token?.trim() ?? '';
    const leaked = secret.length >= 6 && message.includes(secret);
    if (message && !leaked && message.length < 300 && /[\u4e00-\u9fff]/.test(message)) {
      return { status: 'failed', message };
    }
    return { status: 'failed', message: '打开创作者中心时出错，未能确认是否已投稿。请到创作者中心核对后再重试。' };
  } finally {
    release();
  }
}

async function publishDouyinOpenApi(ctx: PublishContext): Promise<PublishResult> {
  const token = ctx.account.credentials.access_token?.trim() ?? '';
  const openId = ctx.account.credentials.open_id?.trim() ?? '';
  const missing: string[] = [];
  if (!token) missing.push('用户授权令牌 access_token');
  if (!openId) missing.push('用户 open_id');
  if (missing.length > 0) {
    return {
      status: 'not_configured',
      message: `抖音账号还缺少${missing.join('、')}。未向开放平台发起发布。`,
    };
  }
  if (unsafeHeader(token) || unsafeHeader(openId)) {
    return { status: 'failed', message: 'access_token 或 open_id 含有换行等非法字符。未发起发布。' };
  }

  const videos = ctx.work.media.filter((item) => item.kind === 'video');
  if (videos.length === 0) {
    return {
      status: 'failed',
      message: '当前抖音适配器只调用官方「上传视频」和「创建视频」接口，该作品没有视频。未发起发布。',
    };
  }
  if (videos.length > 1) {
    return { status: 'failed', message: '抖音单次发布只接受一个视频，该作品有多个视频。未发起发布。' };
  }
  const video = videos[0];
  if (video.mimeType !== 'video/mp4' && video.mimeType !== 'video/webm') {
    return {
      status: 'failed',
      message: '抖音上传接口这里只提交 mp4 或 webm。当前视频格式未发起发布。',
    };
  }
  if (video.sizeBytes > DOUYIN_SINGLE_UPLOAD_LIMIT) {
    return {
      status: 'failed',
      message: '视频超过 50MB。官方建议更大的文件使用分片上传，当前适配器还没有分片。未发起发布。',
    };
  }
  const textResult = caption(ctx.work.title, ctx.work.body);
  if ('error' in textResult) return { status: 'failed', message: textResult.error };

  let uploadRes: Response;
  try {
    const bytes = await readFile(video.absolutePath);
    const form = new FormData();
    form.append('video', new Blob([bytes], { type: video.mimeType }), video.originalName || 'video.mp4');
    uploadRes = await ctx.fetchImpl(`${UPLOAD_URL}?open_id=${encodeURIComponent(openId)}`, {
      method: 'POST',
      headers: { 'access-token': token },
      body: form,
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    return {
      status: 'failed',
      message: timedOut
        ? '上传视频到抖音开放平台超时，未能确认是否已收到文件。请到抖音后台核对后再重试，以免重复发布。'
        : '上传视频时无法连接抖音开放平台，未能确认是否已收到文件。请到抖音后台核对后再重试。',
    };
  }

  const uploadBody = await readJson(uploadRes);
  const videoId = asRecord(uploadBody)?.data?.video?.video_id;
  if (!uploadRes.ok || !accepted(uploadBody, videoId)) {
    return { status: 'failed', message: describeDouyinError('上传视频', uploadRes.status, uploadBody) };
  }

  let createRes: Response;
  try {
    createRes = await ctx.fetchImpl(`${CREATE_URL}?open_id=${encodeURIComponent(openId)}`, {
      method: 'POST',
      headers: { 'access-token': token, 'content-type': 'application/json' },
      body: JSON.stringify({ video_id: videoId, text: textResult.text }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    const timedOut = error instanceof Error && error.name === 'TimeoutError';
    return {
      status: 'failed',
      message: timedOut
        ? '视频文件已上传，但创建视频请求超时，未能确认是否发布。请到抖音后台核对后再重试，以免重复发布。'
        : '视频文件已上传，但创建视频时连接失败，未能确认是否发布。请到抖音后台核对后再重试。',
    };
  }

  const createBody = await readJson(createRes);
  const itemId = asRecord(createBody)?.data?.item_id;
  if (!createRes.ok || !accepted(createBody, itemId)) {
    return { status: 'failed', message: describeDouyinError('创建视频', createRes.status, createBody) };
  }

  const extraImages = ctx.work.media.some((item) => item.kind === 'image');
  return {
    status: 'published',
    externalId: itemId,
    message: extraImages
      ? '抖音开放平台已接受创建视频。作品里的图片没有随这个视频接口上传。平台审核期间可能只有自己可见。'
      : '抖音开放平台已接受创建视频。平台审核期间可能只有自己可见。',
  };
}

export interface DouyinTokenExchange {
  accessToken: string;
  openId: string;
  expiresIn: number | null;
}

export async function exchangeDouyinCode(input: {
  clientKey: string;
  clientSecret: string;
  code: string;
  fetchImpl: typeof fetch;
}): Promise<{ ok: true; token: DouyinTokenExchange } | { ok: false; message: string }> {
  const clientKey = input.clientKey.trim();
  const clientSecret = input.clientSecret.trim();
  const code = input.code.trim();
  if (!clientKey || !clientSecret) {
    return { ok: false, message: '请先在账号里保存应用 client_key 和 client_secret。授权码还没有发送。' };
  }
  if (!code) return { ok: false, message: '请填写授权码 code。' };
  if (unsafeHeader(clientKey) || unsafeHeader(clientSecret) || unsafeHeader(code)) {
    return { ok: false, message: '应用凭证或授权码含有非法字符。未向开放平台发送。' };
  }

  let res: Response;
  try {
    const body = new URLSearchParams({
      client_key: clientKey,
      client_secret: clientSecret,
      code,
      grant_type: 'authorization_code',
    });
    res = await input.fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return { ok: false, message: '连接抖音开放平台换取令牌失败。本地账号凭证未改动。' };
  }
  const json = asRecord(await readJson(res));
  const accessToken = json?.data?.access_token;
  const openId = json?.data?.open_id;
  const errorCode = json?.data?.error_code;
  if (!res.ok || errorCode !== 0 || !accessToken || !openId) {
    return { ok: false, message: describeDouyinError('换取令牌', res.status, json) };
  }
  const expiresIn = typeof json?.data?.expires_in === 'number' ? json.data.expires_in : null;
  return { ok: true, token: { accessToken, openId, expiresIn } };
}

export const douyinAdapter: PlatformAdapter = {
  id: 'douyin',
  name: '抖音',
  shortName: '抖音',
  seal: '抖',
  implemented: true,
  intended: ['video'],
  summary:
    '默认用本机可见浏览器操作创作者中心投稿，不是开放平台代发接口。首次要在弹出的窗口登录，会话只留在本机。抖音可能弹出验证或限制自动化，拦住时记为失败，不会假装成功。若已有开放平台 video.create.bind 令牌，可改成接口发布。',
  credentialFields: [
    {
      key: 'publish_channel',
      label: '发布方式',
      secret: false,
      required: false,
      help: '没有开放平台「代替用户发布」资质时，用浏览器发布。这会打开本机 Chrome 操作创作者中心，可能被验证或限制。',
      options: [
        { value: 'browser', label: '浏览器发布（创作者中心）' },
        { value: 'openapi', label: '开放平台接口' },
      ],
    },
    {
      key: 'client_key',
      label: '应用 client_key',
      secret: false,
      required: false,
      help: '只在「用授权码换令牌」时使用。发布视频本身不读取它。',
      placeholder: '在开放平台应用详情里查看',
    },
    {
      key: 'client_secret',
      label: '应用 client_secret',
      secret: true,
      required: false,
      help: '只保存在本地数据库，用来换取用户令牌。界面不会再显示原文。',
    },
    {
      key: 'access_token',
      label: '用户授权令牌 access_token',
      secret: true,
      required: false,
      help: '只有选择开放平台接口时才需要。scope 需要包含视频发布（video.create.bind）。浏览器发布不用填。',
    },
    {
      key: 'open_id',
      label: '用户 open_id',
      secret: false,
      required: false,
      help: '与 access_token 同一次授权结果里的 open_id。',
      placeholder: '授权结果中的 open_id',
    },
    {
      key: 'token_expires_at',
      label: '令牌预计过期',
      secret: false,
      required: false,
      generated: true,
      help: '用授权码换取令牌时写入，只作为提醒，不参与发布请求。',
    },
  ],
  publish: publishDouyin,
};
