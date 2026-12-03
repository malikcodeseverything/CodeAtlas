import {Fragment, useEffect, useState} from 'react';
import type {ReactNode} from 'react';
import {ReactFlowProvider} from '@xyflow/react';
import {ArrowLeft, ChevronRight, CircleAlert, X} from 'lucide-react';
import {GraphView} from './GraphView';
import type {CanvasGraph} from './GraphView';
import type {Crumb, MapOptions, View} from '../projectView';
import type {Depth, FileRelation, MapLevel, UploadLimits} from '../types';

export type Pager = {label: string; offset: number; size: number; total: number; onPage: (offset: number) => void};
/** What static analysis could not see in the current view. Every number and line comes from the API. */
export type AnalysisNotes = {count: number; groups: {title: string; items: string[]; more: number}[]; limitations: string};

type Props = {
  projectId: string | null; view: View; crumbs: Crumb[]; onNavigate: (view: View) => void;
  options: MapOptions; onOptions: (patch: Partial<MapOptions>) => void;
  graph: CanvasGraph | null; caption: string; telemetry: string[]; pagers: Pager[]; loading: boolean; error: string;
  notes: AnalysisNotes | null; evidence: ReactNode; simplify: boolean; onSimplify: (on: boolean) => void; onCloseEvidence: () => void; onRetry: () => void;
  onNodeOpen: (id: string) => void; onEdgeClick?: (id: string) => void; selectedEdge?: string | null;
  empty: {onUpload: () => void; onExample: () => void; busy: boolean; uploadLimits: UploadLimits | null};
};

type Choice<T extends string> = {value: T; label: string; swatch?: string};
const RELATIONS: Choice<FileRelation>[] = [
  {value: 'all', label: 'All'}, {value: 'imports', label: 'Imports', swatch: 'import'}, {value: 'calls', label: 'Calls', swatch: 'call'},
];
const MAP_LEVELS: Choice<MapLevel>[] = [{value: 'directories', label: 'Folders'}, {value: 'files', label: 'Files'}];
const DEPTHS: Choice<Depth>[] = [{value: 'direct', label: 'Direct'}, {value: 'transitive', label: 'Transitive'}];

/** A segmented toggle on wide screens and a native menu on narrow ones, so the bar never covers the canvas. */
function Segmented<T extends string>({label, value, options, onChange}: {label: string; value: T; options: Choice<T>[]; onChange: (v: T) => void}) {
  return (
    <>
      <div className="segmented" role="group" aria-label={label}>
        {options.map(o => (
          <button key={o.value} aria-pressed={value === o.value} onClick={() => onChange(o.value)}>
            {o.swatch && <i className={`key key-${o.swatch}`} aria-hidden="true" />}{o.label}
          </button>
        ))}
      </div>
      <select className="segmented-select" aria-label={label} value={value} onChange={e => onChange(e.target.value as T)}>
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </>
  );
}

