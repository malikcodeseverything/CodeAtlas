import type {BandLayout} from './graph';
import {arrange, layerIds, route} from './graph';
import type {CanvasEdge, CanvasGraph, CanvasNode} from './components/GraphView';
import type {MapNodeData} from './components/AstNode';
import type {DirectoryMapNode, FileDependencies, FileEdgeKind, FileImpact, FileMapNode, ProjectMap} from './types';
import {baseName, parentDirectory} from './projectView';

const UNLINKED_PER_COLUMN = 8;
const PARALLEL_OFFSET = 5;

const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const verb = (kind: FileEdgeKind) => (kind === 'import' ? 'imports' : 'calls into');
const unit = (kind: FileEdgeKind, n: number) => (kind === 'import' ? plural(n, 'import statement') : plural(n, 'call site'));

/** Imports are dashed; when a pair has both kinds the two arrows sit side by side. */
function styleEdges(edges: CanvasEdge[]) {
  const kindsByPair = new Map<string, Set<string>>();
  for (const e of edges) {
    const pair = e.source + '>' + e.target;
    (kindsByPair.get(pair) || kindsByPair.set(pair, new Set()).get(pair)!).add(e.kind);
  }
  return edges.map(e => kindsByPair.get(e.source + '>' + e.target)!.size > 1
    ? {...e, offset: e.kind === 'import' ? -PARALLEL_OFFSET : PARALLEL_OFFSET} : e);
}

function nodeData(node: FileMapNode | DirectoryMapNode, pulse: string): MapNodeData {
  const folder = node.kind === 'directory';
  return {
    name: folder ? node.label + '/' : node.label, qualified: node.path, path: node.path, pulse,
    location: folder ? `${plural(node.file_count, 'file')}, ${plural(node.symbol_count, 'definition')}` : plural(node.symbol_count, 'definition'),
    role: 'node', test: false, kind: node.kind,
  };
}

/** Project map: importers and callers to the left of what they depend on; unlinked items gridded at the end. */
export function projectMapGraph(map: ProjectMap): CanvasGraph {
  const key = `map|${map.directory}|${map.level}|${map.relation}`;
  const nodes = map.nodes.items;
  const byId = new Map(nodes.map(n => [n.id, n]));
  const links = map.edges.items.filter(e => byId.has(e.source) && byId.has(e.target) && e.source !== e.target);
  const out = new Map<string, string[]>();
  for (const e of links) (out.get(e.source) || out.set(e.source, []).get(e.source)!).push(e.target);
  const linked = nodes.filter(n => links.some(e => e.source === n.id || e.target === n.id)).map(n => n.id);
  const layer = layerIds(linked, id => out.get(id) || []);
  const columns = new Map<number, string[]>();
  for (const id of linked) { const col = layer.get(id)!; (columns.get(col) || columns.set(col, []).get(col)!).push(id); }
  const firstFree = linked.length ? Math.max(...columns.keys()) + 1 : 0;
  nodes.filter(n => !layer.has(n.id)).forEach((n, i) => {
    const col = firstFree + Math.floor(i / UNLINKED_PER_COLUMN);
    (columns.get(col) || columns.set(col, []).get(col)!).push(n.id);
  });
  const ordered = [...columns.keys()].sort((a, b) => a - b);
  const {slot, colOf} = arrange(columns, links.map(e => [e.source, e.target]), ordered.slice(1), col => col - 1);
  const canvasNodes: CanvasNode[] = nodes.map(n => ({
    id: n.id, col: colOf.get(n.id)!, slot: slot.get(n.id)!, wave: colOf.get(n.id)! + 1, data: nodeData(n, key),
  }));
  const label = (id: string) => byId.get(id)!.path || byId.get(id)!.label;
  const edges = styleEdges(links.map(e => ({
    id: e.id, source: e.source, target: e.target, kind: e.kind, dashed: e.kind === 'import',
    route: route(colOf.get(e.source)!, colOf.get(e.target)!), drawFrom: 'source' as const, wave: colOf.get(e.source)! + 1,
    title: `${label(e.source)} ${verb(e.kind)} ${label(e.target)} (${unit(e.kind, e.count)})`,
  })));
  return {key, nodes: canvasNodes, edges, bands: [], maxWave: Math.max(1, ...canvasNodes.map(n => n.wave))};
}

