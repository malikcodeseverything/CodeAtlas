import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {CSSProperties, FormEvent} from 'react';
import {zipSync, strToU8} from 'fflate';
import {X} from 'lucide-react';
import {WorkspaceHeader} from './components/WorkspaceHeader';
import {SymbolTree} from './components/SymbolTree';
import {symbolCaption, symbolGraph} from './components/DependencyCanvas';
import {MapPane} from './components/MapPane';
import type {Pager} from './components/MapPane';
import type {CanvasGraph} from './components/GraphView';
import {FileContext, MapContext} from './components/LevelContext';
import {ImpactReportPanel} from './components/ImpactReportPanel';
import {PaneSeparator} from './components/PaneSeparator';
import {ProfilePanel} from './components/ProfilePanel';
import {EXAMPLE_ARCHIVE, exampleFiles} from './fixtures/auth';
import {emptyLayout, layoutImpact, relations} from './graph';
import {fileFocusGraph, projectMapGraph} from './fileCanvas';
import {crumbs, DEFAULT_OPTIONS, ROOT_VIEW, useLevelData} from './projectView';
import type {MapOptions, View} from './projectView';
import {api, jsonBody} from './api';
import {requestAnalysis} from './conversation';
import type {Depth, FileMapEdge, Profile, Project, ProjectSummary, Session, Turn, UploadLimits} from './types';

type Pane = 'files' | 'map' | 'report';
const DEFAULT_PROFILE: Profile = {experience: 'Intermediate', detail: 'Balanced', goal: 'Understand change impact', risk: 'Conservative'};

