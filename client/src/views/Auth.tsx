import { useState } from 'react';

import type { Platform } from '../types.ts';
import { Banner, Field, Seal } from '../ui.tsx';

export function AuthScreen({
  mode,
  platforms,
  onSubmit,
}: {
  mode: 'setup' | 'login';
  platforms: Platform[];
  onSubmit: (username: string, password: string) => Promise<void>;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const setup = mode === 'setup';

  return (
    <main className="auth">
      <section className="auth-side">
        <p className="eyebrow">本地发布台</p>
        <h1>稿台</h1>
        <p className="lede">把作品交给已经填好的平台账号。时间按北京时间计算。</p>
        <ul className="auth-points">
          <li>凭证只写在本机数据库，界面不再回显密钥。</li>
          <li>平台没配好官方接口时，任务停在「未配置」，不会显示成已发布。</li>
          <li>定时任务只在这个服务运行时才会发出。</li>
        </ul>
        <div className="seal-row" aria-hidden="true">
          {(platforms.length ? platforms : fallbackPlatforms).map((item) => (
            <span key={item.id} title={item.name}>
              <Seal platform={item.id}>{item.seal}</Seal>
            </span>
          ))}
        </div>
      </section>
      <section className="auth-card">
        <h2>{setup ? '创建本地管理员' : '登录'}</h2>
        <p className="muted">
          {setup
            ? '这是本机入口，不是抖音或其他平台的账号。创建后才能管理发布任务。'
            : '继续使用这台机器上的稿台。'}
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setPending(true);
            setError('');
            void onSubmit(username.trim(), password)
              .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : '没有完成'))
              .finally(() => setPending(false));
          }}
        >
          {error ? <Banner tone="error">{error}</Banner> : null}
          <Field label="用户名">
            <input value={username} autoComplete="username" onChange={(event) => setUsername(event.target.value)} />
          </Field>
          <Field label="密码" hint={setup ? '至少 8 位。只保存在本机。' : undefined}>
            <input
              type="password"
              value={password}
              autoComplete={setup ? 'new-password' : 'current-password'}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Field>
          <button className="btn primary" type="submit" disabled={pending}>
            {pending ? '正在处理…' : setup ? '创建并进入' : '进入稿台'}
          </button>
        </form>
      </section>
    </main>
  );
}

const fallbackPlatforms = [
  { id: 'douyin', name: '抖音', seal: '抖' },
  { id: 'xiaohongshu', name: '小红书', seal: '红' },
  { id: 'channels', name: '视频号', seal: '视' },
  { id: 'bilibili', name: 'B站', seal: '哔' },
  { id: 'weibo', name: '微博', seal: '微' },
  { id: 'kuaishou', name: '快手', seal: '快' },
];
