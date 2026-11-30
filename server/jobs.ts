import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

import type { PlatformAdapter, PlatformId, PublishContext, PublishResult } from './adapters/types.ts';
import { parseStringRecord, type AppDb } from './db.ts';
import { HttpError } from './http-error.ts';
import { safeStoredPath } from './media.ts';
import { aggregateJobStatus, type TargetStatus } from './status.ts';
import { nowIso, shanghaiLocalToUtcIso } from './time.ts';

export const SCHEDULE_GRACE_MS = 10 * 60 * 1000;
const MIN_LEAD_MS = 30 * 1000;

export interface JobRow {
  id: string;
  work_id: string;
  work_title: string;
  mode: 'immediate' | 'scheduled';
  scheduled_at: string;
  status: string;
  snapshot_json: string;
  created_at: string;
  updated_at: string;
}

export interface TargetRow {
  id: string;
  job_id: string;
  account_id: string | null;
  account_name: string;
  platform: string;
  status: string;
  message: string;
  external_id: string | null;
  started_at: string | null;
  finished_at: string | null;
}

interface AccountRow {
  id: string;
  platform: string;
  display_name: string;
  credentials_json: string;
}

interface WorkRow {
  id: string;
  title: string;
  body: string;
}

interface MediaRow {
  id: string;
  kind: 'image' | 'video';
  stored_name: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
}

export interface WorkSnapshot {
  title: string;
  body: string;
  media: MediaRow[];
}

interface Runtime {
  busy: boolean;
}

export interface JobServiceDeps {
  db: AppDb;
  uploadsDir: string;
  registry: Map<PlatformId, PlatformAdapter>;
  fetchImpl: typeof fetch;
  douyinSessionsRoot?: string;
  createDouyinBrowser?: PublishContext['createDouyinBrowser'];
  now: () => Date;
  scheduleGraceMs: number;
  runtime: Runtime;
}

function lateMessage(graceMs: number): string {
  const minutes = Math.max(1, Math.round(graceMs / 60_000));
  return `计划时间已过去超过 ${minutes} 分钟，当时服务没有执行该任务。为避免过期内容被补发，未向平台发起发布。如果仍要发布，请重试。`;
}

function redactSecrets(message: string, credentials: Record<string, string>): string {
  let output = message;
  const values = Object.values(credentials).filter((value) => value.trim().length >= 6);
  for (const secret of values.sort((a, b) => b.length - a.length)) {
    output = output.split(secret).join('［已隐藏］');
  }
  return output;
}

