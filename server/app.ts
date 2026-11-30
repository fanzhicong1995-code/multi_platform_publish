import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';

import { exchangeDouyinCode } from './adapters/douyin.ts';
import { beginCreatorLogin, creatorSessionView, forgetCreatorSession } from './adapters/douyin-browser-chrome.ts';
import { createRegistry, listAdapters } from './adapters/registry.ts';
import type { CredentialField, PlatformAdapter, PlatformId } from './adapters/types.ts';
import {
  DUMMY_PASSWORD_HASH,
  clearSessionCookie,
  currentUser,
  hashPassword,
  setSessionCookie,
  verifyPassword,
  type SessionUser,
} from './auth.ts';
import { openDatabase, parseStringRecord, type AppDb } from './db.ts';
import { HttpError } from './http-error.ts';
import {
  SCHEDULE_GRACE_MS,
  cancelJob,
  createJob,
  processDueJobs,
  recoverInterrupted,
  retryJob,
  type JobRow,
  type JobServiceDeps,
  type TargetRow,
} from './jobs.ts';
import {
  MAX_IMAGES,
  MAX_VIDEOS,
  UPLOAD_MAX_BYTES,
  decodeOriginalName,
  extensionForMime,
  mediaKind,
  removeFileIfExists,
  safeStoredPath,
} from './media.ts';
import { presentAccount, presentJob, presentPlatform, presentWork } from './present.ts';
import { JOB_STATUSES, STATUS_LABEL } from './status.ts';
import { SHANGHAI_TZ, formatShanghai, nowIso } from './time.ts';

export interface CreateAppOptions {
  dataDir: string;
  sessionSecret: string;
  uploadsDir?: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  scheduleGraceMs?: number;
  adapters?: PlatformAdapter[];
  uploadMaxBytes?: number;
  douyinSessionsRoot?: string;
  createDouyinBrowser?: JobServiceDeps['createDouyinBrowser'];
  serveStatic?: boolean;
  distDir?: string;
  /** 为 false 时，创建和重试任务不会立刻执行，便于测试调度器本身。 */
  autoRun?: boolean;
}

interface WorkRow {
  id: string;
  title: string;
  body: string;
  created_at: string;
  updated_at: string;
}

interface MediaRow {
  id: string;
  work_id: string;
  kind: 'image' | 'video';
  stored_name: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

interface AccountRow {
  id: string;
  platform: string;
  display_name: string;
  credentials_json: string;
  created_at: string;
  updated_at: string;
}

function redact(message: string, secrets: string[]): string {
  let output = message;
  const values = secrets.filter((value) => value.trim().length >= 6).sort((a, b) => b.length - a.length);
  for (const secret of values) output = output.split(secret).join('［已隐藏］');
  return output;
}

function asyncRoute(fn: (req: Request, res: Response) => Promise<void> | void) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res)).catch(next);
  };
}

function cleanText(value: unknown, label: string, max: number, allowEmpty = false): string {
  if (typeof value !== 'string') throw new HttpError(400, `请填写${label}。`);
  const text = value.trim();
  if (!text && !allowEmpty) throw new HttpError(400, `请填写${label}。`);
  if ([...text].length > max) throw new HttpError(400, `${label}请控制在 ${max} 个字符以内。`);
  return text;
}

function mergeCredentials(
  fields: CredentialField[],
  existing: Record<string, string>,
  incoming: unknown,
  clearKeys: unknown,
): Record<string, string> {
  const allowed = new Set(fields.map((field) => field.key));
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(existing)) {
    if (allowed.has(key)) next[key] = value;
  }
  if (Array.isArray(clearKeys)) {
    for (const key of clearKeys) {
      if (typeof key === 'string' && allowed.has(key)) delete next[key];
    }
  }
  if (incoming && typeof incoming === 'object' && !Array.isArray(incoming)) {
    const record = incoming as Record<string, unknown>;
    for (const field of fields) {
      if (field.generated) continue;
      if (!(field.key in record)) continue;
      const raw = record[field.key];
      if (typeof raw !== 'string') throw new HttpError(400, `${field.label}必须是文本。`);
      const value = raw.trim();
      if (!value) continue;
      if (value.length > 4096) throw new HttpError(400, `${field.label}太长。`);
      if (/[\r\n\0]/.test(value)) throw new HttpError(400, `${field.label}不能包含换行。`);
      next[field.key] = value;
      if (field.key === 'access_token') delete next.token_expires_at;
    }
  }
  if (next.publish_channel && next.publish_channel !== 'openapi' && next.publish_channel !== 'browser') {
    delete next.publish_channel;
  }
  return next;
}

