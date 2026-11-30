/// <reference lib="dom" />
import fs from 'node:fs/promises';
import type { Browser, Page } from 'puppeteer-core';

import {
  CREATOR_UPLOAD_URL,
  findChromeExecutable,
  readSessionState,
  removeAccountSession,
  waitUntilCreatorLoggedIn,
  writeSessionAbsent,
  writeSessionReady,
  type CreatorActions,
  type CreatorSnapshot,
  accountSessionPaths,
} from './douyin-browser.ts';

async function readSnapshot(page: Page): Promise<CreatorSnapshot> {
  return page.evaluate(() => ({
    url: location.href,
    text: document.body?.innerText?.slice(0, 4000) ?? '',
    hasFileInput: Boolean(document.querySelector('input[type="file"]')),
  }));
}

async function revealLogin(page: Page): Promise<void> {
  const snapshot = await readSnapshot(page);
  if (snapshot.text.includes('扫码登录') || snapshot.text.includes('验证码登录') || snapshot.hasFileInput) return;
  await page.evaluate(() => {
    const node = Array.from(document.querySelectorAll('button, a, div')).find((item) => item.textContent?.trim() === '我是创作者');
    if (node instanceof HTMLElement) node.click();
  });
  await new Promise((resolve) => setTimeout(resolve, 800));
}

async function launchChrome(profileDir: string): Promise<{ browser: Browser; page: Page }> {
  const executablePath = findChromeExecutable();
  if (!executablePath) {
    throw new Error('NO_CHROME');
  }
  await fs.mkdir(profileDir, { recursive: true });
  const puppeteer = await import('puppeteer-core');
  const browser = await puppeteer.launch({
    executablePath,
    headless: false,
    userDataDir: profileDir,
    defaultViewport: { width: 1280, height: 860 },
    args: ['--window-size=1280,900'],
  });
  const pages = await browser.pages();
  const page = pages[0] ?? (await browser.newPage());
  return { browser, page };
}

function chromeFailure(error: unknown): string {
  if (error instanceof Error && error.message === 'NO_CHROME') {
    return '没有找到本机的 Chrome 或 Chromium，无法打开创作者中心。可以设置环境变量 CHROME_PATH。未提交投稿。';
  }
  return '无法打开可见浏览器。未提交投稿。';
}

export function createChromeCreatorActions(profileDir: string): CreatorActions {
  let browser: Browser | null = null;
  let page: Page | null = null;

  return {
    async open() {
      try {
        const opened = await launchChrome(profileDir);
        browser = opened.browser;
        page = opened.page;
        await page.goto(CREATOR_UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 45_000 });
        await revealLogin(page);
        await new Promise((resolve) => setTimeout(resolve, 1200));
        return readSnapshot(page);
      } catch (error) {
        throw new Error(chromeFailure(error));
      }
    },
    async upload(videoPath: string) {
      if (!page) throw new Error('浏览器还没有打开。');
      const input = await page.$('input[type="file"]');
      if (!input) throw new Error('投稿页没有视频上传框。未提交投稿。');
      await input.uploadFile(videoPath);
      await page.waitForFunction(
        () => {
          const text = document.body?.innerText ?? '';
          if (/上传失败|格式不支持|不支持该格式|视频解析失败|安全验证|请完成验证|拖动滑块/.test(text)) return true;
          const button = Array.from(document.querySelectorAll('button')).find((item) => {
            const label = item.textContent?.trim();
            return label === '发布' || label === '发布作品';
          });
          return Boolean(button && !(button as HTMLButtonElement).disabled);
        },
        { timeout: 180_000 },
      ).catch(() => undefined);
      return readSnapshot(page);
    },
    async fillAndSubmit(caption: string) {
      if (!page) throw new Error('浏览器还没有打开。');
      const filled = await page.evaluate((value) => {
        const nodes = Array.from(document.querySelectorAll('textarea, [contenteditable="true"]'));
        const target = nodes.find((node) => {
          const hint = `${node.getAttribute('placeholder') ?? ''} ${node.getAttribute('aria-label') ?? ''} ${node.getAttribute('data-placeholder') ?? ''}`;
          return /描述|标题|作品/.test(hint);
        }) ?? nodes[0];
        if (!target) return false;
        if (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) {
          target.focus();
          target.value = value;
          target.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        }
        if (target instanceof HTMLElement) {
          target.focus();
          target.textContent = value;
          target.dispatchEvent(new InputEvent('input', { bubbles: true, data: value }));
          return true;
        }
        return false;
      }, caption);
      if (!filled) throw new Error('投稿页没有找到作品描述输入框。未点击发布。');
      const clicked = await page.evaluate(() => {
        const button = Array.from(document.querySelectorAll('button')).find((item) => {
          const label = item.textContent?.trim();
          return (label === '发布' || label === '发布作品') && !(item as HTMLButtonElement).disabled;
        });
        if (!(button instanceof HTMLElement)) return false;
        button.click();
        return true;
      });
      if (!clicked) throw new Error('没有找到可点击的发布按钮。未记为已发布。');
      await page.waitForFunction(
        () => {
          const text = document.body?.innerText ?? '';
          return /发布成功|作品发布成功|提交成功|发布完成|发布失败|提交失败|安全验证|请完成验证|拖动滑块/.test(text);
        },
        { timeout: 60_000 },
      ).catch(() => undefined);
      return readSnapshot(page);
    },
    async close() {
      await browser?.close().catch(() => undefined);
      browser = null;
      page = null;
    },
  };
}

