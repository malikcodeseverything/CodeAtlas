import {useEffect, useRef, useState} from 'react';
import type {Profile} from '../types';

const OPTIONS = {
  experience: {label: 'Experience', values: ['Beginner', 'Intermediate', 'Advanced']},
  detail: {label: 'Explanation detail', values: ['Concise', 'Balanced', 'Detailed']},
  risk: {label: 'Risk tolerance', values: ['Conservative', 'Balanced', 'Exploratory']},
} as const;

/** Edits a draft; nothing changes until Save, and Cancel or Escape discards the draft. */
export function ProfilePanel({profile, onSave, onClose, busy}: {profile: Profile; onSave: (value: Profile) => Promise<void>; onClose: () => void; busy: boolean}) {
  const [draft, setDraft] = useState(profile);
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    first.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const changed = JSON.stringify(draft) !== JSON.stringify(profile);
  return (
    <div className="sheet-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="sheet" role="dialog" aria-modal="true" aria-labelledby="preferences-title">
        <h2 id="preferences-title">Developer preferences</h2>
        <p>Saved on this computer and added to the prompt for every report, so explanations match how you work.</p>
        <form onSubmit={e => { e.preventDefault(); void onSave(draft); }}>
          {(Object.keys(OPTIONS) as (keyof typeof OPTIONS)[]).map((key, i) => (
            <label key={key}>{OPTIONS[key].label}
              <select ref={i === 0 ? first : undefined} value={draft[key]} onChange={e => setDraft({...draft, [key]: e.target.value})}>
                {OPTIONS[key].values.map(v => <option key={v}>{v}</option>)}
              </select>
            </label>
          ))}
          <label>What you’re trying to do
            <input value={draft.goal} maxLength={300} onChange={e => setDraft({...draft, goal: e.target.value})} />
          </label>
          <div className="sheet-actions">
            <button type="button" className="button" onClick={onClose}>Cancel</button>
            <button type="submit" className="button primary" disabled={busy || !changed}>Save preferences</button>
          </div>
        </form>
      </section>
    </div>
  );
}
