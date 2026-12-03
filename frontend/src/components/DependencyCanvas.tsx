import type {Project} from '../types';
import {isTest} from '../types';
import type {MapLayout} from '../graph';
import type {CanvasGraph, CanvasNode} from './GraphView';

/** Symbol level: the selected function in the middle, callers in bands by distance, direct callees to the right. */
export function symbolGraph(layout: MapLayout, unresolved?: Map<string, number>): CanvasGraph {
  const byId = new Map(layout.nodes.map(n => [n.id, n]));
  const selected = layout.nodes.find(n => n.role === 'selected')?.id;
  const anchorOf = (id: string) => {
    const node = byId.get(id)!;
    if (node.role === 'callee') return selected;
    if (node.role !== 'caller') return undefined;
    return layout.edges.find(e => e.source === id && (byId.get(e.target)?.distance ?? -1) === node.distance - 1)?.target;
  };
  const nodes: CanvasNode[] = layout.nodes.map(n => ({
    id: n.id, col: n.col, slot: n.slot, anchorId: anchorOf(n.id),
    wave: n.role === 'selected' ? 0 : n.role === 'callee' ? 1 : layout.mode === 'overview' ? n.col + 1 : n.distance,
    data: {
      name: n.symbol.name, qualified: n.symbol.qualified_name, location: `${n.symbol.file.split('/').pop()} L${n.symbol.line}${n.symbol.end_line > n.symbol.line ? '-' + n.symbol.end_line : ''}`,
      path: `${n.symbol.file}:${n.symbol.line}`, role: n.role, test: isTest(n.symbol), kind: n.symbol.kind, pulse: layout.key,
      pill: n.role === 'caller' ? 'd=' + n.distance : undefined, distance: n.role === 'caller' ? n.distance : undefined,
      warn: unresolved?.get(n.id) || 0,
    },
  }));
  const name = (id: string) => byId.get(id)?.symbol.name || id;
  const edges = layout.edges.map(e => {
    const lines = e.lines.length > 1 ? `lines ${e.lines.join(', ')}` : `line ${e.lines[0]}`;
    return {
      id: e.id, source: e.source, target: e.target, route: e.route, kind: e.kind, count: e.lines.length,
      title: `${name(e.source)} calls ${name(e.target)} (${byId.get(e.source)?.symbol.file}, ${lines})`,
      drawFrom: e.kind === 'impact' ? 'target' as const : 'source' as const, wave: e.kind === 'call' ? 1 : e.distance,
    };
  });
  return {key: layout.key, level: 'symbol', nodes, edges, bands: layout.bands, maxWave: Math.max(1, layout.maxDistance)};
}

/** The one-line note under the symbol map, or '' when there is nothing to say. */
export function symbolCaption(project: Project, layout: MapLayout, name?: string) {
  if (!project.symbols.length) return '';
  if (layout.mode === 'empty' && !name) {
    return layout.hidden > 0
      ? `${layout.hidden} connected functions are too many to draw at once. Pick one from the file list to map what depends on it.`
      : 'No resolved calls between functions in this project. Pick a function from the file list to inspect it.';
  }
  if (layout.mode === 'focus' && layout.hidden > 0) return `${layout.hidden} connected components aren’t drawn. Select one from the file list to explore it.`;
  if (layout.mode === 'focus' && layout.nodes.filter(n => n.role === 'caller').length === 0) {
    return `Nothing in this project calls ${name}. That isn’t proof it’s unused: entry points, dynamic calls and code outside the upload aren’t visible to static analysis.`;
  }
  if (layout.hidden > 0) {
    return layout.mode === 'focus'
      ? `${layout.hidden} more ${layout.hidden === 1 ? 'caller isn’t' : 'callers aren’t'} drawn. The full list is in the report.`
      : `${layout.hidden} ${layout.hidden === 1 ? 'function has' : 'functions have'} no resolved calls, so ${layout.hidden === 1 ? 'it isn’t' : 'they aren’t'} drawn.`;
  }
  return '';
}
