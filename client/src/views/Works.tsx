import { useEffect, useState } from 'react';

import { api } from '../api.ts';
import type { Meta, Work } from '../types.ts';
import { formatBytes } from '../time.ts';
import { Banner, Field } from '../ui.tsx';

export function Works({
  works,
  meta,
  onChanged,
  onPublish,
}: {
  works: Work[];
  meta: Meta | null;
  onChanged: () => Promise<void>;
  onPublish: (workId: string) => void;
}) {
  const [selectedId, setSelectedId] = useState<string | 'new'>(works[0]?.id ?? 'new');
  const selected = works.find((work) => work.id === selectedId) ?? null;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="eyebrow">作品</p>
          <h1>作品库</h1>
          <p className="muted">
            单个文件不超过 {meta ? Math.round(meta.uploadMaxBytes / 1024 / 1024) : 128}MB，最多 {meta?.maxImages ?? 9} 张图片和{' '}
            {meta?.maxVideos ?? 1} 个视频。
          </p>
        </div>
        <button type="button" className="btn primary" onClick={() => setSelectedId('new')}>
          新建作品
        </button>
      </header>
      <div className="split">
        <div className="stack">
          {works.length === 0 ? <div className="empty">还没有作品。</div> : null}
          {works.map((work) => (
            <button
              key={work.id}
              type="button"
              className={work.id === selectedId ? 'list-card active' : 'list-card'}
              onClick={() => setSelectedId(work.id)}
            >
              <strong>{work.title}</strong>
              <span className="muted">
                {work.media.length === 0 ? '纯文本' : work.media.map((item) => (item.kind === 'video' ? '视频' : '图片')).join(' · ')}
                {' · '}
                {work.updatedAtText}
              </span>
            </button>
          ))}
        </div>
        <WorkEditor
          key={selected?.id ?? 'new'}
          work={selected}
          onChanged={onChanged}
          onPublish={onPublish}
          onCreated={(id) => setSelectedId(id)}
          onDeleted={() => setSelectedId('new')}
        />
      </div>
    </div>
  );
}

function WorkEditor({
  work,
  onChanged,
  onPublish,
  onCreated,
  onDeleted,
}: {
  work: Work | null;
  onChanged: () => Promise<void>;
  onPublish: (workId: string) => void;
  onCreated: (id: string) => void;
  onDeleted: () => void;
}) {
  const [title, setTitle] = useState(work?.title ?? '');
  const [body, setBody] = useState(work?.body ?? '');
  const [files, setFiles] = useState<FileList | null>(null);
  const [fileLabel, setFileLabel] = useState('未选择文件');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  useEffect(() => {
    setTitle(work?.title ?? '');
    setBody(work?.body ?? '');
  }, [work]);

  async function save() {
    setPending(true);
    setError('');
    try {
      if (!work) {
        const form = new FormData();
        form.set('title', title);
        form.set('body', body);
        if (files) {
          for (const file of files) form.append('files', file);
        }
        const result = await api<{ work: Work }>('/api/works', { method: 'POST', body: form });
        setFiles(null);
        setFileLabel('未选择文件');
        await onChanged();
        onCreated(result.work.id);
      } else {
        await api(`/api/works/${work.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ title, body }),
        });
        if (files && files.length > 0) {
          const form = new FormData();
          for (const file of files) form.append('files', file);
          await api(`/api/works/${work.id}/media`, { method: 'POST', body: form });
        }
        setFiles(null);
        setFileLabel('未选择文件');
        await onChanged();
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失败');
    } finally {
      setPending(false);
    }
  }

  async function removeMedia(mediaId: string) {
    if (!work) return;
    setError('');
    try {
      await api(`/api/works/${work.id}/media/${mediaId}`, { method: 'DELETE' });
      await onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '删除失败');
    }
  }

  async function removeWork() {
    if (!work) return;
    if (!window.confirm(`删除作品「${work.title}」？已有发布任务引用时不能删除。`)) return;
    setError('');
    try {
      await api(`/api/works/${work.id}`, { method: 'DELETE' });
      await onChanged();
      onDeleted();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '删除失败');
    }
  }

  return (
    <form
      className="editor"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2>{work ? '编辑作品' : '新作品'}</h2>
      {error ? <Banner tone="error">{error}</Banner> : null}
      <Field label="标题">
        <input value={title} onChange={(event) => setTitle(event.target.value)} />
      </Field>
      <Field label="正文" hint="可以只发文字。抖音当前适配器还会把标题和正文当作视频文案。">
        <textarea rows={8} value={body} onChange={(event) => setBody(event.target.value)} />
      </Field>
      <Field label={work ? '继续添加文件' : '文件'} hint="jpg、png、webp、gif、mp4、webm、mov。">
        <label className="file-pick">
          <input
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
            onChange={(event) => {
              const picked = event.target.files;
              setFiles(picked);
              const names = [...(picked ?? [])].map((file) => file.name);
              setFileLabel(names.length > 0 ? names.join('、') : '未选择文件');
            }}
          />
          <span>选择文件</span>
          <em>{fileLabel}</em>
        </label>
      </Field>
      {work && work.media.length > 0 ? (
        <ul className="media-list">
          {work.media.map((item) => (
            <li key={item.id}>
              {item.kind === 'image' ? <img src={item.url} alt={item.originalName} /> : <video src={item.url} controls preload="metadata" />}
              <div>
                <strong>{item.originalName}</strong>
                <span className="muted">
                  {item.kind === 'video' ? '视频' : '图片'} · {formatBytes(item.sizeBytes)}
                </span>
                <button type="button" className="text-button" onClick={() => void removeMedia(item.id)}>
                  移除
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="button-row">
        <button className="btn primary" type="submit" disabled={pending}>
          {pending ? '正在保存…' : work ? '保存修改' : '保存作品'}
        </button>
        {work ? (
          <button type="button" className="btn" onClick={() => onPublish(work.id)}>
            用此作品发布
          </button>
        ) : null}
        {work ? (
          <button type="button" className="btn danger" onClick={() => void removeWork()}>
            删除
          </button>
        ) : null}
      </div>
    </form>
  );
}
