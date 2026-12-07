import {useEffect, useMemo, useRef, useState} from 'react';
import {ChevronDown, ChevronRight, Search} from 'lucide-react';
import {isTest} from '../types';
import type {Project} from '../types';

type Props = {
  project: Project | null; selected: string; currentFile: string;
  onSelect: (id: string) => void; onOpenFile: (path: string) => void; onOpenSource: (path: string) => void; onRename: () => void; onDelete: () => void; busy: boolean;
};

/** Files and the functions inside them. Rows show how many calls away they are from the selection. */
/** The language name for a path, from the extension. Only used for labels. */
export function languageOf(path: string) {
  const ext = path.toLowerCase().split('.').pop() || '';
  const names: Record<string, string> = {
    js: 'JS', jsx: 'JSX', mjs: 'JS', cjs: 'JS', ts: 'TS', tsx: 'TSX', java: 'Java', kt: 'Kotlin', kts: 'Kotlin', go: 'Go', rs: 'Rust',
    rb: 'Ruby', php: 'PHP', cs: 'C#', swift: 'Swift', scala: 'Scala', c: 'C', h: 'C', cc: 'C++', cpp: 'C++', cxx: 'C++', hpp: 'C++',
    m: 'ObjC', dart: 'Dart', lua: 'Lua', r: 'R', sql: 'SQL', sh: 'Shell', bash: 'Shell', vue: 'Vue', svelte: 'Svelte', html: 'HTML',
    css: 'CSS', scss: 'SCSS', md: 'Markdown', rst: 'RST', toml: 'TOML', yaml: 'YAML', yml: 'YAML',
  };
  return path.split('/').pop()?.toLowerCase() === 'dockerfile' ? 'Docker' : names[ext] || ext.toUpperCase();
}

export function SymbolTree({project, selected, currentFile, onSelect, onOpenFile, onOpenSource, onRename, onDelete, busy}: Props) {
  const [query, setQuery] = useState('');
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const input = useRef<HTMLInputElement>(null);
  // A search typed for one project shouldn't hide the next project's files.
  useEffect(() => { setQuery(''); setClosed(new Set()); }, [project?.id]);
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
  // Files in other languages have no functions to list, so they sit in their own flat section.
  const others = useMemo(() => {
    if (!project?.other_files) return [];
    const q = query.trim().toLowerCase();
    return Object.keys(project.other_files).filter(path => !q || path.toLowerCase().includes(q)).sort();
  }, [project, query]);

  return (
    <aside className="explorer-pane" aria-label="Files and functions">
      <div className="pane-heading"><h2>Files</h2></div>
      {project && (
        <label className="tree-search">
          <Search size={14} aria-hidden="true" />
          <input ref={input} value={query} onChange={e => setQuery(e.target.value)} placeholder="Find a function or file" aria-label="Find a function or file" />
        </label>
      )}
      <div className="tree-scroll">
        {groups.map(({path, symbols}) => {
          const expanded = !!query || !closed.has(path);
          return (
            <div key={path} className="tree-group">
              <div className={'file-row' + (currentFile === path && !selected ? ' is-current' : '')}>
                <button className="file-toggle" aria-expanded={expanded} aria-label={`${expanded ? 'Collapse' : 'Expand'} ${path}`}
                  onClick={() => setClosed(prev => { const next = new Set(prev); if (next.has(path)) next.delete(path); else next.add(path); return next; })}>
                  {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                </button>
                <button className="file-open" title={`Open ${path}`} onClick={() => onOpenFile(path)}><span className="file-path">{path}</span></button>
              </div>
              {expanded && symbols.map(s => {
                return (
                  <button key={s.id} className={'symbol-row' + (selected === s.id ? ' is-selected' : '')} aria-current={selected === s.id ? 'true' : undefined}
                    onClick={() => onSelect(s.id)} title={`${s.qualified_name}, line ${s.line}`}>
                    <span className="symbol-name">{s.qualified_name}</span>
                    {isTest(s) && <span className="node-tag">test</span>}
                    {s.kind === 'class' && <span className="node-tag">class</span>}
                  </button>
                );
              })}
            </div>
          );
        })}
        {others.length > 0 && (
          <div className="tree-section">
            <h3 className="tree-section-title" title="Searchable in questions. Calls and imports are mapped for Python only.">Other languages <span>text only</span></h3>
            {others.map(path => (
              <div key={path} className="file-row is-text">
                <span className="lang-tag">{languageOf(path)}</span>
                <button className="file-open" title={`Read ${path}`} onClick={() => onOpenSource(path)}><span className="file-path">{path}</span></button>
              </div>
            ))}
          </div>
        )}
        {project && !groups.length && !others.length && (query
          ? <p className="quiet-note">Nothing matches “{query}”.</p>
          : <p className="quiet-note">No source files in this project.</p>)}
        {!project && <p className="quiet-note">Files appear here once a project is open.</p>}
      </div>
      {project && <div className="explorer-footer"><button className="link-button" onClick={onRename} disabled={busy}>Rename</button><button className="link-button" onClick={onDelete} disabled={busy}>Delete project</button></div>}
    </aside>
  );
}
