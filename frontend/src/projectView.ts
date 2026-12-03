import {useEffect, useState} from 'react';
import {api} from './api';
import type {Depth, FileDependencies, FileDetails, FileImpact, FileRelation, MapLevel, ProjectMap} from './types';

/** The three navigation levels: Project map, File, Symbol. */
export type View =
  | {level: 'map'; directory: string}
  | {level: 'file'; path: string}
  | {level: 'symbol'; id: string};

export const ROOT_VIEW: View = {level: 'map', directory: ''};

/** Paging and filters that only make sense for the current view; reset when the view changes. */
export type MapOptions = {relation: FileRelation; mapLevel: MapLevel; fileDepth: Depth; nodeOffset: number; edgeOffset: number; symbolOffset: number; impactOffset: number};
export const DEFAULT_OPTIONS: MapOptions = {relation: 'all', mapLevel: 'directories', fileDepth: 'transitive', nodeOffset: 0, edgeOffset: 0, symbolOffset: 0, impactOffset: 0};

const base = (projectId: string) => '/projects/' + encodeURIComponent(projectId);
const query = (values: Record<string, string | number>) => new URLSearchParams(Object.entries(values).map(([k, v]) => [k, String(v)])).toString();

export const urls = {
  map: (projectId: string, directory: string, o: Pick<MapOptions, 'mapLevel' | 'relation' | 'nodeOffset' | 'edgeOffset'>) =>
    `${base(projectId)}/map?${query({directory, level: o.mapLevel, relation: o.relation, offset: o.nodeOffset, edge_offset: o.edgeOffset})}`,
  file: (projectId: string, path: string, offset = 0) => `${base(projectId)}/file?${query({path, offset})}`,
  dependencies: (projectId: string, path: string, direction: 'incoming' | 'outgoing', relation: FileRelation) =>
    `${base(projectId)}/file/dependencies?${query({path, direction, relation, limit: 200})}`,
  impact: (projectId: string, path: string, relation: FileRelation, depth: Depth, offset = 0) =>
    `${base(projectId)}/file/impact?${query({path, relation, depth, offset})}`,
};

export const parentDirectory = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');
export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

export type Crumb = {label: string; view: View | null};

/**
 * Breadcrumbs from the project root to the current view. The last crumb is the current place (view null).
 * A symbol returns to its file, and a file returns to its parent directory.
 */
export function crumbs(projectName: string, view: View, symbol?: {file: string; qualified_name: string}): Crumb[] {
  const root: Crumb = {label: projectName.replace(/\.zip$/i, ''), view: ROOT_VIEW};
  const directories = (directory: string): Crumb[] => {
    if (!directory) return [];
    const parts = directory.split('/');
    return parts.map((label, i) => ({label, view: {level: 'map', directory: parts.slice(0, i + 1).join('/')}}));
  };
  let trail: Crumb[];
  if (view.level === 'map') trail = [root, ...directories(view.directory)];
  else if (view.level === 'file') trail = [root, ...directories(parentDirectory(view.path)), {label: baseName(view.path), view: null}];
  else if (!symbol) trail = [root];
  else trail = [root, ...directories(parentDirectory(symbol.file)), {label: baseName(symbol.file), view: {level: 'file', path: symbol.file}}, {label: symbol.qualified_name, view: null}];
  const last = trail[trail.length - 1];
  trail[trail.length - 1] = {...last, view: null};
  return trail;
}

export type LevelData = {
  map: ProjectMap | null;
  file: FileDetails | null; impact: FileImpact | null; outgoing: FileDependencies | null; incoming: FileDependencies | null;
  loading: boolean; error: string;
};
const EMPTY: LevelData = {map: null, file: null, impact: null, outgoing: null, incoming: null, loading: false, error: ''};

/** Loads what the project map and file levels need. Responses for an outdated view are ignored. */
export function useLevelData(projectId: string | null, view: View, options: MapOptions, attempt = 0): LevelData {
  const [data, setData] = useState<LevelData>(EMPTY);
  const key = projectId ? JSON.stringify([projectId, view, options, attempt]) : '';
  useEffect(() => {
    if (!projectId || view.level === 'symbol') { setData(d => (d.loading || d.error ? {...d, loading: false, error: ''} : d)); return; }
    let live = true;
    setData(d => ({...d, loading: true, error: ''}));
    const load = view.level === 'map'
      ? api<ProjectMap>(urls.map(projectId, view.directory, options)).then(map => ({...EMPTY, map}))
      : Promise.all([
          api<FileDetails>(urls.file(projectId, view.path, options.symbolOffset)),
          api<FileImpact>(urls.impact(projectId, view.path, options.relation, options.fileDepth, options.impactOffset)),
          api<FileDependencies>(urls.dependencies(projectId, view.path, 'outgoing', options.relation)),
          api<FileDependencies>(urls.dependencies(projectId, view.path, 'incoming', options.relation)),
        ]).then(([file, impact, outgoing, incoming]) => ({...EMPTY, file, impact, outgoing, incoming}));
    load.then(next => { if (live) setData({...next, loading: false, error: ''}); })
      .catch(e => { if (live) setData(d => ({...d, loading: false, error: (e as Error).message})); });
    return () => { live = false; };
    // `key` captures projectId, view, options and the retry count by value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return data;
}
