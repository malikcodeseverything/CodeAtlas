import {useEffect, useMemo, useRef, useState} from 'react';
import {ChevronDown, ChevronRight, Search} from 'lucide-react';
import {isTest} from '../types';
import type {Project} from '../types';

type Props = {project: Project | null; selected: string; callers: Map<string, number>; onSelect: (id: string) => void};

/** Files and the functions inside them. Rows show how many calls away they are from the selection. */
export function SymbolTree({project, selected, callers, onSelect}: Props) {
  const [query, setQuery] = useState('');
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); input.current?.focus(); }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const groups = useMemo(() => {
    if (!project) return [];
    const q = query.trim().toLowerCase();
    return Object.keys(project.files).sort().map(path => {
      const all = project.symbols.filter(s => s.file === path).sort((a, b) => a.line - b.line);
      const symbols = !q || path.toLowerCase().includes(q) ? all : all.filter(s => s.qualified_name.toLowerCase().includes(q));
      return {path, symbols};
    }).filter(g => g.symbols.length > 0);
  }, [project, query]);

  return (
    <aside className="explorer-pane" aria-label="Files and functions">
      <div className="pane-heading"><h2>Files</h2>{project && <span className="pane-count">{project.symbols.length} functions and classes</span>}</div>
      {project && (
        <label className="tree-search">
          <Search size={14} aria-hidden="true" />
          <input ref={input} value={query} onChange={e => setQuery(e.target.value)} placeholder="Find a function or file" aria-label="Find a function or file" />
          <kbd>Ctrl K</kbd>
        </label>
      )}
      <div className="tree-scroll">
        {groups.map(({path, symbols}) => {
          const expanded = !!query || !closed.has(path);
          return (
            <div key={path} className="tree-group">
              <button className="file-row" aria-expanded={expanded} title={path}
                onClick={() => setClosed(prev => { const next = new Set(prev); if (next.has(path)) next.delete(path); else next.add(path); return next; })}>
                {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span className="file-path">{path}</span>
              </button>
              {expanded && symbols.map(s => {
                const distance = callers.get(s.id);
                return (
                  <button key={s.id} className={'symbol-row' + (selected === s.id ? ' is-selected' : '')} aria-current={selected === s.id ? 'true' : undefined}
                    onClick={() => onSelect(s.id)} title={`${s.qualified_name}, line ${s.line}`}>
                    <span className="symbol-name">{s.qualified_name}</span>
                    {isTest(s) && <span className="node-tag">test</span>}
                    {s.kind === 'class' && <span className="node-tag">class</span>}
                    {distance !== undefined && <span className={`distance-mark d${Math.min(distance, 3)}`} title={distance === 1 ? 'Calls the selection directly' : `${distance} calls away from the selection`}>{distance}</span>}
                  </button>
                );
              })}
            </div>
          );
        })}
        {project && !groups.length && <p className="quiet-note">Nothing matches “{query}”.</p>}
        {!project && <p className="quiet-note">Files appear here once a project is open.</p>}
      </div>
    </aside>
  );
}
