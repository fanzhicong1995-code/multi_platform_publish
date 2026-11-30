import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import type { PublishResult } from './types.ts';

/**
 * 2026-11-30 在未登录状态下打开创作者中心核对过：
 * 投稿入口是 https://creator.douyin.com/creator-micro/content/upload
 * 当前前端路由表写的是 /creator-micro/content/upload（content 微应用的 /upload）。
 * 未登录时页面先出现「我是创作者」，点开后是「扫码登录 / 验证码登录 / 密码登录」，没有视频上传框。
 * 这里不用指纹伪装，也不隐藏自动化标记。平台若拦住，就记失败。
 */
export const CREATOR_ORIGIN = 'https://creator.douyin.com';
export const CREATOR_UPLOAD_URL = `${CREATOR_ORIGIN}/creator-micro/content/upload`;

export interface CreatorSnapshot {
  url: string;
  text: string;
  hasFileInput: boolean;
}

export interface CreatorActions {
  open(): Promise<CreatorSnapshot>;
  /** 等待上传结束或页面给出失败/验证。 */
  upload(videoPath: string): Promise<CreatorSnapshot>;
  fillAndSubmit(caption: string): Promise<CreatorSnapshot>;
  close(): Promise<void>;
}

export type CreatorPageKind = 'login' | 'challenge' | 'upload' | 'unknown';

const CHALLENGE_RE = /安全验证|请完成验证|拖动滑块|图形验证|身份验证/;
const LOGIN_RE = /扫码登录|验证码登录|密码登录|我是创作者/;
const UPLOAD_FAIL_RE = /上传失败|格式不支持|不支持该格式|视频解析失败/;
const SUBMITTED_RE = /发布成功|作品发布成功|提交成功|发布完成/;
const REJECTED_RE = /发布失败|提交失败/;

export function classifyCreatorPage(snapshot: CreatorSnapshot): CreatorPageKind {
  const text = snapshot.text || '';
  if (CHALLENGE_RE.test(text) && !/验证码登录/.test(text)) return 'challenge';
  if (snapshot.hasFileInput && !LOGIN_RE.test(text)) return 'upload';
  if (LOGIN_RE.test(text) && !snapshot.hasFileInput) return 'login';
  if (snapshot.hasFileInput) return 'upload';
  return 'unknown';
}

export function classifyUpload(snapshot: CreatorSnapshot): 'ready' | 'upload_failed' | 'challenge' | 'login' | 'unknown' {
  const page = classifyCreatorPage(snapshot);
  if (page === 'challenge' || page === 'login') return page;
  if (UPLOAD_FAIL_RE.test(snapshot.text)) return 'upload_failed';
  if (page === 'upload') return 'ready';
  return 'unknown';
}

export function extractWorkId(url: string, text: string): string | undefined {
  const fromUrl = /[?&](?:item_id|aweme_id)=([A-Za-z0-9_-]{4,})/.exec(url);
  if (fromUrl) return fromUrl[1];
  const fromText = /作品编号[:：\s]+([A-Za-z0-9_-]{4,})/.exec(text);
  if (fromText) return fromText[1];
  return undefined;
}

export function classifySubmission(snapshot: CreatorSnapshot):
  | { kind: 'submitted'; externalId?: string }
  | { kind: 'challenge' }
  | { kind: 'rejected' }
  | { kind: 'uncertain' } {
  if (classifyCreatorPage(snapshot) === 'challenge' || (CHALLENGE_RE.test(snapshot.text) && !/验证码登录/.test(snapshot.text))) {
    return { kind: 'challenge' };
  }
  if (SUBMITTED_RE.test(snapshot.text)) {
    return { kind: 'submitted', externalId: extractWorkId(snapshot.url, snapshot.text) };
  }
  if (REJECTED_RE.test(snapshot.text) || UPLOAD_FAIL_RE.test(snapshot.text)) return { kind: 'rejected' };
  return { kind: 'uncertain' };
}

const LOGIN_MESSAGE = '创作者中心仍停在登录页。需要重新登录。未提交投稿。';
const CHALLENGE_MESSAGE = '创作者中心要求验证或安全确认。稿台不会代过验证，也没有伪装浏览器。本次未记为已发布。';
const UPLOAD_FAIL_MESSAGE = '创作者中心提示上传失败或格式不支持。未点击发布。';
const UNCERTAIN_MESSAGE = '已尝试点击发布，但页面没有明确显示投稿已提交。未记为已发布。请到创作者中心核对后再重试，以免重复发布。';
const NO_PAGE_MESSAGE = '没有进入带视频上传框的投稿页。未提交投稿。';