export default function App() {
  const [project, setProject] = useState<Project | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [view, setView] = useState<View>(ROOT_VIEW);
  const [options, setOptions] = useState<MapOptions>(DEFAULT_OPTIONS);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const selected = view.level === 'symbol' ? view.id : '';
  const depth: Depth = 'transitive';
  const [explorerWidth, setExplorerWidth] = useState(250);
  const [reportWidth, setReportWidth] = useState(440);
  const [explorerOpen, setExplorerOpen] = useState(() => window.innerWidth >= 1100);
  const [pane, setPane] = useState<Pane>('map');
  const [query, setQuery] = useState('');
  const [profile, setProfile] = useState<Profile>(DEFAULT_PROFILE);
  const [settings, setSettings] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [ready, setReady] = useState(false);
  const [uploadLimits, setUploadLimits] = useState<UploadLimits | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [session, setSession] = useState<string | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const upload = useRef<HTMLInputElement>(null);
  const [reportNews, setReportNews] = useState(false);
  const paneRef = useRef<Pane>('map');
  paneRef.current = pane;

  const rel = useMemo(() => relations(project ?? emptyProject, selected, depth), [project, selected, depth]);
  const layout = useMemo(() => project && selected ? layoutImpact(project, selected, rel) : emptyLayout('none'), [project, selected, rel]);
  const chosen = project?.symbols.find(s => s.id === selected);
  const level = useLevelData(project?.id || null, view, options);

  /** Every navigation goes through here: it resets paging and any selected arrow. */
  const navigate = useCallback((next: View, keepEdge = false) => {
    setView(next);
    setOptions(o => ({...o, nodeOffset: 0, edgeOffset: 0, symbolOffset: 0, impactOffset: 0}));
    if (!keepEdge) setSelectedEdge(null);
    setPane('map');
  }, []);
  const changeOptions = (patch: Partial<MapOptions>) => setOptions(o => {
    const filters = ['relation', 'mapLevel', 'fileDepth'] as const;
    const refilter = filters.some(k => k in patch && patch[k] !== o[k]);
    const next = {...o, ...patch};
    // A new filter starts from the first page; a new node page starts its links from the first page.
    if (refilter) Object.assign(next, {nodeOffset: 0, edgeOffset: 0, impactOffset: 0});
    else if ('nodeOffset' in patch && patch.nodeOffset !== o.nodeOffset) next.edgeOffset = 0;
    if (refilter) setSelectedEdge(null);
    return next;
  });

  // Opening, uploading or switching a project starts at the project map with nothing selected.
  const activate = useCallback((p: Project, history: Session[] = []) => {
    setProject(p); setView(ROOT_VIEW); setOptions(DEFAULT_OPTIONS); setSelectedEdge(null);
    setTurns([]); setSession(null); setSessions(history); setPending(null);
  }, []);

  const open = useCallback(async (id: string) => {
    setError(''); setBusy('Opening project');
    try {
      const [p, history] = await Promise.all([api<Project>('/projects/' + id), api<Session[]>('/projects/' + id + '/sessions')]);
      activate(p, history);
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }, [activate]);

  useEffect(() => {
    let live = true;
    (async () => {
      const [list, saved, health] = await Promise.allSettled([
        api<ProjectSummary[]>('/projects'), api<Profile>('/profile'), api<{gemini_configured: boolean; model: string; upload_limits?: UploadLimits}>('/health'),
      ]);
      if (!live) return;
      if (health.status === 'fulfilled') { setReady(health.value.gemini_configured); setUploadLimits(health.value.upload_limits ?? null); }
      else setError(health.reason.message);
      if (saved.status === 'fulfilled') setProfile(saved.value);
      if (list.status === 'fulfilled') { setProjects(list.value); if (list.value[0]) void open(list.value[0].id); }
    })();
    return () => { live = false; };
  }, [open]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  async function refresh() { setProjects(await api<ProjectSummary[]>('/projects')); }

  async function ingest(file: File, label: string) {
    if (busy) return;
    setBusy(label); setError('');
    try {
      const form = new FormData(); form.append('file', file);
      const p = await api<Project>('/projects', {method: 'POST', body: form});
      activate(p); await refresh(); setPane('map');
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }

  async function openExample() {
    const existing = projects.find(p => p.name === EXAMPLE_ARCHIVE);
    if (existing) { await open(existing.id); return; }
    const archive = zipSync(Object.fromEntries(Object.entries(exampleFiles).map(([path, source]) => [path, strToU8(source)])));
    await ingest(new File([new Uint8Array(archive)], EXAMPLE_ARCHIVE, {type: 'application/zip'}), 'Parsing the example project');
  }

  async function ask(e: FormEvent) {
    e.preventDefault();
    const request = query.trim();
    if (busy || !request || !project) return;
    setBusy('Analyzing'); setError(''); setPending(request); setQuery(''); setPane('report');
    try {
      const result = await requestAnalysis(project.id, {request, selected: selected || null, session_id: session});
      setTurns(previous => [...previous, result.turn]); setSession(result.turn.session_id);
      if (paneRef.current !== 'report') setReportNews(true); // narrow screens: flag the Report tab
      if (result.sessions) setSessions(result.sessions);
      else {
        // Keep the newly saved conversation selectable even while the list endpoint is unavailable.
        setSessions(previous => [{id: result.turn.session_id, project_id: project.id, turns: [...turns, result.turn]},
          ...previous.filter(saved => saved.id !== result.turn.session_id)]);
        setNotice('Report saved. The conversation list could not refresh; your next request will still refine this report.');
      }
    } catch (err) { setError((err as Error).message); setQuery(request); } finally { setPending(null); setBusy(''); }
  }

  async function saveProfile(value: Profile) {
    setBusy('Saving preferences'); setError('');
    try { await api('/profile', {method: 'PUT', ...jsonBody(value)}); setProfile(value); setSettings(false); setNotice('Preferences saved. New reports will use them.'); }
    catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }

  async function removeProject() {
    if (busy || !project) return;
    if (!window.confirm(`Delete “${project.name}”, its saved conversations and its search index from this computer?`)) return;
    setBusy('Deleting project');
    try {
      await api('/projects/' + project.id, {method: 'DELETE'});
      const remaining = (await api<ProjectSummary[]>('/projects'));
      setProjects(remaining); setProject(null); setView(ROOT_VIEW); setTurns([]); setSession(null); setSessions([]);
      setNotice(`Deleted ${project.name}.`);
      if (remaining[0]) { setBusy(''); await open(remaining[0].id); }
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }

  function changeSession(id: string) {
    const s = sessions.find(x => x.id === id);
    setSession(s?.id || null); setTurns(s?.turns || []);
    // A conversation about a symbol that still exists reopens that symbol.
    const last = s?.turns[s.turns.length - 1]?.selected;
    if (last && project?.symbols.some(x => x.id === last)) navigate({level: 'symbol', id: last});
  }

  function exportEvidence() {
    const body = {
      project: project?.name, exported_at: new Date().toISOString(), saved_preferences: profile,
      note: 'Each turn’s system_prompt contains the preferences that were actually used for that turn.', turns,
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(body, null, 2)], {type: 'application/json'}));
    const a = document.createElement('a'); a.href = url; a.download = 'codeatlas-evidence.json'; a.click(); URL.revokeObjectURL(url);
  }

  const select = (id: string) => navigate({level: 'symbol', id});
  const openFile = (path: string) => navigate({level: 'file', path});

  function onNodeClick(id: string) {
    if (id.startsWith('dir:')) navigate({level: 'map', directory: id.slice(4)});
    else if (id.startsWith('file:')) { if (!(view.level === 'file' && view.path === id.slice(5))) openFile(id.slice(5)); }
    else select(id);
  }

  // Evidence for the selected arrow. In the file view, an arrow between two other files is explained
  // from the file it points to, so selecting it moves there and keeps it selected.
  let edgeEvidence: FileMapEdge | null = null;
  if (selectedEdge && view.level === 'map') edgeEvidence = level.map?.edges.items.find(e => e.id === selectedEdge) || null;
  if (selectedEdge && view.level === 'file') {
    const [dir, kind, a, b] = selectedEdge.split('|');
    edgeEvidence = dir === 'out'
      ? level.outgoing?.edges.items.find(e => e.kind === kind && e.target === a) || null
      : b === view.path ? level.incoming?.edges.items.find(e => e.kind === kind && e.source === a) || null : null;
  }
  function onEdgeClick(id: string) {
    if (view.level === 'file' && id.startsWith('in|')) {
      const via = id.split('|')[3];
      if (via !== view.path) { navigate({level: 'file', path: via}, true); setSelectedEdge(id); return; }
    }
    setSelectedEdge(current => (current === id ? null : id));
  }

  // The graph for the current level. While the next level loads, the previous graph stays so nodes can glide.
  const lastGraph = useRef<CanvasGraph | null>(null);
  let graph: CanvasGraph | null = null, caption = '';
  const pagers: Pager[] = [];
  if (project && view.level === 'symbol') {
    graph = symbolGraph(layout); caption = symbolCaption(project, layout, chosen?.name);
  } else if (project && view.level === 'map' && level.map && !level.loading) {
    const m = level.map;
    graph = projectMapGraph(m);
    if (m.edges.total === 0 && m.file_links_outside_page === 0 && m.collapsed_internal_file_links === 0) caption = 'No links between files.';
    if (m.nodes.total > m.nodes.items.length) pagers.push({label: 'Items', offset: options.nodeOffset, size: 150, total: m.nodes.total, onPage: nodeOffset => changeOptions({nodeOffset})});
    if (m.edges.total > m.edges.items.length) pagers.push({label: 'Links', offset: options.edgeOffset, size: 500, total: m.edges.total, onPage: edgeOffset => changeOptions({edgeOffset})});
  } else if (project && view.level === 'file' && level.impact && level.file && !level.loading) {
    const g = fileFocusGraph(view.path, level.impact, level.outgoing);
    graph = g;
    if (g.nodes.length === 1) caption = 'No links between this file and other files.';
    if (level.impact.affected.total > level.impact.affected.items.length) {
      pagers.push({label: 'Files that use it', offset: options.impactOffset, size: 100, total: level.impact.affected.total, onPage: impactOffset => changeOptions({impactOffset})});
    }
  }
  if (graph) lastGraph.current = graph;
  else if (level.loading) graph = lastGraph.current;

  const context = !project || view.level === 'symbol' ? undefined
    : view.level === 'map' ? (level.map ? <MapContext map={level.map} projectName={project.name} edge={edgeEvidence} onCloseEdge={() => setSelectedEdge(null)} /> : <p className="quiet-note">Loading the project map…</p>)
    : level.file ? <FileContext file={level.file} impact={level.impact} outgoing={level.outgoing} edge={edgeEvidence} onCloseEdge={() => setSelectedEdge(null)}
        onFile={openFile} onSymbol={select} symbolOffset={options.symbolOffset} onSymbolPage={symbolOffset => changeOptions({symbolOffset})} />
      : <p className="quiet-note">Loading the file…</p>;
  const closeSettings = useCallback(() => setSettings(false), []);
  const style = {'--explorer-width': explorerOpen ? explorerWidth + 'px' : '0px', '--report-width': reportWidth + 'px'} as CSSProperties;

  return (
    <div className={`workbench pane-${pane}${explorerOpen ? '' : ' explorer-hidden'}`} style={style}>
      <WorkspaceHeader projects={projects} projectId={project?.id || null} busy={!!busy} explorerOpen={explorerOpen}
        onProject={id => void open(id)} onUpload={() => upload.current?.click()}
        onToggleExplorer={() => setExplorerOpen(v => !v)} onSettings={() => setSettings(true)} />
      <input ref={upload} type="file" accept=".zip,application/zip" hidden
        onChange={e => { const f = e.target.files?.[0]; if (f) void ingest(f, 'Parsing ' + f.name); e.target.value = ''; }} />

      <nav className="pane-tabs" aria-label="Views">
        {(['files', 'map', 'report'] as Pane[]).map(v => (
          <button key={v} aria-pressed={pane === v} className={v === 'report' && reportNews ? 'has-news' : undefined}
            onClick={() => { setPane(v); if (v === 'report') setReportNews(false); }}>{v === 'files' ? 'Files' : v === 'map' ? 'Map' : 'Report'}</button>
        ))}
      </nav>

      {busy && !pending && !error && <div className="message is-busy" role="status"><span>{busy}…</span></div>}
      {(error || notice) && (
        <div className={'message' + (error ? ' is-error' : '')} role={error ? 'alert' : 'status'}>
          <span>{error || notice}</span>
          <button className="icon-button" aria-label="Dismiss" onClick={() => { setError(''); setNotice(''); }}><X size={14} /></button>
        </div>
      )}

      <main className="panes">
        <SymbolTree project={project} selected={selected} currentFile={view.level === 'file' ? view.path : chosen?.file || ''}
          onSelect={select} onOpenFile={openFile} onDelete={removeProject} busy={!!busy} />
        <PaneSeparator label="Resize file list" value={explorerWidth} min={190} max={380} onChange={setExplorerWidth} className="explorer-separator" />
        <MapPane projectId={project?.id || null} view={view} crumbs={project ? crumbs(project.name, view, chosen) : []} onNavigate={v => navigate(v)}
          options={options} onOptions={changeOptions} graph={graph} caption={caption} pagers={pagers}
          loading={level.loading} error={view.level === 'symbol' ? '' : level.error}
          onNodeClick={onNodeClick} onEdgeClick={view.level === 'symbol' ? undefined : onEdgeClick} selectedEdge={selectedEdge}
          empty={{onUpload: () => upload.current?.click(), onExample: () => void openExample(), busy: !!busy, uploadLimits}} />
        <PaneSeparator label="Resize report" value={reportWidth} min={360} max={680} onChange={setReportWidth} reverse />
        <ImpactReportPanel project={project} selected={selected} relations={rel} depth={depth} onSelect={select} context={context}
          turns={turns} pending={pending} sessions={sessions} session={session} busy={!!busy}
          onSession={changeSession} onNewConversation={() => { setSession(null); setTurns([]); }} onExport={exportEvidence}
          composer={{
            query, onChange: setQuery, onSubmit: ask, busy: !!pending, disabled: !project || !!busy, refining: turns.length > 0,
            ready, scopeName: chosen?.name, onWholeProject: () => chosen && openFile(chosen.file),
          }} />
      </main>

      {settings && <ProfilePanel profile={profile} onSave={saveProfile} onClose={closeSettings} busy={!!busy} />}
    </div>
  );
}

const emptyProject: Project = {id: '', name: '', symbols: [], edges: [], files: {}, warnings: [], unresolved: [], limitations: ''};
