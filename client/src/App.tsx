import { useCallback, useEffect, useState } from 'react';

import { ApiError, api } from './api.ts';
import type { Account, Job, Meta, Platform, Session, Work } from './types.ts';
import { Clock } from './ui.tsx';
import { Accounts } from './views/Accounts.tsx';
import { AuthScreen } from './views/Auth.tsx';
import { Jobs } from './views/Jobs.tsx';
import { Overview } from './views/Overview.tsx';
import { Publish } from './views/Publish.tsx';
import { Works } from './views/Works.tsx';

const VIEWS = ['overview', 'accounts', 'works', 'publish', 'jobs'] as const;
type View = (typeof VIEWS)[number];

const NAV: Array<{ id: View; label: string }> = [
  { id: 'overview', label: '总览' },
  { id: 'accounts', label: '账号' },
  { id: 'works', label: '作品' },
  { id: 'publish', label: '发布' },
  { id: 'jobs', label: '任务' },
];

function readView(): View {
  const raw = window.location.hash.replace(/^#\/?/, '').split('?')[0];
  return (VIEWS as readonly string[]).includes(raw) ? (raw as View) : 'overview';
}

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [platforms, setPlatforms] = useState<Platform[]>([]);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [works, setWorks] = useState<Work[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [view, setView] = useState<View>(readView);
  const [bootError, setBootError] = useState('');
  const [draftWorkId, setDraftWorkId] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [username, setUsername] = useState('');

  const loadPublic = useCallback(async () => {
    const [sessionData, platformData] = await Promise.all([
      api<Session>('/api/auth/session'),
      api<{ platforms: Platform[] }>('/api/platforms'),
    ]);
    setSession(sessionData);
    setPlatforms(platformData.platforms);
    setUsername(sessionData.user?.username ?? '');
    return sessionData;
  }, []);

  const loadPrivate = useCallback(async () => {
    const [metaData, accountData, workData, jobData] = await Promise.all([
      api<Meta>('/api/meta'),
      api<{ accounts: Account[] }>('/api/accounts'),
      api<{ works: Work[] }>('/api/works'),
      api<{ jobs: Job[] }>('/api/jobs'),
    ]);
    setMeta(metaData);
    setPlatforms(metaData.platforms);
    setAccounts(accountData.accounts);
    setWorks(workData.works);
    setJobs(jobData.jobs);
  }, []);

  useEffect(() => {
    void loadPublic().catch((error: unknown) => {
      setBootError(error instanceof Error ? error.message : '没有连上服务');
    });
  }, [loadPublic]);

  useEffect(() => {
    if (!session?.user) return;
    void loadPrivate().catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) {
        setSession((current) => (current ? { ...current, user: null } : current));
        return;
      }
      setBootError(error instanceof Error ? error.message : '读取数据失败');
    });
  }, [session?.user, loadPrivate]);

  useEffect(() => {
    if (!session?.user) return;
    const timer = window.setInterval(() => {
      void api<{ jobs: Job[] }>('/api/jobs')
        .then((data) => setJobs(data.jobs))
        .catch(() => undefined);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [session?.user]);

  useEffect(() => {
    function onHash() {
      setView(readView());
    }
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  function open(next: View) {
    window.location.hash = `/${next}`;
    setView(next);
  }

  async function submitAuth(mode: 'setup' | 'login', name: string, password: string) {
    const path = mode === 'setup' ? '/api/auth/setup' : '/api/auth/login';
    await api(path, { method: 'POST', body: JSON.stringify({ username: name, password }) });
    await loadPublic();
  }

  if (bootError && !session) {
    return (
      <main className="boot-error">
        <h1>稿台没有连上</h1>
        <p>{bootError}</p>
      </main>
    );
  }

  if (!session) return <main className="boot-error">正在读取本机数据…</main>;
  if (!session.user) {
    return (
      <AuthScreen
        mode={session.needsSetup ? 'setup' : 'login'}
        platforms={platforms}
        onSubmit={(name, password) => submitAuth(session.needsSetup ? 'setup' : 'login', name, password)}
      />
    );
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-seal">稿</span>
          <div>
            <strong>稿台</strong>
            <small>自媒体发布</small>
          </div>
        </div>
        <nav>
          {NAV.map((item) => (
            <button key={item.id} type="button" className={view === item.id ? 'active' : ''} onClick={() => open(item.id)}>
              {item.label}
            </button>
          ))}
        </nav>
        <div className="side-foot">
          <span>{username}</span>
          <button
            type="button"
            onClick={() => {
              void api('/api/auth/logout', { method: 'POST' }).then(() => loadPublic());
            }}
          >
            退出
          </button>
        </div>
      </aside>
      <div className="main">
        <div className="topbar">
          <Clock />
        </div>
        {view === 'overview' ? (
          <Overview
            accounts={accounts}
            works={works}
            jobs={jobs}
            platforms={platforms}
            graceMinutes={meta?.scheduleGraceMinutes ?? 10}
            onOpen={(next) => open(next as View)}
          />
        ) : null}
        {view === 'accounts' ? <Accounts accounts={accounts} platforms={platforms} onChanged={loadPrivate} /> : null}
        {view === 'works' ? (
          <Works
            works={works}
            meta={meta}
            onChanged={loadPrivate}
            onPublish={(workId) => {
              setDraftWorkId(workId);
              open('publish');
            }}
          />
        ) : null}
        {view === 'publish' ? (
          <Publish
            works={works}
            accounts={accounts}
            platforms={platforms}
            initialWorkId={draftWorkId}
            onCreated={async (job) => {
              await loadPrivate();
              setHighlight(job.id);
              const failed = job.targets.filter((target) => target.status !== 'published' && target.status !== 'scheduled');
              setNotice(
                job.status === 'scheduled'
                  ? `已排期，北京时间 ${job.scheduledAtText} 执行。`
                  : failed.length === job.targets.length
                    ? '任务已执行。请看每条说明。'
                    : '任务已执行。请核对每个平台的状态。',
              );
              open('jobs');
            }}
          />
        ) : null}
        {view === 'jobs' ? (
          <Jobs
            jobs={jobs}
            graceMinutes={meta?.scheduleGraceMinutes ?? 10}
            highlight={highlight}
            notice={notice}
            onChanged={async () => {
              setNotice('');
              await loadPrivate();
            }}
          />
        ) : null}
      </div>
    </div>
  );
}
