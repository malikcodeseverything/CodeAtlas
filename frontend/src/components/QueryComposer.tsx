import {ArrowUp, LoaderCircle} from 'lucide-react';
import type {FormEvent} from 'react';

type Props = {
  query: string; onChange: (value: string) => void; onSubmit: (event: FormEvent) => void;
  busy: boolean; disabled: boolean; refining: boolean; ready: boolean;
  scopeName?: string; onWholeProject: () => void;
};

const LIMIT = 6000;

export function QueryComposer(p: Props) {
  const suggestions = p.refining
    ? ['Only list confirmed callers.', 'Explain the highest risk in more detail.', 'Make the report shorter.']
    : p.scopeName
      ? ['What could break if its return type changes?', 'Which tests should I update?', 'Propose a safe refactor.']
      : ['Which functions have the most code depending on them?', 'Where would a change be hardest to contain?'];
  const length = p.query.length;
  return (
    <form className="composer" onSubmit={p.onSubmit}>
      <div className="composer-scope">
        {p.scopeName
          ? <>Asking about <code>{p.scopeName}</code><button type="button" className="link-button" onClick={p.onWholeProject} disabled={p.busy}>Ask about the whole project</button></>
          : <>Asking about the whole project</>}
      </div>
      <div className="composer-field">
        <textarea id="impact-query" aria-label={p.refining ? 'Follow-up request' : 'Change request'} maxLength={LIMIT} rows={2} value={p.query}
          disabled={p.disabled}
          placeholder={p.refining ? 'Refine the report, for example “focus on the API routes”' : 'Describe the change you’re planning'}
          onChange={e => p.onChange(e.target.value)}
          onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }} />
        <button className="button primary send" type="submit" disabled={p.busy || p.disabled || !p.query.trim()}>
          {p.busy ? <LoaderCircle size={15} className="spinning" aria-hidden="true" /> : <ArrowUp size={15} aria-hidden="true" />}
          {p.refining ? 'Refine' : 'Analyze'}
        </button>
      </div>
      <div className="composer-meta">
        <span>{length.toLocaleString()} of {LIMIT.toLocaleString()} characters, about {Math.ceil(length / 4).toLocaleString()} tokens</span>
        <span>Ctrl or ⌘ + Enter to send</span>
      </div>
      {!p.ready && <p className="composer-warning">Reports need GOOGLE_API_KEY in .env. Add it, then restart the API.</p>}
      <div className="suggestions">
        {suggestions.map(s => <button type="button" key={s} disabled={p.disabled} onClick={() => p.onChange(s)}>{s}</button>)}
      </div>
    </form>
  );
}