export async function runCreatorPublish(actions: CreatorActions, videoPath: string, caption: string): Promise<PublishResult> {
  let opened = false;
  try {
    const first = await actions.open();
    opened = true;
    const gate = classifyCreatorPage(first);
    if (gate === 'login') return { status: 'needs_login', message: LOGIN_MESSAGE };
    if (gate === 'challenge') return { status: 'failed', message: CHALLENGE_MESSAGE };
    if (gate !== 'upload') return { status: 'failed', message: NO_PAGE_MESSAGE };

    const uploaded = await actions.upload(videoPath);
    const uploadKind = classifyUpload(uploaded);
    if (uploadKind === 'login') return { status: 'needs_login', message: LOGIN_MESSAGE };
    if (uploadKind === 'challenge') return { status: 'failed', message: CHALLENGE_MESSAGE };
    if (uploadKind === 'upload_failed') return { status: 'failed', message: UPLOAD_FAIL_MESSAGE };
    if (uploadKind !== 'ready') {
      return { status: 'failed', message: '视频上传结果无法确认。未点击发布。' };
    }

    const afterSubmit = await actions.fillAndSubmit(caption);
    const outcome = classifySubmission(afterSubmit);
    if (outcome.kind === 'challenge') return { status: 'failed', message: CHALLENGE_MESSAGE };
    if (outcome.kind === 'rejected') return { status: 'failed', message: '创作者中心提示发布失败。未记为已发布。' };
    if (outcome.kind === 'uncertain') return { status: 'failed', message: UNCERTAIN_MESSAGE };
    if (outcome.externalId) {
      return {
        status: 'published',
        externalId: outcome.externalId,
        message: '创作者中心页面显示投稿已提交。',
      };
    }
    return {
      status: 'published',
      confirmedWithoutExternalId: true,
      message: '创作者中心页面显示投稿已提交。页面没有给出作品编号。',
    };
  } finally {
    if (opened) await actions.close().catch(() => undefined);
  }
}

export interface SessionState {
  status: 'ready' | 'absent';
  loggedInAt: string | null;
}

export function accountSessionPaths(root: string, accountId: string): { dir: string; profileDir: string; stateFile: string } | null {
  if (!/^[0-9a-f-]{36}$/i.test(accountId)) return null;
  const dir = path.resolve(root, accountId);
  const rootResolved = path.resolve(root);
  if (dir !== rootResolved && !dir.startsWith(`${rootResolved}${path.sep}`)) return null;
  return {
    dir,
    profileDir: path.join(dir, 'profile'),
    stateFile: path.join(dir, 'state.json'),
  };
}

export async function readSessionState(root: string, accountId: string): Promise<SessionState> {
  const paths = accountSessionPaths(root, accountId);
  if (!paths) return { status: 'absent', loggedInAt: null };
  try {
    const raw = JSON.parse(await fs.readFile(paths.stateFile, 'utf8')) as { status?: string; loggedInAt?: string };
    if (raw.status === 'ready') return { status: 'ready', loggedInAt: raw.loggedInAt ?? null };
  } catch {
    return { status: 'absent', loggedInAt: null };
  }
  return { status: 'absent', loggedInAt: null };
}

export async function writeSessionReady(root: string, accountId: string, loggedInAt: string): Promise<void> {
  const paths = accountSessionPaths(root, accountId);
  if (!paths) return;
  await fs.mkdir(paths.dir, { recursive: true });
  await fs.writeFile(paths.stateFile, `${JSON.stringify({ status: 'ready', loggedInAt })}\n`, { mode: 0o600 });
}

export async function writeSessionAbsent(root: string, accountId: string): Promise<void> {
  const paths = accountSessionPaths(root, accountId);
  if (!paths) return;
  await fs.mkdir(paths.dir, { recursive: true });
  await fs.writeFile(paths.stateFile, `${JSON.stringify({ status: 'absent' })}\n`, { mode: 0o600 });
}

export async function removeAccountSession(root: string, accountId: string): Promise<void> {
  const paths = accountSessionPaths(root, accountId);
  if (!paths) return;
  await fs.rm(paths.dir, { recursive: true, force: true });
}

export function resolveDouyinChannel(credentials: Record<string, string>): 'browser' | 'openapi' {
  return credentials.publish_channel === 'openapi' ? 'openapi' : 'browser';
}

export function findChromeExecutable(): string | null {
  const fromEnv = process.env.CHROME_PATH?.trim();
  const candidates = [
    fromEnv,
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter((item): item is string => Boolean(item));
  return candidates.find((item) => existsSync(item)) ?? null;
}

export async function waitUntilCreatorLoggedIn(
  driver: { open(): Promise<void>; read(): Promise<CreatorSnapshot>; close(): Promise<void> },
  options: { timeoutMs: number; intervalMs: number; sleep: (ms: number) => Promise<void>; now?: () => number },
): Promise<'ready' | 'timeout' | 'challenge'> {
  const started = options.now?.() ?? Date.now();
  await driver.open();
  try {
    for (;;) {
      const snapshot = await driver.read();
      const kind = classifyCreatorPage(snapshot);
      if (kind === 'upload') return 'ready';
      if (kind === 'challenge') return 'challenge';
      if ((options.now?.() ?? Date.now()) - started >= options.timeoutMs) return 'timeout';
      await options.sleep(options.intervalMs);
    }
  } finally {
    await driver.close().catch(() => undefined);
  }
}

export function douyinBrowserCaption(title: string, body: string): { text: string } | { error: string } {
  const text = [title.trim(), body.trim()].filter(Boolean).join('\n');
  if (!text) return { error: '标题和正文都是空的。未打开创作者中心。' };
  if (text.length > 1000) return { error: '标题和正文合计超过 1000 字。未打开创作者中心。' };
  return { text };
}
