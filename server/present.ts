import { resolveDouyinChannel } from './adapters/douyin-browser.ts';
import type { PlatformAdapter, PlatformId } from './adapters/types.ts';
import { parseStringRecord } from './db.ts';
import type { JobRow, TargetRow } from './jobs.ts';
import { STATUS_LABEL, type JobStatus } from './status.ts';
import { formatShanghai } from './time.ts';

interface AccountRow {
  id: string;
  platform: string;
  display_name: string;
  credentials_json: string;
  created_at: string;
  updated_at: string;
}

interface MediaRow {
  id: string;
  work_id: string;
  kind: 'image' | 'video';
  original_name: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

interface WorkRow {
  id: string;
  title: string;
  body: string;
  created_at: string;
  updated_at: string;
}

export function presentPlatform(adapter: PlatformAdapter) {
  return {
    id: adapter.id,
    name: adapter.name,
    shortName: adapter.shortName,
    seal: adapter.seal,
    summary: adapter.summary,
    implemented: adapter.implemented,
    intended: adapter.intended,
    credentialFields: adapter.credentialFields.map((field) => ({
      key: field.key,
      label: field.label,
      secret: field.secret,
      required: field.required,
      help: field.help,
      placeholder: field.placeholder ?? '',
      generated: Boolean(field.generated),
      options: field.options ?? [],
    })),
  };
}

export function presentAccount(
  row: AccountRow,
  adapter: PlatformAdapter | undefined,
  browserSession?: { status: 'ready' | 'absent' | 'opening'; detail: string } | null,
) {
  const credentials = parseStringRecord(row.credentials_json);
  const fields = adapter?.credentialFields ?? [];
  const required = fields.filter((field) => field.required);
  let credentialsComplete = required.every((field) => Boolean(credentials[field.key]?.trim()));
  let readinessLabel = credentialsComplete ? '凭证已齐' : '凭证未齐';
  let publishChannel: 'browser' | 'openapi' | null = null;
  let browserSessionStatus: 'ready' | 'absent' | 'opening' | null = null;
  if (row.platform === 'douyin') {
    publishChannel = resolveDouyinChannel(credentials);
    browserSessionStatus = browserSession?.status ?? 'absent';
    if (publishChannel === 'openapi') {
      credentialsComplete = Boolean(credentials.access_token?.trim() && credentials.open_id?.trim());
      readinessLabel = credentialsComplete ? '接口凭证已齐' : '接口凭证未齐';
    } else if (browserSessionStatus === 'ready') {
      credentialsComplete = true;
      readinessLabel = '创作者中心已登录';
    } else if (browserSessionStatus === 'opening') {
      credentialsComplete = false;
      readinessLabel = '正在等待登录';
    } else {
      credentialsComplete = false;
      readinessLabel = '待登录创作者中心';
    }
  }
  return {
    id: row.id,
    platform: row.platform,
    platformName: adapter?.name ?? row.platform,
    shortName: adapter?.shortName ?? row.platform,
    seal: adapter?.seal ?? '号',
    displayName: row.display_name,
    implemented: Boolean(adapter?.implemented),
    credentialsComplete,
    readinessLabel,
    publishChannel,
    browserSession: browserSessionStatus,
    browserSessionDetail: browserSession?.detail ?? '',
    credentials: fields.map((field) => {
      let raw = credentials[field.key]?.trim() ?? '';
      if (!raw && field.key === 'publish_channel' && row.platform === 'douyin') raw = 'browser';
      const value = field.secret ? undefined : raw ? formatCredential(field.key, raw) : undefined;
      return {
        key: field.key,
        label: field.label,
        secret: field.secret,
        required: field.required,
        help: field.help,
        placeholder: field.placeholder ?? '',
        generated: Boolean(field.generated),
        options: field.options ?? [],
        filled: Boolean(raw),
        value,
      };
    }),
    createdAtText: formatShanghai(row.created_at),
    updatedAtText: formatShanghai(row.updated_at),
  };
}

function formatCredential(key: string, value: string): string {
  if (key === 'token_expires_at') return formatShanghai(value) ?? value;
  return value;
}

export function presentWork(row: WorkRow, media: MediaRow[]) {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    media: media.map((item) => ({
      id: item.id,
      kind: item.kind,
      originalName: item.original_name,
      mimeType: item.mime_type,
      sizeBytes: item.size_bytes,
      url: `/api/media/${item.id}`,
    })),
    createdAtText: formatShanghai(row.created_at),
    updatedAtText: formatShanghai(row.updated_at),
  };
}

export function presentJob(row: JobRow, targets: TargetRow[], adapters: Map<PlatformId, PlatformAdapter>) {
  const status = row.status as JobStatus;
  return {
    id: row.id,
    workId: row.work_id,
    workTitle: row.work_title,
    mode: row.mode,
    modeLabel: row.mode === 'scheduled' ? '定时发布' : '立即发布',
    status,
    statusLabel: STATUS_LABEL[status] ?? status,
    scheduledAt: row.scheduled_at,
    scheduledAtText: formatShanghai(row.scheduled_at),
    createdAtText: formatShanghai(row.created_at),
    updatedAtText: formatShanghai(row.updated_at),
    targets: targets.map((target) => {
      const adapter = adapters.get(target.platform as PlatformId);
      const targetStatus = target.status as JobStatus;
      return {
        id: target.id,
        accountId: target.account_id,
        accountName: target.account_name,
        platform: target.platform,
        platformName: adapter?.name ?? target.platform,
        shortName: adapter?.shortName ?? target.platform,
        seal: adapter?.seal ?? '号',
        implemented: Boolean(adapter?.implemented),
        status: target.status,
        statusLabel: STATUS_LABEL[targetStatus] ?? target.status,
        message: target.message,
        externalId: target.external_id,
        startedAtText: formatShanghai(target.started_at),
        finishedAtText: formatShanghai(target.finished_at),
      };
    }),
  };
}