const bandLabel = (col: number) => (col === 0 ? 'Selected' : col > 0 ? 'It uses' : col === -1 ? 'Uses it directly' : `${-col} steps away`);
const bandTone = (col: number) => (col === 0 ? 'selected' : col > 0 ? 'callee' : col === -1 ? 'd1' : col === -2 ? 'd2' : 'd3');

/** File view: the file in the middle, files that can reach it in bands by distance, the files it uses on the right. */
export function fileFocusGraph(path: string, impact: FileImpact, outgoing: FileDependencies | null): CanvasGraph & {hidden: number} {
  const key = `file|${path}|${impact.relation}|${impact.depth}`;
  const center = 'file:' + path;
  const nodeOf = (p: string, col: number, role: MapNodeData['role'], wave: number, anchorId?: string): CanvasNode => ({
    id: 'file:' + p, col, slot: 0, wave, anchorId,
    data: {name: baseName(p), qualified: p, path: p, location: parentDirectory(p) || 'project root', role, test: false, kind: 'file', pulse: key},
  });
  const nodes = new Map<string, CanvasNode>([[center, nodeOf(path, 0, 'selected', 0)]]);
  for (const a of impact.affected.items) nodes.set('file:' + a.path, nodeOf(a.path, -a.distance, 'caller', a.distance, 'file:' + a.via_file));
  const edges: CanvasEdge[] = [];
  for (const a of impact.affected.items) {
    for (const kind of a.kinds) edges.push({
      id: `in|${kind}|${a.path}|${a.via_file}`, source: 'file:' + a.path, target: 'file:' + a.via_file, kind, dashed: kind === 'import',
      route: 'forward', drawFrom: 'target', wave: a.distance, title: `${a.path} ${verb(kind)} ${a.via_file}`,
    });
  }
  for (const e of outgoing?.edges.items || []) {
    if (e.target === path) continue;
    const id = 'file:' + e.target;
    if (!nodes.has(id)) nodes.set(id, nodeOf(e.target, 1, 'callee', 1, center));
    edges.push({id: `out|${e.kind}|${e.target}`, source: center, target: id, kind: e.kind, dashed: e.kind === 'import',
      route: 'forward', drawFrom: 'source', wave: 1, title: `${path} ${verb(e.kind)} ${e.target} (${unit(e.kind, e.count)})`});
  }
  const columns = new Map<number, string[]>();
  for (const n of [...nodes.values()].sort((a, b) => a.data.path.localeCompare(b.data.path))) (columns.get(n.col) || columns.set(n.col, []).get(n.col)!).push(n.id);
  const callerCols = [...columns.keys()].filter(c => c < 0).sort((a, b) => b - a);
  const {slot} = arrange(columns, edges.map(e => [e.source, e.target]), [...callerCols, 1], col => (col < 0 ? col + 1 : col > 0 ? col - 1 : undefined));
  const canvasNodes = [...nodes.values()].map(n => ({...n, slot: slot.get(n.id)!}));
  const colOf = new Map(canvasNodes.map(n => [n.id, n.col]));
  // On later result pages the next step toward the selection can be on an earlier page; drop those links.
  const routed = styleEdges(edges.filter(e => colOf.has(e.source) && colOf.has(e.target))
    .map(e => ({...e, route: route(colOf.get(e.source)!, colOf.get(e.target)!)})));
  const bands: BandLayout[] = [...columns.keys()].sort((a, b) => a - b)
    .map(col => ({id: 'band:' + col, col, label: bandLabel(col), tone: bandTone(col), distance: col < 0 ? -col : 0}));
  return {key, nodes: canvasNodes, edges: routed, bands, maxWave: Math.max(1, ...canvasNodes.map(n => n.wave)),
    hidden: impact.affected.total - impact.affected.items.length};
}