/** The centre pane for all three levels: the graph, with breadcrumbs, filters and notes floating over it. */
export function MapPane(p: Props) {
  const level = p.view.level;
  const [notesOpen, setNotesOpen] = useState(false);
  const viewKey = JSON.stringify(p.view);
  useEffect(() => setNotesOpen(false), [viewKey]);
  const parent = [...p.crumbs].reverse().find(c => c.view)?.view || null;
  const back = () => { if (parent) p.onNavigate(parent); };
  // Esc closes whatever is open on top of the graph before it leaves the level.
  const escape = () => { if (p.evidence) p.onCloseEvidence(); else if (notesOpen) setNotesOpen(false); else back(); };
  // A long trail keeps its two ends: the project, then "…" for the folders in between, the parent and the current place.
  const trail: (Crumb & {title?: string})[] = p.crumbs.length > 4
    ? [p.crumbs[0], {label: '…', view: p.crumbs[p.crumbs.length - 3].view, title: p.crumbs.slice(1, -2).map(c => c.label).join(' / ')}, ...p.crumbs.slice(-2)]
    : p.crumbs;
  const hasNodes = !!p.graph && p.graph.nodes.length > 0;
  const filtered = level !== 'symbol' && p.options.relation !== 'all';

  return (
    <section className="map-pane" aria-label={level === 'map' ? 'Project map' : level === 'file' ? 'File map' : 'Impact map'}>
      <div className="map-body">
        {!p.projectId ? (
          <div className="map-empty">
            <h3>Open a Python project to map it</h3>
            <p>CodeAtlas reads the source without running it, then shows how its files and functions depend on each other.</p>
            <div className="map-empty-actions">
              <button className="button primary" onClick={p.empty.onUpload} disabled={p.empty.busy}>Upload ZIP</button>
              <button className="button" onClick={p.empty.onExample} disabled={p.empty.busy}>Open example project</button>
            </div>
            <small>{p.empty.uploadLimits
              ? `Up to ${(p.empty.uploadLimits.max_zip_bytes / 1_000_000).toLocaleString()} MB ZIP, ${(p.empty.uploadLimits.max_source_bytes / 1_000_000).toLocaleString()} MB of Python source and ${p.empty.uploadLimits.max_python_files.toLocaleString()} files.`
              : 'Upload limits are set by the local API.'} Reports send relevant code to Google Gemini, so only upload code you’re allowed to share.</small>
          </div>
        ) : (
          <>
            {p.graph
              ? <ReactFlowProvider><GraphView key={p.projectId} graph={p.graph} onNodeOpen={p.onNodeOpen} onEdgeClick={p.onEdgeClick} selectedEdge={p.selectedEdge} onBack={escape} /></ReactFlowProvider>
              : p.loading && <div className="map-skeleton" aria-hidden="true"><i /><i /><i /><i /><i /></div>}
            {p.loading && <div className="map-progress" aria-hidden="true" />}

            <div className="hud-top">
            <nav className="hud hud-crumbs" aria-label="Location">
              <button className="hud-back" aria-label="Up one level" title="Up one level (Esc)" disabled={!parent} onClick={back}><ArrowLeft size={15} /></button>
              <div className="crumbs">
                {trail.map((c, i) => (
                  <Fragment key={i}>
                    {i > 0 && <ChevronRight size={12} className="crumb-sep" aria-hidden="true" />}
                    {c.view ? <button className="crumb" title={c.title} onClick={() => p.onNavigate(c.view!)}>{c.label}</button>
                      : <span className="crumb is-current" aria-current="page">{c.label}</span>}
                  </Fragment>
                ))}
              </div>
            </nav>
            <div className="hud hud-controls">
              {level !== 'symbol' && <Segmented label="Relationships" value={p.options.relation} options={RELATIONS} onChange={relation => p.onOptions({relation})} />}
              {level === 'map' && <Segmented label="Show" value={p.options.mapLevel} options={MAP_LEVELS} onChange={mapLevel => p.onOptions({mapLevel})} />}
              {level === 'map' && (
                <button className="hud-toggle" aria-pressed={p.simplify} title="Hide a direct link when a longer chain already connects the two files. Point at a file to see all of its links." onClick={() => p.onSimplify(!p.simplify)}>Simplify</button>
              )}
              {level === 'file' && <Segmented label="Reach" value={p.options.fileDepth} options={DEPTHS} onChange={fileDepth => p.onOptions({fileDepth})} />}
              {p.notes && (
                <button className={'notes-pill' + (p.notes.count ? ' has-count' : '')} aria-expanded={notesOpen} onClick={() => setNotesOpen(v => !v)}>
                  <CircleAlert size={13} aria-hidden="true" />{p.notes.count ? `${p.notes.count.toLocaleString()} unresolved` : 'Analysis notes'}
                </button>
              )}
            {notesOpen && p.notes && (
              <section className="hud hud-notes" aria-label="Analysis notes">
                <header><h3>Analysis notes</h3><button className="hud-close" aria-label="Close" onClick={() => setNotesOpen(false)}><X size={14} /></button></header>
                {p.notes.groups.map(g => (
                  <div key={g.title} className="notes-group">
                    <h4>{g.title}</h4>
                    {g.items.length > 0 && <ul>{g.items.map((item, i) => <li key={i}><code>{item}</code></li>)}</ul>}
                    {g.more > 0 && <p className="notes-more">and {g.more.toLocaleString()} more</p>}
                  </div>
                ))}
                {p.notes.count === 0 && <p className="notes-clear">Nothing unresolved was recorded for this view.</p>}
                <p className="notes-limits">{p.notes.limitations}</p>
              </section>
            )}
            </div>
            </div>

            {p.evidence && <div className="hud hud-evidence">{p.evidence}</div>}

            {p.error ? (
              <div className="map-alert" role="alert">
                <strong>This view couldn’t be loaded</strong>
                <p>{p.error}</p>
                <button className="button" onClick={p.onRetry}>Try again</button>
              </div>
            ) : !p.loading && p.caption && !hasNodes ? (
              <div className="map-note">
                <p>{p.caption}</p>
                {filtered && <button className="button" onClick={() => p.onOptions({relation: 'all'})}>Show all links</button>}
              </div>
            ) : null}

            {!p.error && (p.loading || p.telemetry.length > 0 || p.pagers.length > 0 || (p.caption && hasNodes)) && (
              <div className="hud hud-telemetry" role="status">
                {p.loading ? <p>Laying out graph…</p> : (
                  <>
                    {p.telemetry.length > 0 && <p>{p.telemetry.map((t, i) => <Fragment key={i}>{i > 0 && <i aria-hidden="true">|</i>}<span>{t}</span></Fragment>)}</p>}
                    {p.caption && hasNodes && <p className="telemetry-note">{p.caption}</p>}
                    {p.pagers.map(pg => (
                      <p key={pg.label} className="pager">
                        <span>{pg.label} {(pg.offset + 1).toLocaleString()} to {Math.min(pg.offset + pg.size, pg.total).toLocaleString()} of {pg.total.toLocaleString()}</span>
                        <button disabled={pg.offset === 0} onClick={() => pg.onPage(Math.max(0, pg.offset - pg.size))}>Prev</button>
                        <button disabled={pg.offset + pg.size >= pg.total} onClick={() => pg.onPage(pg.offset + pg.size)}>Next</button>
                      </p>
                    ))}
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
