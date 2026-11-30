import { useEffect, useState } from 'react';

import { api } from '../api.ts';
import type { Job } from '../types.ts';
import { Banner, Seal, Stamp } from '../ui.tsx';

export function Jobs({
  jobs,
  graceMinutes,
  highlight,
  notice,
  onChanged,
}: {
  jobs: Job[];
  graceMinutes: number;
  highlight: string | null;
  notice: string;
  onChanged: () => Promise<void>;
}) {
  const [actionError, setActionError] = useState('');
  const highlighted = jobs.find((job) => job.id === highlight);
  const showNotice = Boolean(notice) && !(notice.startsWith('已排期') && highlighted && highlighted.status !== 'scheduled');
  useEffect(() => {
    if (!highlight) return;
    document.getElementById(`job-${highlight}`)?.scrollIntoView({ block: 'center' });
  }, [highlight]);

  async function act(id: string, action: 'cancel' | 'retry') {
    setActionError('');
    try {
      await api(`/api/jobs/${id}/${action}`, { method: 'POST' });
      await onChanged();
    } catch (reason) {
      setActionError(reason instanceof Error ? reason.message : '操作失败');
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">任务</p>
          <h1>发布记录</h1>
          <p className="muted">
            到点的任务只在本服务运行时执行。若晚于计划时间超过 {graceMinutes} 分钟仍未执行，会记为失败，避免过期内容被补发。
          </p>
        </div>
      </header>
      {showNotice ? <Banner tone="ok">{notice}</Banner> : null}
      {actionError ? <Banner tone="error">{actionError}</Banner> : null}
      {jobs.length === 0 ? (
        <div className="empty">
          <p>还没有发布任务。</p>
        </div>
      ) : (
        <div className="stack">
          {jobs.map((job) => {
            const canCancel = job.status === 'pending' || job.status === 'scheduled';
            const canRetry = job.targets.some(
              (target) => target.status === 'failed' || target.status === 'not_configured' || target.status === 'needs_login',
            );
            return (
              <article key={job.id} id={`job-${job.id}`} className={job.id === highlight ? 'job-card highlight' : 'job-card'}>
                <header>
                  <div>
                    <h2>{job.workTitle}</h2>
                    <p className="muted">
                      {job.modeLabel} · 北京时间 {job.scheduledAtText}
                    </p>
                  </div>
                  <Stamp status={job.status} label={job.statusLabel} />
                </header>
                <ul className="targets">
                  {job.targets.map((target) => (
                    <li key={target.id}>
                      <div className="identity">
                        <Seal platform={target.platform}>{target.seal}</Seal>
                        <div>
                          <strong>
                            {target.platformName} · {target.accountName}
                          </strong>
                          <p>{target.message}</p>
                          {target.externalId ? <p className="muted">外部编号 {target.externalId}</p> : null}
                          {target.finishedAtText ? <p className="muted">结束于 {target.finishedAtText}</p> : null}
                        </div>
                      </div>
                      <Stamp status={target.status} label={target.statusLabel} />
                    </li>
                  ))}
                </ul>
                <div className="button-row">
                  {canCancel ? (
                    <button type="button" className="btn" onClick={() => void act(job.id, 'cancel')}>
                      取消
                    </button>
                  ) : null}
                  {canRetry && job.status !== 'publishing' && job.status !== 'pending' && job.status !== 'scheduled' ? (
                    <button type="button" className="btn" onClick={() => void act(job.id, 'retry')}>
                      重试未成功的目标
                    </button>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