export function createJob(
  deps: JobServiceDeps,
  input: { workId: string; accountIds: string[]; mode: 'immediate' | 'scheduled'; scheduledLocal?: string },
): string {
  const mode = input.mode;
  if (mode !== 'immediate' && mode !== 'scheduled') throw new HttpError(400, '请选择立即发布或定时发布。');
  const accountIds = [...new Set(input.accountIds.map((id) => id.trim()).filter(Boolean))];
  if (accountIds.length === 0) throw new HttpError(400, '请至少选择一个账号。');

  const work = deps.db.get<WorkRow>('SELECT id, title, body FROM works WHERE id = ?', input.workId);
  if (!work) throw new HttpError(404, '作品不存在。');
  const media = deps.db.all<MediaRow>(
    `SELECT id, kind, stored_name, original_name, mime_type, size_bytes
     FROM work_media WHERE work_id = ? ORDER BY created_at ASC`,
    work.id,
  );
  const snapshot: WorkSnapshot = { title: work.title, body: work.body, media };

  const now = nowIso(deps.now());
  let scheduledAt = now;
  if (mode === 'scheduled') {
    if (!input.scheduledLocal) throw new HttpError(400, '请填写北京时间的计划发布时间。');
    const utc = shanghaiLocalToUtcIso(input.scheduledLocal);
    if (!utc) throw new HttpError(400, '计划时间格式应为 YYYY-MM-DDTHH:mm，并按北京时间理解。');
    if (Date.parse(utc) < deps.now().getTime() + MIN_LEAD_MS) {
      throw new HttpError(400, '定时须晚于当前北京时间至少 30 秒。');
    }
    scheduledAt = utc;
  }

  const accounts: AccountRow[] = [];
  for (const accountId of accountIds) {
    const account = deps.db.get<AccountRow>(
      'SELECT id, platform, display_name, credentials_json FROM accounts WHERE id = ?',
      accountId,
    );
    if (!account) throw new HttpError(400, '有账号不存在，请刷新后重选。');
    if (!deps.registry.has(account.platform as PlatformId)) throw new HttpError(400, '账号所属平台不受支持。');
    accounts.push(account);
  }

  const jobId = randomUUID();
  const status = mode === 'scheduled' ? 'scheduled' : 'pending';
  const message = mode === 'scheduled' ? '等待到达计划时间。尚未向平台发起发布。' : '等待执行。尚未向平台发起发布。';

  deps.db.transaction(() => {
    deps.db.run(
      `INSERT INTO jobs (id, work_id, work_title, mode, scheduled_at, status, snapshot_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      jobId,
      work.id,
      work.title,
      mode,
      scheduledAt,
      status,
      JSON.stringify(snapshot),
      now,
      now,
    );
    for (const account of accounts) {
      deps.db.run(
        `INSERT INTO job_targets
          (id, job_id, account_id, account_name, platform, status, message, external_id, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`,
        randomUUID(),
        jobId,
        account.id,
        account.display_name,
        account.platform,
        status,
        message,
      );
    }
  });
  return jobId;
}

export function cancelJob(deps: JobServiceDeps, jobId: string): void {
  const job = deps.db.get<JobRow>('SELECT * FROM jobs WHERE id = ?', jobId);
  if (!job) throw new HttpError(404, '任务不存在。');
  if (job.status === 'publishing') throw new HttpError(409, '任务正在执行，不能取消。');
  if (job.status !== 'pending' && job.status !== 'scheduled') throw new HttpError(409, '只有尚未执行的任务可以取消。');
  const now = nowIso(deps.now());
  const message = '已取消，未向平台发起发布。';
  const changed = deps.db.transaction(() => {
    const result = deps.db.run(
      `UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('pending', 'scheduled')`,
      now,
      jobId,
    );
    if (result.changes !== 1) return 0;
    deps.db.run(
      `UPDATE job_targets
       SET status = 'cancelled', message = ?, finished_at = ?
       WHERE job_id = ? AND status IN ('pending', 'scheduled')`,
      message,
      now,
      jobId,
    );
    return 1;
  });
  if (!changed) throw new HttpError(409, '任务状态已经变化，请刷新。');
}

export function retryJob(deps: JobServiceDeps, jobId: string): void {
  const job = deps.db.get<JobRow>('SELECT * FROM jobs WHERE id = ?', jobId);
  if (!job) throw new HttpError(404, '任务不存在。');
  if (job.status === 'publishing' || job.status === 'pending' || job.status === 'scheduled') {
    throw new HttpError(409, '任务还没结束，不用重试。');
  }
  const targets = deps.db.all<TargetRow>('SELECT * FROM job_targets WHERE job_id = ?', jobId);
  const retryable = targets.filter(
    (target) => target.status === 'failed' || target.status === 'not_configured' || target.status === 'needs_login',
  );
  if (retryable.length === 0) throw new HttpError(400, '没有可以重试的目标。已发布的目标不会重复发送。');
  const now = nowIso(deps.now());
  deps.db.transaction(() => {
    for (const target of retryable) {
      deps.db.run(
        `UPDATE job_targets
         SET status = 'pending', message = ?, external_id = NULL, started_at = NULL, finished_at = NULL
         WHERE id = ? AND status IN ('failed', 'not_configured', 'needs_login')`,
        '等待重试。尚未向平台发起发布。',
        target.id,
      );
    }
    const latest = deps.db.all<{ status: TargetStatus }>('SELECT status FROM job_targets WHERE job_id = ?', jobId);
    deps.db.run(
      `UPDATE jobs SET status = ?, scheduled_at = ?, updated_at = ? WHERE id = ?`,
      aggregateJobStatus(latest.map((item) => item.status)),
      now,
      now,
      jobId,
    );
  });
}

export function recoverInterrupted(deps: JobServiceDeps): number {
  const now = nowIso(deps.now());
  const publishingTargets = deps.db.all<{ id: string; job_id: string }>(
    `SELECT id, job_id FROM job_targets WHERE status = 'publishing'`,
  );
  const publishingJobs = deps.db.all<{ id: string }>(`SELECT id FROM jobs WHERE status = 'publishing'`);
  if (publishingTargets.length === 0 && publishingJobs.length === 0) return 0;
  const jobIds = new Set<string>([
    ...publishingTargets.map((target) => target.job_id),
    ...publishingJobs.map((job) => job.id),
  ]);
  deps.db.transaction(() => {
    for (const target of publishingTargets) {
      deps.db.run(
        `UPDATE job_targets
         SET status = 'failed', message = ?, finished_at = ?
         WHERE id = ? AND status = 'publishing'`,
        '服务在发布过程中中断，未能确认外部平台是否已收到请求。请到对应平台后台核对，确认没有重复后再重试。',
        now,
        target.id,
      );
    }
    for (const jobId of jobIds) {
      const targets = deps.db.all<{ status: string }>('SELECT status FROM job_targets WHERE job_id = ?', jobId);
      const untouched = targets.every((target) => target.status === 'pending' || target.status === 'scheduled');
      if (untouched) {
        const job = deps.db.get<{ mode: string }>('SELECT mode FROM jobs WHERE id = ?', jobId);
        deps.db.run(
          'UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?',
          job?.mode === 'scheduled' ? 'scheduled' : 'pending',
          now,
          jobId,
        );
      } else {
        writeAggregate(deps, jobId, now);
      }
    }
  });
  return publishingTargets.length + publishingJobs.length;
}

function writeAggregate(deps: JobServiceDeps, jobId: string, now: string): void {
  const latest = deps.db.all<{ status: TargetStatus }>('SELECT status FROM job_targets WHERE job_id = ?', jobId);
  deps.db.run(
    'UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?',
    aggregateJobStatus(latest.map((item) => item.status)),
    now,
    jobId,
  );
}

function readSnapshot(job: JobRow): WorkSnapshot | null {
  try {
    const value = JSON.parse(job.snapshot_json) as WorkSnapshot;
    if (!value || typeof value.title !== 'string' || typeof value.body !== 'string' || !Array.isArray(value.media)) {
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

function guardResult(result: PublishResult): PublishResult {
  if (
    result.status !== 'published' &&
    result.status !== 'failed' &&
    result.status !== 'not_configured' &&
    result.status !== 'needs_login'
  ) {
    return { status: 'failed', message: '适配器返回了无法识别的状态，未记为已发布。' };
  }
  if (result.status === 'published' && !result.externalId && !result.confirmedWithoutExternalId) {
    return { status: 'failed', message: '适配器报告成功但没有外部作品编号，未记为已发布。' };
  }
  if (!result.message.trim()) {
    return { ...result, message: result.status === 'published' ? '平台已接受。' : '没有返回说明。' };
  }
  return result;
}

async function finishTarget(deps: JobServiceDeps, targetId: string, result: PublishResult, now: string): Promise<void> {
  deps.db.run(
    `UPDATE job_targets
     SET status = ?, message = ?, external_id = ?, finished_at = ?
     WHERE id = ?`,
    result.status,
    result.message.slice(0, 1000),
    result.externalId ?? null,
    now,
    targetId,
  );
}

export async function processDueJobs(deps: JobServiceDeps): Promise<number> {
  if (deps.runtime.busy) return 0;
  deps.runtime.busy = true;
  try {
    const nowDate = deps.now();
    const now = nowIso(nowDate);
    const due = deps.db.all<JobRow>(
      `SELECT * FROM jobs
       WHERE status IN ('pending', 'scheduled') AND scheduled_at <= ?
       ORDER BY scheduled_at ASC
       LIMIT 3`,
      now,
    );
    let processed = 0;
    for (const job of due) {
      const claimed = deps.db.run(
        `UPDATE jobs SET status = 'publishing', updated_at = ?
         WHERE id = ? AND status IN ('pending', 'scheduled')`,
        now,
        job.id,
      );
      if (claimed.changes !== 1) continue;
      processed += 1;
      const overdue = nowDate.getTime() - Date.parse(job.scheduled_at) > deps.scheduleGraceMs;
      const targets = deps.db.all<TargetRow>(
        `SELECT * FROM job_targets WHERE job_id = ? ORDER BY rowid ASC`,
        job.id,
      );
      if (overdue) {
        for (const target of targets) {
          if (target.status !== 'pending' && target.status !== 'scheduled') continue;
          await finishTarget(deps, target.id, { status: 'failed', message: lateMessage(deps.scheduleGraceMs) }, now);
        }
        writeAggregate(deps, job.id, nowIso(deps.now()));
        continue;
      }

      const snapshot = readSnapshot(job);
      let missingFile = snapshot === null;
      const resolvedMedia = [];
      if (snapshot) {
        for (const item of snapshot.media) {
          const absolutePath = safeStoredPath(deps.uploadsDir, item.stored_name);
          if (!absolutePath || !fs.existsSync(absolutePath)) {
            missingFile = true;
            break;
          }
          const size = fs.statSync(absolutePath).size;
          resolvedMedia.push({
            id: item.id,
            kind: item.kind,
            absolutePath,
            originalName: item.original_name,
            mimeType: item.mime_type,
            sizeBytes: size,
          });
        }
      }

      for (const target of targets) {
        if (target.status !== 'pending' && target.status !== 'scheduled') continue;
        const started = nowIso(deps.now());
        if (missingFile || !snapshot) {
          await finishTarget(
            deps,
            target.id,
            {
              status: 'failed',
              message: snapshot ? '作品文件已丢失，未向平台发起发布。' : '作品快照损坏，未向平台发起发布。',
            },
            started,
          );
          continue;
        }
        const account = target.account_id
          ? deps.db.get<AccountRow>('SELECT id, platform, display_name, credentials_json FROM accounts WHERE id = ?', target.account_id)
          : undefined;
        if (!account) {
          await finishTarget(deps, target.id, { status: 'failed', message: '账号已不存在，未向平台发起发布。' }, started);
          continue;
        }
        const adapter = deps.registry.get(account.platform as PlatformId);
        if (!adapter) {
          await finishTarget(deps, target.id, { status: 'failed', message: '平台适配器不存在，未向平台发起发布。' }, started);
          continue;
        }
        deps.db.run(`UPDATE job_targets SET status = 'publishing', started_at = ? WHERE id = ?`, started, target.id);
        const credentials = parseStringRecord(account.credentials_json);
        let result: PublishResult;
        try {
          result = await adapter.publish({
            account: { id: account.id, displayName: account.display_name, credentials },
            work: { id: job.work_id, title: snapshot.title, body: snapshot.body, media: resolvedMedia },
            fetchImpl: deps.fetchImpl,
            douyinSessionsRoot: deps.douyinSessionsRoot,
            createDouyinBrowser: deps.createDouyinBrowser,
          });
        } catch (error) {
          console.error(`任务 ${job.id} 平台 ${account.platform} 执行异常`);
          if (error instanceof Error) console.error(error.name);
          result = {
            status: 'failed',
            message: '适配器执行异常，未能确认是否已向平台发布。请到平台后台核对后再重试。',
          };
        }
        const safe = guardResult(result);
        safe.message = redactSecrets(safe.message, credentials);
        await finishTarget(deps, target.id, safe, nowIso(deps.now()));
      }
      writeAggregate(deps, job.id, nowIso(deps.now()));
    }
    return processed;
  } finally {
    deps.runtime.busy = false;
  }
}
