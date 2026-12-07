import {ArrowUp, LoaderCircle, X} from 'lucide-react';
import type {FormEvent} from 'react';

type Props = {
  query: string; onChange: (value: string) => void; onSubmit: (event: FormEvent) => void;
  busy: boolean; disabled: boolean; refining: boolean; ready: boolean;
  scopeName?: string; viewingName?: string; onWholeProject: () => void;
};

const LIMIT = 6000;

export function QueryComposer(p: Props) {
  const length = p.query.length;
  return (
    <form className="composer" onSubmit={p.onSubmit}>
      <div className="composer-field">
        {p.scopeName && (
          <span className="scope-chip">{p.scopeName}
            <button type="button" onClick={p.onWholeProject} disabled={p.busy} aria-label="Ask about the whole project instead" title="Ask about the whole project instead"><X size={12} /></button>
          </span>
        )}
        <textarea id="impact-query" aria-label={p.refining ? 'Follow-up request' : 'Change request'} maxLength={LIMIT} rows={2} value={p.query}
          disabled={p.disabled}
          placeholder={p.refining ? 'Refine the report' : p.scopeName ? 'What are you planning to change?' : p.viewingName ? `Ask about ${p.viewingName} or the whole project` : 'Ask about the whole project'}
          onChange={e => p.onChange(e.target.value)}
          onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
        <div className="composer-bar">
          <span className="composer-count">{length > 0 ? `${length.toLocaleString()} / ${LIMIT.toLocaleString()} characters, ~${Math.ceil(length / 4).toLocaleString()} tokens` : ''}</span>
          <button className="send" type="submit" disabled={p.busy || p.disabled || !p.query.trim()} aria-label={p.refining ? 'Refine' : 'Analyze'} title={p.refining ? 'Refine' : 'Analyze'}>
            {p.busy ? <LoaderCircle size={16} className="spinning" aria-hidden="true" /> : <ArrowUp size={16} aria-hidden="true" />}
          </button>
        </div>
      </div>
      {!p.ready && <p className="composer-warning">Reports need GOOGLE_API_KEY in .env. Add it, then restart the API.</p>}
    </form>
  );
}