export function holdDouyinBrowser(accountId: string): (() => void) | null {
  const locks = loginLocks();
  if (locks.opening.has(accountId)) return null;
  locks.opening.add(accountId);
  return () => locks.opening.delete(accountId);
}

export async function beginCreatorLogin(root: string, accountId: string): Promise<{ status: 'opening'; message: string }> {
  const paths = accountSessionPaths(root, accountId);
  if (!paths) throw new Error('账号编号不正确。');
  const locks = loginLocks();
  if (locks.opening.has(accountId)) {
    return { status: 'opening', message: '登录窗口已经打开。请在那个窗口里完成创作者中心登录。' };
  }
  locks.opening.add(accountId);
  void finishLogin(root, accountId, paths.profileDir).finally(() => locks.opening.delete(accountId));
  return {
    status: 'opening',
    message: '已尝试打开可见浏览器。请在窗口里登录创作者中心，不要把验证码交给别人。登录只写在本机 data 目录。',
  };
}

function loginLocks(): { opening: Set<string>; note: Map<string, string> } {
  const holder = globalThis as unknown as { __gaotaiDouyinOpening?: Set<string>; __gaotaiDouyinNote?: Map<string, string> };
  holder.__gaotaiDouyinOpening ??= new Set();
  holder.__gaotaiDouyinNote ??= new Map();
  return { opening: holder.__gaotaiDouyinOpening, note: holder.__gaotaiDouyinNote };
}

async function finishLogin(root: string, accountId: string, profileDir: string): Promise<void> {
  let page: Page | null = null;
  let browser: Browser | null = null;
  try {
    const opened = await launchChrome(profileDir);
    browser = opened.browser;
    page = opened.page;
    const result = await waitUntilCreatorLoggedIn(
      {
        async open() {
          await page!.goto(CREATOR_UPLOAD_URL, { waitUntil: 'domcontentloaded', timeout: 45_000 });
          await revealLogin(page!);
        },
        read: () => readSnapshot(page!),
        close: async () => undefined,
      },
      { timeoutMs: 8 * 60 * 1000, intervalMs: 2000, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) },
    );
    const locks = loginLocks();
    if (result === 'ready') {
      locks.note.delete(accountId);
      await writeSessionReady(root, accountId, new Date().toISOString());
    } else if (result === 'challenge') {
      locks.note.set(accountId, '创作者中心要求验证。请在浏览器里自己完成，稿台不会代过验证。');
      await writeSessionAbsent(root, accountId);
    } else {
      locks.note.set(accountId, '等待登录超时，或窗口被关掉了。可以再打开一次。');
      await writeSessionAbsent(root, accountId);
    }
  } catch (error) {
    loginLocks().note.set(accountId, chromeFailure(error));
    await writeSessionAbsent(root, accountId);
  } finally {
    await browser?.close().catch(() => undefined);
  }
}

export async function creatorSessionView(root: string, accountId: string): Promise<{ status: 'ready' | 'absent' | 'opening'; detail: string }> {
  const locks = loginLocks();
  if (locks.opening.has(accountId)) {
    return { status: 'opening', detail: '浏览器已打开，等待你在创作者中心登录。' };
  }
  const state = await readSessionState(root, accountId);
  if (state.status === 'ready') return { status: 'ready', detail: '本机已保存创作者中心登录会话。发布时会复用它。' };
  return { status: 'absent', detail: locks.note.get(accountId) ?? '还没有可用的创作者中心登录。' };
}

export async function forgetCreatorSession(root: string, accountId: string): Promise<void> {
  await removeAccountSession(root, accountId);
}
