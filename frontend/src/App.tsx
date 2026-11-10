import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {CSSProperties, FormEvent} from 'react';
import {zipSync, strToU8} from 'fflate';
import {LoaderCircle, Trash2, X} from 'lucide-react';
import {WorkspaceHeader} from './components/WorkspaceHeader';
import {SymbolTree} from './components/SymbolTree';
import {DependencyCanvas} from './components/DependencyCanvas';
import {ImpactReportPanel} from './components/ImpactReportPanel';
import {PaneSeparator} from './components/PaneSeparator';
import {ProfilePanel} from './components/ProfilePanel';
import {EXAMPLE_ARCHIVE, exampleFiles} from './fixtures/auth';
import {emptyLayout, layoutImpact, layoutOverview, mostDependedOn, relations} from './graph';
import {api, jsonBody} from './api';
import {requestAnalysis} from './conversation';
import type {Depth, Profile, Project, ProjectSummary, Session, Turn} from './types';

type Pane = 'files' | 'map' | 'report';
const DEFAULT_PROFILE: Profile = {experience: 'Intermediate', detail: 'Balanced', goal: 'Understand change impact', risk: 'Conservative'};

export default function App() {
  const [project, setProject] = useState<Project | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [selected, setSelected] = useState('');
  const [depth, setDepth] = useState<Depth>('transitive');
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
  const [online, setOnline] = useState<boolean | null>(null);
  const [ready, setReady] = useState(false);
  const [model, setModel] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [session, setSession] = useState<string | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const upload = useRef<HTMLInputElement>(null);

  const rel = useMemo(() => relations(project ?? emptyProject, selected, depth), [project, selected, depth]);
  const layout = useMemo(() => !project ? emptyLayout('none') : selected ? layoutImpact(project, selected, rel) : layoutOverview(project), [project, selected, rel]);
  const chosen = project?.symbols.find(s => s.id === selected);

  const activate = useCallback((p: Project, history: Session[] = []) => {
    setProject(p); setSelected(mostDependedOn(p)); setTurns([]); setSession(null); setSessions(history); setPending(null);
  }, []);

  const open = useCallback(async (id: string) => {
    setError(''); setBusy('Opening project');
    try {
      const [p, history] = await Promise.all([api<Project>('/projects/' + id), api<Session[]>('/projects/' + id + '/sessions')]);
      activate(p, history); setOnline(true);
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }, [activate]);

  useEffect(() => {
    let live = true;
    (async () => {
      const [list, saved, health] = await Promise.allSettled([
        api<ProjectSummary[]>('/projects'), api<Profile>('/profile'), api<{gemini_configured: boolean; model: string}>('/health'),
      ]);
      if (!live) return;
      if (health.status === 'fulfilled') { setOnline(true); setReady(health.value.gemini_configured); setModel(health.value.model); }
      else { setOnline(false); setError(health.reason.message); }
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
      activate(p); setOnline(true); await refresh(); setPane('map');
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
      setProjects(remaining); setProject(null); setSelected(''); setTurns([]); setSession(null); setSessions([]);
      setNotice(`Deleted ${project.name}.`);
      if (remaining[0]) { setBusy(''); await open(remaining[0].id); }
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }

  function changeSession(id: string) {
    const s = sessions.find(x => x.id === id);
    setSession(s?.id || null); setTurns(s?.turns || []);
    const last = s?.turns[s.turns.length - 1]?.selected;
    if (last !== undefined && (!last || project?.symbols.some(x => x.id === last))) setSelected(last || '');
  }

  function exportEvidence() {
    const body = {
      project: project?.name, exported_at: new Date().toISOString(), saved_preferences: profile,
      note: 'Each turn’s system_prompt contains the preferences that were actually used for that turn.', turns,
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(body, null, 2)], {type: 'application/json'}));
    const a = document.createElement('a'); a.href = url; a.download = 'codeatlas-evidence.json'; a.click(); URL.revokeObjectURL(url);
  }

  function select(id: string) { setSelected(id); setPane('map'); }
  const closeSettings = useCallback(() => setSettings(false), []);
  const style = {'--explorer-width': explorerOpen ? explorerWidth + 'px' : '0px', '--report-width': reportWidth + 'px'} as CSSProperties;

  return (
    <div className={`workbench pane-${pane}${explorerOpen ? '' : ' explorer-hidden'}`} style={style}>
      <WorkspaceHeader projects={projects} projectId={project?.id || null} busy={!!busy} explorerOpen={explorerOpen} profile={profile}
        onProject={id => void open(id)} onUpload={() => upload.current?.click()} onExample={() => void openExample()}
        onToggleExplorer={() => setExplorerOpen(v => !v)} onSettings={() => setSettings(true)} />
      <input ref={upload} type="file" accept=".zip,application/zip" hidden
        onChange={e => { const f = e.target.files?.[0]; if (f) void ingest(f, 'Parsing ' + f.name); e.target.value = ''; }} />

      <nav className="pane-tabs" aria-label="Views">
        {(['files', 'map', 'report'] as Pane[]).map(v => (
          <button key={v} aria-pressed={pane === v} onClick={() => setPane(v)}>{v === 'files' ? 'Files' : v === 'map' ? 'Map' : 'Report'}</button>
        ))}
      </nav>

      {(error || notice) && (
        <div className={'message' + (error ? ' is-error' : '')} role={error ? 'alert' : 'status'}>
          <span>{error || notice}</span>
          <button className="icon-button" aria-label="Dismiss" onClick={() => { setError(''); setNotice(''); }}><X size={14} /></button>
        </div>
      )}

      <main className="panes">
        <SymbolTree project={project} selected={selected} callers={rel.callers} onSelect={select} />
        <PaneSeparator label="Resize file list" value={explorerWidth} min={190} max={380} onChange={setExplorerWidth} className="explorer-separator" />
        <DependencyCanvas project={project} layout={layout} selected={selected} depth={depth} busy={!!busy}
          onSelect={setSelected} onDepth={setDepth} onUpload={() => upload.current?.click()} onExample={() => void openExample()} />
        <PaneSeparator label="Resize report" value={reportWidth} min={360} max={680} onChange={setReportWidth} reverse />
        <ImpactReportPanel project={project} selected={selected} relations={rel} depth={depth} onSelect={setSelected}
          turns={turns} pending={pending} sessions={sessions} session={session} busy={!!busy}
          onSession={changeSession} onNewConversation={() => { setSession(null); setTurns([]); }} onExport={exportEvidence}
          composer={{
            query, onChange: setQuery, onSubmit: ask, busy: !!pending, disabled: !project || !!busy, refining: turns.length > 0,
            ready, scopeName: chosen?.name, onWholeProject: () => setSelected(''),
          }} />
      </main>

      <footer className="status-bar">
        <span className="status-item">
          {busy ? <><LoaderCircle size={12} className="spinning" aria-hidden="true" />{busy}</>
            : <><span className={'status-dot' + (online ? ' is-on' : online === false ? ' is-off' : '')} />{online ? 'Local API connected' : online === false ? 'API offline' : 'Connecting'}</>}
        </span>
        <span className="status-item status-right">
          {project && <span>{project.unresolved.length} unresolved call sites</span>}
          <span>{ready ? `Gemini ready, ${model}` : 'Gemini key not set'}</span>
          {project && <button className="link-button" onClick={removeProject} disabled={!!busy}><Trash2 size={12} aria-hidden="true" />Delete project</button>}
        </span>
      </footer>

      {settings && <ProfilePanel profile={profile} onSave={saveProfile} onClose={closeSettings} busy={!!busy} />}
    </div>
  );
}

const emptyProject: Project = {id: '', name: '', symbols: [], edges: [], files: {}, warnings: [], unresolved: [], limitations: ''};
