import type {FileDependencies, FileDetails, FileEdgeKind, FileImpact, FileMapEdge, ProjectMap} from '../types';
import {X} from 'lucide-react';
import {baseName} from '../projectView';

const SYMBOL_PAGE = 100; // the API's default page size for /file
const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const symbolName = (id: string) => id.slice(id.indexOf('::') + 2);
const kindLabel = (kind: FileEdgeKind) => (kind === 'import' ? 'import' : 'call');

/** Source lines behind one arrow. Directory arrows still list the real files and lines. */
export function EdgeEvidence({edge, onClose}: {edge: FileMapEdge; onClose?: () => void}) {
  const source = edge.source.replace(/^(file|dir):/, ''), target = edge.target.replace(/^(file|dir):/, '');
  return (
    <section className="evidence-card" aria-label="Link evidence">
      <div className="section-heading">
        <h3><span className={`key key-${edge.kind}`} aria-hidden="true" />{edge.kind === 'import' ? 'Import' : 'Call'} link</h3>
        {onClose && <button className="hud-close" aria-label="Close link evidence" onClick={onClose}><X size={14} /></button>}
      </div>
      <p className="evidence-summary"><code>{source}</code> {edge.kind === 'import' ? 'imports' : 'calls into'} <code>{target}</code>, {plural(edge.count, edge.kind === 'import' ? 'statement' : 'call site')}.</p>
      <ul className="evidence-list">
        {edge.kind === 'import'
          ? edge.evidence.map((e, i) => (
              <li key={i}>
                <code className="evidence-where">{e.source_file}:{e.line}</code>
                <code className="evidence-code">{e.statement}{e.statement_truncated ? ' …' : ''}</code>
                {(e.conditional || e.scope !== 'module') && <span className="evidence-badge">{[e.scope !== 'module' && `inside a ${e.scope}`, e.conditional && 'conditional'].filter(Boolean).join(', ')}</span>}
              </li>))
          : edge.evidence.map((e, i) => (
              <li key={i}>
                <code className="evidence-where">{e.source_file}:{e.line}</code>
                <code className="evidence-code">{symbolName(e.source_symbol)} → {symbolName(e.target_symbol)}</code>
                {e.resolution && <span className="evidence-badge">resolved: {e.resolution.replace(/_/g, ' ')}</span>}
              </li>))}
      </ul>
      {edge.evidence_truncated && <p className="quiet-note">Showing {edge.evidence.length} of {edge.count.toLocaleString()}.</p>}
    </section>
  );
}

/** The call lines behind one arrow on the symbol map, quoted from the uploaded source. */
export function SymbolEdgeEvidence({source, target, file, lines, code, onClose}: {source: string; target: string; file: string; lines: number[]; code: string | undefined; onClose: () => void}) {
  const text = code?.split('\n');
  return (
    <section className="evidence-card" aria-label="Link evidence">
      <div className="section-heading">
        <h3><span className="key key-call" aria-hidden="true" />Call link</h3>
        <button className="hud-close" aria-label="Close link evidence" onClick={onClose}><X size={14} /></button>
      </div>
      <p className="evidence-summary"><code>{source}</code> calls <code>{target}</code>, {plural(lines.length, 'call site')}.</p>
      <ul className="evidence-list">
        {lines.map(line => (
          <li key={line}>
            <code className="evidence-where">{file}:{line}</code>
            {text?.[line - 1] !== undefined && <code className="evidence-code">{text[line - 1].trim()}</code>}
          </li>))}
      </ul>
      <span className="evidence-badge">resolved from the syntax tree</span>
    </section>
  );
}

export function MapContext({map, projectName, languages}: {map: ProjectMap; projectName: string; languages?: Record<string, number>}) {
  const otherLanguages = Object.entries(languages || {}).filter(([name]) => name !== 'Python');
  const links = map.edges.total;
  const none = links === 0 && map.file_links_outside_page === 0 && map.collapsed_internal_file_links === 0;
  return (
    <>
      <section className="scope">
        <h3>{map.directory ? baseName(map.directory) + '/' : projectName.replace(/\.zip$/i, '')}</h3>
        <p className="scope-location">{map.directory || 'Project root'}</p>
        {map.project_file_count === 0 ? <p className="scope-summary">No Python files, so nothing to map.</p> : <p className="scope-summary">
          {plural(map.scope_file_count, 'Python file')}{map.directory ? ` in this folder, of ${map.project_file_count.toLocaleString()} in the project` : ''}.{' '}
          {none ? 'No links between files.' : `${plural(links, 'import or call link', 'import and call links')} between them.`}
        </p>}
        {map.collapsed_internal_file_links > 0 && <p className="scope-note">{plural(map.collapsed_internal_file_links, 'link')} between files inside a single folder {map.collapsed_internal_file_links === 1 ? 'isn’t' : 'aren’t'} drawn. Open the folder to see {map.collapsed_internal_file_links === 1 ? 'it' : 'them'}.</p>}
        {map.file_links_outside_page > 0 && <p className="scope-note">{plural(map.file_links_outside_page, 'link')} {map.file_links_outside_page === 1 ? 'reaches' : 'reach'} files on another page or outside this folder. A file’s own view lists all of its links.</p>}
        {map.path_note && <p className="caution">{map.path_note}</p>}
        {links > 0 && <p className="scope-note">Select an arrow on the map to see the import or call lines behind it.</p>}
        {!map.directory && otherLanguages.length > 0 && (
          <p className="scope-note languages-note">
            Also in this project: {otherLanguages.map(([name, count]) => `${name} (${count.toLocaleString()})`).join(', ')}.
            Only Python is mapped. The other files are searchable when you ask a question, and listed under Other languages.
          </p>
        )}
      </section>
      <details className="report-footnotes"><summary>About these links</summary><p>{map.limitations}</p></details>
    </>
  );
}

