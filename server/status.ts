export const JOB_STATUSES = [
  'pending',
  'scheduled',
  'publishing',
  'published',
  'failed',
  'not_configured',
  'needs_login',
  'partial',
  'cancelled',
] as const;

export const TARGET_STATUSES = [
  'pending',
  'scheduled',
  'publishing',
  'published',
  'failed',
  'not_configured',
  'needs_login',
  'cancelled',
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];
export type TargetStatus = (typeof TARGET_STATUSES)[number];

export const STATUS_LABEL: Record<JobStatus, string> = {
  pending: '待处理',
  scheduled: '已排期',
  publishing: '发布中',
  published: '已发布',
  failed: '失败',
  not_configured: '未配置',
  needs_login: '需要登录',
  partial: '部分完成',
  cancelled: '已取消',
};

/**
 * 没有任何目标真正发布成功时，不用「部分完成」。
 * 有失败也有未配置时，任务记为失败，各目标仍保留自己的状态。
 */
export function aggregateJobStatus(statuses: readonly TargetStatus[]): JobStatus {
  if (statuses.length === 0) return 'failed';
  const counts = {
    pending: 0,
    scheduled: 0,
    publishing: 0,
    published: 0,
    failed: 0,
    not_configured: 0,
    needs_login: 0,
    cancelled: 0,
  };
  for (const status of statuses) counts[status] += 1;
  const total = statuses.length;
  if (counts.publishing > 0) return 'publishing';
  if (counts.pending > 0) return 'pending';
  if (counts.scheduled === total) return 'scheduled';
  // 还有目标没跑完，但已经有结果。保持可被调度器捡起。
  if (counts.scheduled > 0) return 'pending';
  if (counts.published === total) return 'published';
  if (counts.failed === total) return 'failed';
  if (counts.not_configured === total) return 'not_configured';
  if (counts.needs_login === total) return 'needs_login';
  if (counts.cancelled === total) return 'cancelled';
  if (counts.published > 0) return 'partial';
  if (counts.failed > 0) return 'failed';
  if (counts.needs_login > 0) return 'needs_login';
  if (counts.not_configured > 0) return 'not_configured';
  return 'failed';
}
