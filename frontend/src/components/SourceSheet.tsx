import {useEffect, useRef, useState} from 'react';
import {X} from 'lucide-react';

const PAGE = 400;

/** Read-only source for a file that static analysis does not cover. Questions can still use it as evidence. */
export function SourceSheet({path, language, source, onAsk, onClose}: {
  path: string; language: string; source: string; onAsk: () => void; onClose: () => void;
}) {
  const [visible, setVisible] = useState(PAGE);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => { setVisible(PAGE); close.current?.focus(); }, [path]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const lines = source.split('\n');
  return (
    <div className="sheet-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="sheet source-sheet" role="dialog" aria-modal="true" aria-labelledby="source-title">
        <header className="source-sheet-head">
          <div>
            <h2 id="source-title">{path.split('/').pop()}</h2>
            <p className="source-sheet-path"><span className="lang-tag">{language}</span>{path}</p>
          </div>
          <button ref={close} className="hud-close" aria-label="Close source" onClick={onClose}><X size={16} /></button>
        </header>
        <p className="source-sheet-note">
          CodeAtlas maps calls and imports for Python only. This file is searchable, so questions can cite it, but it has no dependency map or impact analysis.
        </p>
        <button className="button" onClick={onAsk}>Ask about this file</button>
        <pre className="code-evidence source-sheet-code"><code>{lines.slice(0, visible).map((line, i) => (
          <span key={i} className="code-line"><span className="line-number">{i + 1}</span><span>{line.slice(0, 2000)}</span></span>
        ))}</code></pre>
        {lines.length > visible && (
          <button className="link-button" onClick={() => setVisible(n => n + PAGE)}>Show next {Math.min(PAGE, lines.length - visible)} lines ({(lines.length - visible).toLocaleString()} remaining)</button>
        )}
      </section>
    </div>
  );
}
