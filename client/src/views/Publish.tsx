import { useEffect, useMemo, useState } from 'react';

import { api } from '../api.ts';
import type { Account, Job, Platform, Work } from '../types.ts';
import { KIND_LABEL, defaultScheduleLocal } from '../time.ts';
import { Banner, Field, Seal } from '../ui.tsx';

export function Publish({
  works,
  accounts,
  platforms,
  initialWorkId,
  onCreated,
}: {
  works: Work[];
  accounts: Account[];
  platforms: Platform[];
  initialWorkId: string | null;
  onCreated: (job: Job) => Promise<void>;
}) {
  const [workId, setWorkId] = useState(initialWorkId ?? works[0]?.id ?? '');
  const [selected, setSelected] = useState<string[]>([]);
  const [mode, setMode] = useState<'immediate' | 'scheduled'>('immediate');
  const [scheduledLocal, setScheduledLocal] = useState(defaultScheduleLocal);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const work = works.find((item) => item.id === workId) ?? null;

  useEffect(() => {
    if (workId && works.some((item) => item.id === workId)) return;
    const preferred = initialWorkId && works.some((item) => item.id === initialWorkId) ? initialWorkId : works[0]?.id;
    if (preferred) setWorkId(preferred);
  }, [initialWorkId, workId, works]);

  const grouped = useMemo(() => {
    return platforms
      .map((platform) => ({
        platform,
        accounts: accounts.filter((account) => account.platform === platform.id),
      }))
      .filter((group) => group.accounts.length > 0);
  }, [accounts, platforms]);

  function toggle(id: string) {
    setSelected((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  }

  const hints = selected.flatMap((id) => {
    const account = accounts.find((item) => item.id === id);
    const platform = platforms.find((item) => item.id === account?.platform);
    if (!account || !platform || !work) return [];
    const notes: string[] = [];
    if (!platform.implemented) notes.push(`「${account.displayName}」所属的${platform.name}尚未接入官方接口，任务会记为未配置。`);
    if (platform.id === 'douyin' && account.publishChannel !== 'openapi') {
      notes.push(`「${account.displayName}」会用本机浏览器打开创作者中心投稿，不是开放平台接口。`);
      if (account.browserSession !== 'ready') notes.push(`「${account.displayName}」还没登录创作者中心，执行后会记为需要登录。`);
      else if (!work.media.some((item) => item.kind === 'video')) notes.push(`「${account.displayName}」的作品没有视频，执行后会失败。`);
    } else if (!account.credentialsComplete) {
      notes.push(`「${account.displayName}」的凭证还没填齐，执行后会记为未配置，不会向外发请求。`);
    } else if (platform.id === 'douyin' && !work.media.some((item) => item.kind === 'video')) {
      notes.push(`「${account.displayName}」走开放平台接口，但这个作品没有视频。执行后会失败，不会假装成功。`);
    }
    return notes;
  });

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">发布</p>
          <h1>选择作品和平台</h1>
          <p className="muted">任务会保存提交当时的标题、正文和文件。之后再改作品，不会改变已经创建的任务。</p>
        </div>
      </header>
      {works.length === 0 || accounts.length === 0 ? (
        <div className="empty">
          <p>{works.length === 0 ? '还没有作品。' : '还没有账号。'}</p>
          <p className="muted">两边都准备好之后，才能创建发布任务。</p>
        </div>
      ) : (
        <form
          className="publish-layout"
          onSubmit={(event) => {
            event.preventDefault();
            setPending(true);
            setError('');
            void api<{ job: Job }>('/api/jobs', {
              method: 'POST',
              body: JSON.stringify({
                workId,
                accountIds: selected,
                mode,
                scheduledLocal: mode === 'scheduled' ? scheduledLocal : undefined,
              }),
            })
              .then((result) => onCreated(result.job))
              .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '没有创建'))
              .finally(() => setPending(false));
          }}
        >
          {error ? <Banner tone="error">{error}</Banner> : null}
          <section className="panel">
            <h2>1. 作品</h2>
            <div className="choice-grid">
              {works.map((item) => (
                <label key={item.id} className={item.id === workId ? 'choice active' : 'choice'}>
                  <input type="radio" name="work" checked={item.id === workId} onChange={() => setWorkId(item.id)} />
                  <strong>{item.title}</strong>
                  <span className="muted">
                    {item.media.length === 0
                      ? '纯文本'
                      : item.media.map((media) => (media.kind === 'video' ? '视频' : '图片')).join('、')}
                  </span>
                </label>
              ))}
            </div>
          </section>
          <section className="panel">
            <h2>2. 账号</h2>
            {grouped.map((group) => (
              <div key={group.platform.id} className="account-group">
                <div className="identity">
                  <Seal platform={group.platform.id}>{group.platform.seal}</Seal>
                  <div>
                    <h3>{group.platform.name}</h3>
                    <span className="muted">
                      {group.platform.implemented ? '已接入' : '未接入'} · 计划支持{' '}
                      {group.platform.intended.map((kind) => KIND_LABEL[kind]).join('、')}
                    </span>
                  </div>
                </div>
                {group.accounts.map((account) => (
                  <label key={account.id} className="check-row">
                    <input type="checkbox" checked={selected.includes(account.id)} onChange={() => toggle(account.id)} />
                    <span>
                      {account.displayName}
                      <small>
                        {account.credentialsComplete ? '凭证已齐' : '凭证未齐'}
                        {account.implemented ? '' : ' · 不会外发'}
                      </small>
                    </span>
                  </label>
                ))}
              </div>
            ))}
          </section>
          <section className="panel">
            <h2>3. 时间</h2>
            <div className="mode-row">
              <button type="button" className={mode === 'immediate' ? 'btn primary' : 'btn'} onClick={() => setMode('immediate')}>
                立即发布
              </button>
              <button type="button" className={mode === 'scheduled' ? 'btn primary' : 'btn'} onClick={() => setMode('scheduled')}>
                定时发布
              </button>
            </div>
            {mode === 'scheduled' ? (
              <Field label="计划时间" hint="这里填写的是北京时间，与电脑时区设置无关。需要比当前北京时间晚至少 30 秒。">
                <input type="datetime-local" value={scheduledLocal} onChange={(event) => setScheduledLocal(event.target.value)} required />
              </Field>
            ) : (
              <p className="muted">提交后马上执行。服务若刚好重启，超过宽限时间仍未执行的任务会失败，可以再重试。</p>
            )}
            {hints.length > 0 ? (
              <ul className="hint-list">
                {hints.map((hint) => (
                  <li key={hint}>{hint}</li>
                ))}
              </ul>
            ) : null}
            <button className="btn primary" type="submit" disabled={pending || selected.length === 0 || !workId}>
              {pending ? '正在提交…' : mode === 'scheduled' ? '创建定时任务' : '立即发布'}
            </button>
          </section>
        </form>
      )}
    </div>
  );
}
