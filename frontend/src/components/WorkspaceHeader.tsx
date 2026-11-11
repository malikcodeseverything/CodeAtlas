import {PanelLeft, SlidersHorizontal, Upload} from 'lucide-react';
import type {ProjectSummary} from '../types';

type Props = {
  projects: ProjectSummary[]; projectId: string | null; busy: boolean; explorerOpen: boolean;
  onProject: (id: string) => void; onUpload: () => void;
  onToggleExplorer: () => void; onSettings: () => void;
};

export function WorkspaceHeader(p: Props) {
  return (
    <header className="workspace-header">
      <button className="icon-button explorer-toggle" aria-label={p.explorerOpen ? 'Hide files' : 'Show files'} aria-pressed={p.explorerOpen} onClick={p.onToggleExplorer}>
        <PanelLeft size={17} />
      </button>
      <span className="wordmark">CodeAtlas</span>
      {p.projects.length > 0 && (
        <select className="project-select" aria-label="Project" value={p.projectId || ''} disabled={p.busy} onChange={e => p.onProject(e.target.value)}>
          {!p.projectId && <option value="">Choose a project</option>}
          {p.projects.map(project => <option key={project.id} value={project.id}>{project.name.replace(/\.zip$/i, '')}</option>)}
        </select>
      )}
      <div className="header-actions">
        <button className="button" onClick={p.onUpload} disabled={p.busy} aria-label="Upload ZIP"><Upload size={14} aria-hidden="true" /><span className="button-label">Upload ZIP</span></button>
        <button className="button" onClick={p.onSettings} aria-label="Preferences">
          <SlidersHorizontal size={14} aria-hidden="true" /><span className="button-label">Preferences</span>
        </button>
      </div>
    </header>
  );
}
