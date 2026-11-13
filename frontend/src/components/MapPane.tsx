import {Fragment} from 'react';
import type {ReactNode} from 'react';
import {ReactFlowProvider} from '@xyflow/react';
import {ChevronRight, LoaderCircle} from 'lucide-react';
import {GraphView} from './GraphView';
import type {CanvasGraph} from './GraphView';
import type {Crumb, MapOptions, View} from '../projectView';
import type {FileRelation, UploadLimits} from '../types';

export type Pager = {label: string; offset: number; size: number; total: number; onPage: (offset: number) => void};

type Props = {
  projectId: string | null; view: View; crumbs: Crumb[]; onNavigate: (view: View) => void;
  options: MapOptions; onOptions: (patch: Partial<MapOptions>) => void;
  graph: CanvasGraph | null; caption: string; pagers: Pager[]; loading: boolean; error: string;
  onNodeClick: (id: string) => void; onEdgeClick?: (id: string) => void; selectedEdge?: string | null;
  empty: {onUpload: () => void; onExample: () => void; busy: boolean; uploadLimits: UploadLimits | null};
};

const RELATIONS: {value: FileRelation; label: ReactNode}[] = [
  {value: 'all', label: 'All links'},
  {value: 'imports', label: <><i className="key key-import" aria-hidden="true" />Imports</>},
  {value: 'calls', label: <><i className="key key-call" aria-hidden="true" />Calls</>},
];

function Segmented<T extends string>({label, value, options, onChange}: {label: string; value: T; options: {value: T; label: ReactNode}[]; onChange: (v: T) => void}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(o => <button key={o.value} aria-pressed={value === o.value} onClick={() => onChange(o.value)}>{o.label}</button>)}
    </div>
  );
}

/** The centre pane for all three levels: breadcrumbs, level filters, the map itself, and its notes. */
export function MapPane(p: Props) {
  const level = p.view.level;
  return (
    <section className="map-pane" aria-label={level === 'map' ? 'Project map' : level === 'file' ? 'File map' : 'Impact map'}>
      <div className="pane-heading map-heading">
        <nav className="crumbs" aria-label="Location">
          {p.crumbs.map((c, i) => (
            <Fragment key={i}>
              {i > 0 && <ChevronRight size={13} className="crumb-sep" aria-hidden="true" />}
              {c.view ? <button className="crumb" onClick={() => p.onNavigate(c.view!)}>{c.label}</button>
                : <span className="crumb is-current" aria-current="page">{c.label}</span>}
            </Fragment>
          ))}
        </nav>
        {p.projectId && level !== 'symbol' && (
          <div className="map-controls">
            <Segmented label="Relationships" value={p.options.relation} options={RELATIONS} onChange={relation => p.onOptions({relation})} />
            {level === 'map'
              ? <Segmented label="Show" value={p.options.mapLevel} onChange={mapLevel => p.onOptions({mapLevel})}
                  options={[{value: 'directories', label: 'Folders'}, {value: 'files', label: 'All files'}]} />
              : <Segmented label="Reach" value={p.options.fileDepth} onChange={fileDepth => p.onOptions({fileDepth})}
                  options={[{value: 'direct', label: 'Direct'}, {value: 'transitive', label: 'All'}]} />}
          </div>
        )}
      </div>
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
            {p.graph && <ReactFlowProvider><GraphView key={p.projectId} graph={p.graph} onNodeClick={p.onNodeClick} onEdgeClick={p.onEdgeClick} selectedEdge={p.selectedEdge} /></ReactFlowProvider>}
            {p.loading && <span className="map-loading" role="status"><LoaderCircle size={14} className="spinning" aria-hidden="true" />Loading</span>}
            {p.error && <p className="map-caption centred is-error" role="alert">{p.error}</p>}
            {!p.error && (p.caption || p.pagers.length > 0) && (
              <div className={'map-caption' + (p.graph && p.graph.nodes.length === 0 ? ' centred' : '')}>
                {p.caption && <p>{p.caption}</p>}
                {p.pagers.map(pg => (
                  <p key={pg.label} className="pager">
                    <span>{pg.label} {(pg.offset + 1).toLocaleString()} to {Math.min(pg.offset + pg.size, pg.total).toLocaleString()} of {pg.total.toLocaleString()}</span>
                    <button className="link-button" disabled={pg.offset === 0} onClick={() => pg.onPage(Math.max(0, pg.offset - pg.size))}>Previous</button>
                    <button className="link-button" disabled={pg.offset + pg.size >= pg.total} onClick={() => pg.onPage(pg.offset + pg.size)}>Next</button>
                  </p>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
