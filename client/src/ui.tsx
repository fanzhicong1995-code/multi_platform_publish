import { useEffect, useId, useState, type ReactNode } from 'react';

import { shanghaiNowText } from './time.ts';

export function Clock() {
  const [text, setText] = useState(() => shanghaiNowText());
  useEffect(() => {
    const timer = setInterval(() => setText(shanghaiNowText()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="clock" aria-live="off">
      <span>北京时间</span>
      <strong>{text}</strong>
    </div>
  );
}

export function Stamp({ status, label }: { status: string; label: string }) {
  return <span className={`stamp stamp-${status}`}>{label}</span>;
}

export function Seal({
  platform,
  children,
}: {
  platform: string;
  children: ReactNode;
}) {
  return (
    <span className="seal" data-platform={platform}>
      {children}
    </span>
  );
}

export function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const titleId = useId();
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="btn ghost" onClick={onClose}>
            关闭
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}

export function Banner({ tone, children }: { tone: 'error' | 'ok' | 'info'; children: ReactNode }) {
  return (
    <div className={`banner banner-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint ? <small>{hint}</small> : null}
    </label>
  );
}
