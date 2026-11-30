import type { Account, Job, Platform, Work } from '../types.ts';
import { Seal, Stamp } from '../ui.tsx';

export function Overview({
  accounts,
  works,
  jobs,
  platforms,
  graceMinutes,
  onOpen,
}: {
  accounts: Account[];
  works: Work[];
  jobs: Job[];
  platforms: Platform[];
  graceMinutes: number;
  onOpen: (view: string) => void;
}) {
  const waiting = jobs.filter((job) => job.status === 'pending' || job.status === 'scheduled' || job.status === 'publishing');
  const trouble = jobs.filter((job) => job.status === 'failed' || job.status === 'not_configured' || job.status === 'partial');
  const upcoming = jobs
    .filter((job) => job.status === 'scheduled')
    .slice()
    .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
    .slice(0, 4);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">总览</p>
          <h1>今天要发什么</h1>
        </div>
      </header>
      <div className="stat-grid">
        <button type="button" className="stat" onClick={() => onOpen('accounts')}>
          <span>账号</span>
          <strong>{accounts.length}</strong>
        </button>
        <button type="button" className="stat" onClick={() => onOpen('works')}>
          <span>作品</span>
          <strong>{works.length}</strong>
        </button>
        <button type="button" className="stat" onClick={() => onOpen('jobs')}>
          <span>待执行</span>
          <strong>{waiting.length}</strong>
        </button>
        <button type="button" className="stat" onClick={() => onOpen('jobs')}>
          <span>失败或未配置</span>
          <strong>{trouble.length}</strong>
        </button>
      </div>
      <section className="panel">
        <div className="panel-head">
          <h2>平台适配器</h2>
          <button type="button" className="btn ghost" onClick={() => onOpen('accounts')}>
            管理账号
          </button>
        </div>
        <div className="platform-grid">
          {platforms.map((platform) => (
            <article key={platform.id} className="platform-card">
              <div className="identity">
                <Seal platform={platform.id}>{platform.seal}</Seal>
                <div>
                  <h3>{platform.name}</h3>
                  <Stamp
                    status={platform.implemented ? 'published' : 'not_configured'}
                    label={platform.implemented ? '已接入' : '未接入'}
                  />
                </div>
              </div>
              <p>{platform.summary}</p>
            </article>
          ))}
        </div>
      </section>
      <section className="panel">
        <div className="panel-head">
          <h2>即将执行</h2>
          <button type="button" className="btn ghost" onClick={() => onOpen('publish')}>
            新建任务
          </button>
        </div>
        {upcoming.length === 0 ? (
          <p className="muted">没有排期中的任务。服务关闭期间不会发出；重新打开后，超过 {graceMinutes} 分钟仍未执行的任务会记为失败，避免过期内容被补发。</p>
        ) : (
          <ul className="plain-list">
            {upcoming.map((job) => (
              <li key={job.id}>
                <div>
                  <strong>{job.workTitle}</strong>
                  <span className="muted">{job.scheduledAtText} · 北京时间</span>
                </div>
                <Stamp status={job.status} label={job.statusLabel} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
