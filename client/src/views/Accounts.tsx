import { useState } from 'react';

import { api } from '../api.ts';
import type { Account, Platform } from '../types.ts';
import { Banner, Field, Modal, Seal, Stamp } from '../ui.tsx';

export function Accounts({
  accounts,
  platforms,
  onChanged,
}: {
  accounts: Account[];
  platforms: Platform[];
  onChanged: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<Account | null | 'new'>(null);
  const [error, setError] = useState('');

  async function remove(account: Account) {
    if (!window.confirm(`删除账号「${account.displayName}」？已完成的任务记录会保留账号名称。`)) return;
    setError('');
    try {
      await api(`/api/accounts/${account.id}`, { method: 'DELETE' });
      await onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '删除失败');
    }
  }

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">账号</p>
          <h1>平台账号</h1>
          <p className="muted">密钥保存后不会再显示。留空表示不修改。</p>
        </div>
        <button type="button" className="btn primary" onClick={() => setEditing('new')}>
          添加账号
        </button>
      </header>
      {error ? <Banner tone="error">{error}</Banner> : null}
      {accounts.length === 0 ? (
        <div className="empty">
          <p>还没有账号。</p>
          <p className="muted">先添加账号，才能把它选进发布任务。</p>
        </div>
      ) : (
        <div className="card-grid">
          {accounts.map((account) => (
            <article key={account.id} className="card">
              <div className="identity">
                <Seal platform={account.platform}>{account.seal}</Seal>
                <div>
                  <h2>{account.displayName}</h2>
                  <p className="muted">{account.platformName}</p>
                </div>
              </div>
              <div className="stamp-row">
                <Stamp
                  status={account.credentialsComplete ? 'published' : 'not_configured'}
                  label={account.credentialsComplete ? '凭证已齐' : '凭证未齐'}
                />
                <Stamp status={account.implemented ? 'scheduled' : 'not_configured'} label={account.implemented ? '适配器已接入' : '适配器未接入'} />
              </div>
              <p className="meta-line">更新于 {account.updatedAtText}</p>
              <div className="button-row">
                <button type="button" className="btn" onClick={() => setEditing(account)}>
                  编辑
                </button>
                <button type="button" className="btn danger" onClick={() => void remove(account)}>
                  删除
                </button>
              </div>
            </article>
          ))}
        </div>
      )}
      {editing ? (
        <AccountDialog
          platforms={platforms}
          account={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await onChanged();
          }}
          onRefresh={onChanged}
        />
      ) : null}
    </div>
  );
}

function AccountDialog({
  platforms,
  account,
  onClose,
  onSaved,
  onRefresh,
}: {
  platforms: Platform[];
  account: Account | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const [platformId, setPlatformId] = useState(account?.platform ?? platforms[0]?.id ?? 'douyin');
  const platform = platforms.find((item) => item.id === platformId) ?? platforms[0];
  const [displayName, setDisplayName] = useState(account?.displayName ?? '');
  const [values, setValues] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const field of account?.credentials ?? []) {
      if (!field.secret && field.value) initial[field.key] = field.value;
    }
    return initial;
  });
  const [clearKeys, setClearKeys] = useState<string[]>([]);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [pending, setPending] = useState(false);

  const fields = (account ? account.credentials : platform?.credentialFields) ?? [];
  const visible = account
    ? fields
    : (platform?.credentialFields ?? []);

  async function save() {
    setPending(true);
    setError('');
    try {
      const credentials: Record<string, string> = {};
      for (const field of visible) {
        if (field.generated) continue;
        const value = values[field.key]?.trim() ?? '';
        if (value) credentials[field.key] = value;
      }
      if (account) {
        await api(`/api/accounts/${account.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ displayName, credentials, clearKeys }),
        });
      } else {
        await api('/api/accounts', {
          method: 'POST',
          body: JSON.stringify({ platform: platformId, displayName, credentials }),
        });
      }
      await onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失败');
    } finally {
      setPending(false);
    }
  }

  async function exchange() {
    if (!account) return;
    setPending(true);
    setError('');
    setInfo('');
    try {
      const result = await api<{ message: string; openId: string; expiresAtText: string | null }>(
        `/api/accounts/${account.id}/douyin/exchange`,
        { method: 'POST', body: JSON.stringify({ code }) },
      );
      setInfo(`${result.message} open_id：${result.openId}${result.expiresAtText ? `，预计 ${result.expiresAtText} 过期。` : ''}`);
      setValues((current) => ({ ...current, open_id: result.openId }));
      setCode('');
      await onRefresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '换取失败');
    } finally {
      setPending(false);
    }
  }

  return (
    <Modal title={account ? '编辑账号' : '添加账号'} onClose={onClose}>
      {error ? <Banner tone="error">{error}</Banner> : null}
      {info ? <Banner tone="ok">{info}</Banner> : null}
      {!account ? (
        <Field label="平台">
          <select value={platformId} onChange={(event) => setPlatformId(event.target.value)}>
            {platforms.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
                {item.implemented ? '' : '（尚未接入）'}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <p className="muted">平台：{account.platformName}</p>
      )}
      {platform ? <p className="hint-block">{platform.summary}</p> : null}
      <Field label="账号名称" hint="方便自己区分，例如「品牌主号」。">
        <input value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
      </Field>
      {visible.map((field) =>
        field.generated ? (
          <p key={field.key} className="meta-line">
            {field.label}：{field.value || (field.filled ? '已记录' : '暂无')}
          </p>
        ) : (
          <Field key={field.key} label={field.label} hint={field.help}>
            <input
              type={field.secret ? 'password' : 'text'}
              value={values[field.key] ?? ''}
              placeholder={field.secret && field.filled ? '已保存，留空则不修改' : field.placeholder}
              autoComplete="off"
              onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
            />
            {account && field.filled ? (
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  setClearKeys((current) => (current.includes(field.key) ? current.filter((key) => key !== field.key) : [...current, field.key]));
                  setValues((current) => ({ ...current, [field.key]: '' }));
                }}
              >
                {clearKeys.includes(field.key) ? '已标记清除' : '清除已保存的值'}
              </button>
            ) : null}
          </Field>
        ),
      )}
      <div className="button-row">
        <button type="button" className="btn primary" disabled={pending} onClick={() => void save()}>
          {pending ? '正在保存…' : '保存账号'}
        </button>
      </div>
      {account?.platform === 'douyin' ? (
        <div className="exchange">
          <h3>用授权码换取令牌</h3>
          <p className="muted">
            使用已经保存的 client_key 和 client_secret，向抖音开放平台换取 access_token。授权码大约 10 分钟内有效，且只能使用一次。
          </p>
          <Field label="授权码 code">
            <input value={code} onChange={(event) => setCode(event.target.value)} autoComplete="off" />
          </Field>
          <button type="button" className="btn" disabled={pending || !code.trim()} onClick={() => void exchange()}>
            换取并写入本地
          </button>
        </div>
      ) : null}
    </Modal>
  );
}