function withDouyinDefault(platform: string, credentials: Record<string, string>): Record<string, string> {
  if (platform !== 'douyin') return credentials;
  if (credentials.publish_channel !== 'openapi') credentials.publish_channel = 'browser';
  return credentials;
}

function snapshotUses(db: AppDb, storedName: string): boolean {
  const rows = db.all<{ snapshot_json: string }>('SELECT snapshot_json FROM jobs');
  for (const row of rows) {
    try {
      const snapshot = JSON.parse(row.snapshot_json) as { media?: { stored_name?: string }[] };
      if (snapshot.media?.some((item) => item.stored_name === storedName)) return true;
    } catch {
      // 损坏的快照不阻止删除未被引用的新文件。
    }
  }
  return false;
}

export function createApp(options: CreateAppOptions) {
  const uploadsDir = options.uploadsDir ?? path.join(options.dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const db = openDatabase(path.join(options.dataDir, 'app.db'));
  const registry = createRegistry(options.adapters);
  const fetchImpl = options.fetchImpl ?? fetch;
  const deps: JobServiceDeps = {
    db,
    uploadsDir,
    registry,
    fetchImpl,
    douyinSessionsRoot: options.douyinSessionsRoot ?? path.join(options.dataDir, 'douyin-browser'),
    createDouyinBrowser: options.createDouyinBrowser,
    now: options.now ?? (() => new Date()),
    scheduleGraceMs: options.scheduleGraceMs ?? SCHEDULE_GRACE_MS,
    runtime: { busy: false },
  };
  const uploadMax = options.uploadMaxBytes ?? UPLOAD_MAX_BYTES;
  const autoRun = options.autoRun !== false;

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, uploadsDir),
      filename: (_req, file, cb) => {
        const ext = extensionForMime(file.mimetype) ?? '';
        cb(null, `${randomUUID()}${ext}`);
      },
    }),
    limits: { fileSize: uploadMax, files: MAX_IMAGES + MAX_VIDEOS },
    fileFilter: (_req, file, cb) => {
      if (!mediaKind(file.mimetype)) {
        cb(new HttpError(400, '只支持 jpg、png、webp、gif、mp4、webm、mov。'));
        return;
      }
      cb(null, true);
    },
  });

  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  function userOf(req: Request): SessionUser | null {
    return currentUser(db, req, options.sessionSecret);
  }

  function requireUser(req: Request, res: Response, next: NextFunction) {
    const user = userOf(req);
    if (!user) {
      res.status(401).json({ error: '请先登录。' });
      return;
    }
    res.locals.user = user;
    next();
  }

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      timezone: SHANGHAI_TZ,
      now: formatShanghai(deps.now()),
    });
  });

  app.get('/api/platforms', (_req, res) => {
    res.json({ platforms: listAdapters(registry).map(presentPlatform) });
  });

  app.get('/api/auth/session', (req, res) => {
    const count = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users');
    res.json({
      needsSetup: Number(count?.n ?? 0) === 0,
      user: userOf(req),
    });
  });

  app.post(
    '/api/auth/setup',
    asyncRoute((req, res) => {
      const count = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users');
      if (Number(count?.n ?? 0) > 0) throw new HttpError(409, '已经创建过本地管理员。');
      const username = cleanText(req.body?.username, '用户名', 32);
      const password = cleanText(req.body?.password, '密码', 128);
      if (!/^[\p{L}\p{N}_-]{2,32}$/u.test(username)) {
        throw new HttpError(400, '用户名请使用 2 到 32 位的字母、数字、中文、下划线或连字符。');
      }
      if ([...password].length < 8) throw new HttpError(400, '密码至少 8 位。');
      const id = randomUUID();
      const now = nowIso(deps.now());
      db.run(
        'INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)',
        id,
        username,
        hashPassword(password),
        now,
      );
      setSessionCookie(res, id, options.sessionSecret);
      res.status(201).json({ user: { id, username } });
    }),
  );

  app.post(
    '/api/auth/login',
    asyncRoute((req, res) => {
      const count = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users');
      if (Number(count?.n ?? 0) === 0) throw new HttpError(400, '请先创建本地管理员。');
      const username = cleanText(req.body?.username, '用户名', 32);
      const password = cleanText(req.body?.password, '密码', 128);
      const user = db.get<{ id: string; username: string; password_hash: string }>(
        'SELECT id, username, password_hash FROM users WHERE username = ?',
        username,
      );
      const hash = user?.password_hash ?? DUMMY_PASSWORD_HASH;
      const matched = verifyPassword(password, hash);
      if (!user || !matched) throw new HttpError(401, '用户名或密码不正确。');
      setSessionCookie(res, user.id, options.sessionSecret);
      res.json({ user: { id: user.id, username: user.username } });
    }),
  );

  app.post('/api/auth/logout', (_req, res) => {
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  app.get('/api/meta', requireUser, (_req, res) => {
    res.json({
      timezone: SHANGHAI_TZ,
      now: formatShanghai(deps.now()),
      uploadMaxBytes: uploadMax,
      maxImages: MAX_IMAGES,
      maxVideos: MAX_VIDEOS,
      scheduleGraceMinutes: Math.round(deps.scheduleGraceMs / 60_000),
      platforms: listAdapters(registry).map(presentPlatform),
      statuses: JOB_STATUSES.map((id) => ({ id, label: STATUS_LABEL[id] })),
    });
  });

  async function showAccount(row: AccountRow) {
    const adapter = registry.get(row.platform as PlatformId);
    const session =
      row.platform === 'douyin' && deps.douyinSessionsRoot
        ? await creatorSessionView(deps.douyinSessionsRoot, row.id)
        : null;
    return presentAccount(row, adapter, session);
  }

  app.get(
    '/api/accounts',
    requireUser,
    asyncRoute(async (_req, res) => {
      const rows = db.all<AccountRow>('SELECT * FROM accounts ORDER BY created_at DESC');
      const accounts = [];
      for (const row of rows) accounts.push(await showAccount(row));
      res.json({ accounts });
    }),
  );

  app.post(
    '/api/accounts',
    requireUser,
    asyncRoute(async (req, res) => {
      const platform = cleanText(req.body?.platform, '平台', 40);
      const adapter = registry.get(platform as PlatformId);
      if (!adapter) throw new HttpError(400, '不支持的平台。');
      const displayName = cleanText(req.body?.displayName, '账号名称', 40);
      const credentials = withDouyinDefault(adapter.id, mergeCredentials(adapter.credentialFields, {}, req.body?.credentials, []));
      const now = nowIso(deps.now());
      const id = randomUUID();
      db.run(
        `INSERT INTO accounts (id, platform, display_name, credentials_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        id,
        adapter.id,
        displayName,
        JSON.stringify(credentials),
        now,
        now,
      );
      const row = db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', id);
      res.status(201).json({ account: await showAccount(row!) });
    }),
  );

  app.patch(
    '/api/accounts/:id',
    requireUser,
    asyncRoute(async (req, res) => {
      const row = db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', req.params.id);
      if (!row) throw new HttpError(404, '账号不存在。');
      const adapter = registry.get(row.platform as PlatformId);
      if (!adapter) throw new HttpError(400, '账号所属平台不受支持。');
      const displayName =
        req.body?.displayName === undefined ? row.display_name : cleanText(req.body.displayName, '账号名称', 40);
      const credentials = withDouyinDefault(
        adapter.id,
        mergeCredentials(adapter.credentialFields, parseStringRecord(row.credentials_json), req.body?.credentials, req.body?.clearKeys),
      );
      const now = nowIso(deps.now());
      db.run(
        'UPDATE accounts SET display_name = ?, credentials_json = ?, updated_at = ? WHERE id = ?',
        displayName,
        JSON.stringify(credentials),
        now,
        row.id,
      );
      const next = db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', row.id);
      res.json({ account: await showAccount(next!) });
    }),
  );

  app.delete(
    '/api/accounts/:id',
    requireUser,
    asyncRoute(async (req, res) => {
      const row = db.get<{ id: string }>('SELECT id FROM accounts WHERE id = ?', req.params.id);
      if (!row) throw new HttpError(404, '账号不存在。');
      const active = db.get<{ id: string }>(
        `SELECT id FROM job_targets
         WHERE account_id = ? AND status IN ('pending', 'scheduled', 'publishing')
         LIMIT 1`,
        row.id,
      );
      if (active) throw new HttpError(409, '该账号还有未完成的发布任务，不能删除。');
      db.run('DELETE FROM accounts WHERE id = ?', row.id);
      if (deps.douyinSessionsRoot) await forgetCreatorSession(deps.douyinSessionsRoot, row.id);
      res.json({ ok: true });
    }),
  );

  app.post(
    '/api/accounts/:id/douyin/browser-login',
    requireUser,
    asyncRoute(async (req, res) => {
      const row = db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', req.params.id);
      if (!row) throw new HttpError(404, '账号不存在。');
      if (row.platform !== 'douyin') throw new HttpError(400, '只有抖音账号可以登录创作者中心。');
      const credentials = parseStringRecord(row.credentials_json);
      if (credentials.publish_channel === 'openapi') {
        throw new HttpError(400, '这个账号当前是开放平台接口。请先改成浏览器发布并保存。');
      }
      if (!deps.douyinSessionsRoot) throw new HttpError(500, '没有会话目录。');
      const result = await beginCreatorLogin(deps.douyinSessionsRoot, row.id);
      res.json(result);
    }),
  );

  app.get(
    '/api/accounts/:id/douyin/browser-session',
    requireUser,
    asyncRoute(async (req, res) => {
      const row = db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', req.params.id);
      if (!row) throw new HttpError(404, '账号不存在。');
      if (row.platform !== 'douyin') throw new HttpError(400, '只有抖音账号有创作者中心会话。');
      if (!deps.douyinSessionsRoot) throw new HttpError(500, '没有会话目录。');
      res.json(await creatorSessionView(deps.douyinSessionsRoot, row.id));
    }),
  );

  app.post(
    '/api/accounts/:id/douyin/exchange',
    requireUser,
    asyncRoute(async (req, res) => {
      const row = db.get<AccountRow>('SELECT * FROM accounts WHERE id = ?', req.params.id);
      if (!row) throw new HttpError(404, '账号不存在。');
      if (row.platform !== 'douyin') throw new HttpError(400, '只有抖音账号可以用授权码换取令牌。');
      const code = cleanText(req.body?.code, '授权码', 512);
      const credentials = parseStringRecord(row.credentials_json);
      const result = await exchangeDouyinCode({
        clientKey: credentials.client_key ?? '',
        clientSecret: credentials.client_secret ?? '',
        code,
        fetchImpl,
      });
      if (!result.ok) {
        throw new HttpError(400, redact(result.message, [credentials.client_secret ?? '', credentials.client_key ?? '', code]));
      }
      const expiresAt =
        result.token.expiresIn && result.token.expiresIn > 0
          ? new Date(deps.now().getTime() + result.token.expiresIn * 1000).toISOString()
          : '';
      credentials.access_token = result.token.accessToken;
      credentials.open_id = result.token.openId;
      if (expiresAt) credentials.token_expires_at = expiresAt;
      else delete credentials.token_expires_at;
      db.run(
        'UPDATE accounts SET credentials_json = ?, updated_at = ? WHERE id = ?',
        JSON.stringify(credentials),
        nowIso(deps.now()),
        row.id,
      );
      res.json({
        ok: true,
        openId: result.token.openId,
        expiresAtText: expiresAt ? formatShanghai(expiresAt) : null,
        message: '已把 access_token 和 open_id 写入本地数据库。发布时才会调用抖音接口。',
      });
    }),
  );

  function discard(files: Express.Multer.File[] | undefined) {
    for (const file of files ?? []) removeFileIfExists(file.path);
  }

  function assertMediaCounts(existing: MediaRow[], files: Express.Multer.File[]) {
    let images = existing.filter((item) => item.kind === 'image').length;
    let videos = existing.filter((item) => item.kind === 'video').length;
    for (const file of files) {
      const kind = mediaKind(file.mimetype);
      if (!kind) {
        discard(files);
        throw new HttpError(400, '只支持 jpg、png、webp、gif、mp4、webm、mov。');
      }
      if (kind === 'image') images += 1;
      else videos += 1;
    }
    if (images > MAX_IMAGES) {
      discard(files);
      throw new HttpError(400, `一个作品最多 ${MAX_IMAGES} 张图片。`);
    }
    if (videos > MAX_VIDEOS) {
      discard(files);
      throw new HttpError(400, `一个作品最多 ${MAX_VIDEOS} 个视频。`);
    }
  }

  function insertMedia(workId: string, files: Express.Multer.File[], now: string) {
    for (const file of files) {
      const kind = mediaKind(file.mimetype);
      if (!kind) continue;
      db.run(
        `INSERT INTO work_media
          (id, work_id, kind, stored_name, original_name, mime_type, size_bytes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        randomUUID(),
        workId,
        kind,
        path.basename(file.filename),
        decodeOriginalName(file.originalname),
        file.mimetype,
        file.size,
        now,
      );
    }
  }

  function loadWork(id: string) {
    const work = db.get<WorkRow>('SELECT * FROM works WHERE id = ?', id);
    if (!work) return null;
    const media = db.all<MediaRow>(
      'SELECT * FROM work_media WHERE work_id = ? ORDER BY created_at ASC',
      id,
    );
    return presentWork(work, media);
  }

  app.get('/api/works', requireUser, (_req, res) => {
    const works = db.all<WorkRow>('SELECT * FROM works ORDER BY created_at DESC');
    res.json({
      works: works.map((work) =>
        presentWork(
          work,
          db.all<MediaRow>('SELECT * FROM work_media WHERE work_id = ? ORDER BY created_at ASC', work.id),
        ),
      ),
    });
  });

  app.post(
    '/api/works',
    requireUser,
    upload.array('files', MAX_IMAGES + MAX_VIDEOS),
    asyncRoute((req, res) => {
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      let committed = false;
      try {
        const title = cleanText(req.body?.title, '标题', 80);
        const body = cleanText(req.body?.body ?? '', '正文', 5000, true);
        assertMediaCounts([], files);
        const id = randomUUID();
        const now = nowIso(deps.now());
        db.transaction(() => {
          db.run(
            'INSERT INTO works (id, title, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
            id,
            title,
            body,
            now,
            now,
          );
          insertMedia(id, files, now);
        });
        committed = true;
        res.status(201).json({ work: loadWork(id) });
      } catch (error) {
        if (!committed) discard(files);
        throw error;
      }
    }),
  );

  app.patch(
    '/api/works/:id',
    requireUser,
    asyncRoute((req, res) => {
      const row = db.get<WorkRow>('SELECT * FROM works WHERE id = ?', req.params.id);
      if (!row) throw new HttpError(404, '作品不存在。');
      const title = req.body?.title === undefined ? row.title : cleanText(req.body.title, '标题', 80);
      const body = req.body?.body === undefined ? row.body : cleanText(req.body.body, '正文', 5000, true);
      db.run('UPDATE works SET title = ?, body = ?, updated_at = ? WHERE id = ?', title, body, nowIso(deps.now()), row.id);
      res.json({ work: loadWork(row.id) });
    }),
  );

  app.post(
    '/api/works/:id/media',
    requireUser,
    upload.array('files', MAX_IMAGES + MAX_VIDEOS),
    asyncRoute((req, res) => {
      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      let committed = false;
      try {
        const row = db.get<WorkRow>('SELECT * FROM works WHERE id = ?', req.params.id);
        if (!row) throw new HttpError(404, '作品不存在。');
        const existing = db.all<MediaRow>('SELECT * FROM work_media WHERE work_id = ?', row.id);
        assertMediaCounts(existing, files);
        if (files.length === 0) throw new HttpError(400, '请选择文件。');
        const now = nowIso(deps.now());
        db.transaction(() => {
          insertMedia(row.id, files, now);
          db.run('UPDATE works SET updated_at = ? WHERE id = ?', now, row.id);
        });
        committed = true;
        res.status(201).json({ work: loadWork(row.id) });
      } catch (error) {
        if (!committed) discard(files);
        throw error;
      }
    }),
  );

  app.delete(
    '/api/works/:id/media/:mediaId',
    requireUser,
    asyncRoute((req, res) => {
      const media = db.get<MediaRow>(
        'SELECT * FROM work_media WHERE id = ? AND work_id = ?',
        req.params.mediaId,
        req.params.id,
      );
      if (!media) throw new HttpError(404, '文件不存在。');
      db.run('DELETE FROM work_media WHERE id = ?', media.id);
      db.run('UPDATE works SET updated_at = ? WHERE id = ?', nowIso(deps.now()), req.params.id);
      if (!snapshotUses(db, media.stored_name)) {
        const full = safeStoredPath(uploadsDir, media.stored_name);
        if (full) removeFileIfExists(full);
      }
      res.json({ work: loadWork(req.params.id) });
    }),
  );

  app.delete(
    '/api/works/:id',
    requireUser,
    asyncRoute((req, res) => {
      const row = db.get<WorkRow>('SELECT * FROM works WHERE id = ?', req.params.id);
      if (!row) throw new HttpError(404, '作品不存在。');
      const used = db.get<{ id: string }>('SELECT id FROM jobs WHERE work_id = ? LIMIT 1', row.id);
      if (used) throw new HttpError(409, '已有发布任务引用该作品，为保留任务记录，不能删除。');
      const media = db.all<MediaRow>('SELECT * FROM work_media WHERE work_id = ?', row.id);
      db.run('DELETE FROM works WHERE id = ?', row.id);
      for (const item of media) {
        if (snapshotUses(db, item.stored_name)) continue;
        const full = safeStoredPath(uploadsDir, item.stored_name);
        if (full) removeFileIfExists(full);
      }
      res.json({ ok: true });
    }),
  );

  app.get(
    '/api/media/:id',
    requireUser,
    asyncRoute((req, res) => {
      const media = db.get<MediaRow>('SELECT * FROM work_media WHERE id = ?', req.params.id);
      if (!media) throw new HttpError(404, '文件不存在。');
      const full = safeStoredPath(uploadsDir, media.stored_name);
      if (!full || !fs.existsSync(full)) throw new HttpError(404, '文件已丢失。');
      res.setHeader('Content-Type', media.mime_type);
      res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(media.original_name)}`);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.sendFile(full);
    }),
  );

  function loadJob(id: string) {
    const job = db.get<JobRow>('SELECT * FROM jobs WHERE id = ?', id);
    if (!job) return null;
    const targets = db.all<TargetRow>('SELECT * FROM job_targets WHERE job_id = ? ORDER BY rowid ASC', id);
    return presentJob(job, targets, registry);
  }

  app.get('/api/jobs', requireUser, (_req, res) => {
    const jobs = db.all<JobRow>('SELECT * FROM jobs ORDER BY created_at DESC');
    res.json({
      jobs: jobs.map((job) =>
        presentJob(
          job,
          db.all<TargetRow>('SELECT * FROM job_targets WHERE job_id = ? ORDER BY rowid ASC', job.id),
          registry,
        ),
      ),
    });
  });

  app.get(
    '/api/jobs/:id',
    requireUser,
    asyncRoute((req, res) => {
      const job = loadJob(req.params.id);
      if (!job) throw new HttpError(404, '任务不存在。');
      res.json({ job });
    }),
  );

  app.post(
    '/api/jobs',
    requireUser,
    asyncRoute(async (req, res) => {
      const accountIds = Array.isArray(req.body?.accountIds) ? (req.body.accountIds as unknown[]) : [];
      if (!accountIds.every((id) => typeof id === 'string')) throw new HttpError(400, '账号选择不正确。');
      const mode = req.body?.mode;
      const id = createJob(deps, {
        workId: cleanText(req.body?.workId, '作品', 80),
        accountIds: accountIds as string[],
        mode,
        scheduledLocal: typeof req.body?.scheduledLocal === 'string' ? req.body.scheduledLocal : undefined,
      });
      if (mode === 'immediate' && autoRun) await processDueJobs(deps);
      res.status(201).json({ job: loadJob(id) });
    }),
  );

  app.post(
    '/api/jobs/:id/cancel',
    requireUser,
    asyncRoute((req, res) => {
      cancelJob(deps, req.params.id);
      res.json({ job: loadJob(req.params.id) });
    }),
  );

  app.post(
    '/api/jobs/:id/retry',
    requireUser,
    asyncRoute(async (req, res) => {
      retryJob(deps, req.params.id);
      if (autoRun) await processDueJobs(deps);
      res.json({ job: loadJob(req.params.id) });
    }),
  );

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: '接口不存在。' });
  });

  if (options.serveStatic && options.distDir) {
    const distDir = options.distDir;
    app.use(express.static(distDir));
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      if (req.path.startsWith('/api/')) return next();
      res.sendFile(path.join(distDir, 'index.html'), (error) => {
        if (error) next();
      });
    });
  }

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        res.status(400).json({ error: `单个文件不能超过 ${Math.round(uploadMax / 1024 / 1024)}MB。` });
        return;
      }
      res.status(400).json({ error: '上传没有完成。' });
      return;
    }
    if (error instanceof SyntaxError && 'body' in error) {
      res.status(400).json({ error: '请求体不是合法的 JSON。' });
      return;
    }
    console.error(error instanceof Error ? error.stack : error);
    res.status(500).json({ error: '服务器内部错误。' });
  });

  return {
    app,
    db,
    deps,
    processDueJobs: () => processDueJobs(deps),
    recoverInterrupted: () => recoverInterrupted(deps),
    close: () => db.close(),
  };
}