type FileProps = {
  file: FileDetails; impact: FileImpact | null; outgoing: FileDependencies | null;
  onFile: (path: string) => void; onSymbol: (id: string) => void;
  symbolOffset: number; onSymbolPage: (offset: number) => void;
};

export function FileContext({file, impact, outgoing, onFile, onSymbol, symbolOffset, onSymbolPage}: FileProps) {
  const uses = new Map<string, Set<FileEdgeKind>>();
  for (const e of outgoing?.edges.items || []) (uses.get(e.target) || uses.set(e.target, new Set()).get(e.target)!).add(e.kind);
  const usedBy = impact?.affected.total ?? 0;
  const groups = new Map<number, NonNullable<typeof impact>['affected']['items']>();
  for (const a of impact?.affected.items || []) (groups.get(a.distance) || groups.set(a.distance, []).get(a.distance)!).push(a);
  const f = file.file;
  return (
    <>
      <section className="scope">
        <h3><code>{f.label}</code></h3>
        <p className="scope-location">{f.path}</p>
        <p className="scope-summary">
          {impact ? <>Used by {plural(usedBy, 'file')}{impact.depth === 'transitive' && usedBy ? `, ${impact.direct_count.toLocaleString()} directly` : ''}. </> : null}
          Uses {plural(uses.size, 'file')}. {plural(f.symbol_count, 'definition')}.
        </p>
        {f.parse_warnings.length > 0 && <p className="caution">This file couldn’t be fully parsed: {f.parse_warnings.join('; ')}</p>}
      </section>
      <section className="dependents">
        <div className="section-heading"><h3>Functions and classes</h3></div>
        {file.symbols.items.map(s => (
          <button key={s.id} className="dependent-row" onClick={() => onSymbol(s.id)}>
            <span className="dependent-name">{s.qualified_name}{s.kind === 'class' && <span className="node-tag">class</span>}</span>
            <span className="dependent-location">line {s.line}</span>
          </button>
        ))}
        {!file.symbols.total && <p className="quiet-note">No functions or classes in this file.</p>}
        {file.symbols.total > file.symbols.items.length && (
          <p className="pager">
            <span>{symbolOffset + 1} to {symbolOffset + file.symbols.items.length} of {file.symbols.total}</span>
            <button className="link-button" disabled={symbolOffset === 0} onClick={() => onSymbolPage(Math.max(0, symbolOffset - SYMBOL_PAGE))}>Previous</button>
            <button className="link-button" disabled={file.symbols.next_offset === null} onClick={() => onSymbolPage(file.symbols.next_offset!)}>Next</button>
          </p>
        )}
      </section>
      {groups.size > 0 && (
        <details className="dependents">
          <summary>Files that use it</summary>
          {[...groups].map(([d, items]) => (
            <div key={d} className={`dependent-group d${Math.min(d, 3)}`}>
              <h4>{d === 1 ? 'Directly' : `${d} steps away`} <span className="quiet">{items.length}</span></h4>
              {items.map(a => (
                <button key={a.path} className="dependent-row" onClick={() => onFile(a.path)}>
                  <span className="dependent-name">{a.path}</span>
                  <span className="dependent-location">{a.kinds.map(kindLabel).join(' and ')}{d > 1 ? `, through ${baseName(a.via_file)}` : ''}</span>
                </button>
              ))}
            </div>
          ))}
        </details>
      )}
      {uses.size > 0 && (
        <details className="dependents">
          <summary>Files it uses</summary>
          {[...uses].map(([path, kinds]) => (
            <button key={path} className="dependent-row" onClick={() => onFile(path)}>
              <span className="dependent-name">{path}</span>
              <span className="dependent-location">{[...kinds].map(kindLabel).join(' and ')}</span>
            </button>
          ))}
        </details>
      )}
      {file.unresolved_imports.total > 0 && (
        <details className="dependents">
          <summary>{plural(file.unresolved_imports.total, 'import')} outside the project or unresolved</summary>
          <ul className="evidence-list">
            {file.unresolved_imports.items.map((u, i) => (
              <li key={i}><code className="evidence-where">line {u.line}</code><code className="evidence-code">{u.statement}</code></li>
            ))}
          </ul>
        </details>
      )}
      <details className="report-footnotes"><summary>About these links</summary><p>{file.limitations}</p></details>
    </>
  );
}
