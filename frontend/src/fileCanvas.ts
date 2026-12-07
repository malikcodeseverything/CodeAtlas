import {layerOf} from './layers';
import type {BandLayout} from './graph';
import {arrange, layerIds, route} from './graph';
import type {CanvasEdge, CanvasGraph, CanvasNode} from './components/GraphView';
import type {MapNodeData} from './components/AstNode';
import type {DirectoryMapNode, FileDependencies, FileEdgeKind, FileImpact, FileMapNode, ProjectMap} from './types';
import {baseName, parentDirectory} from './projectView';

const UNLINKED_PER_COLUMN = 8;

const isTestPath = (path: string) => /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(path);
const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const unit = (kind: FileEdgeKind, n: number) => (kind === 'import' ? plural(n, 'import statement') : plural(n, 'call site'));

type Kinds = Partial<Record<FileEdgeKind, number>>;
const linkWords = (k: Kinds) => [k.import !== undefined && 'imports', k.call !== undefined && 'calls into'].filter(Boolean).join(' and ');
const linkUnits = (k: Kinds) => [k.import && unit('import', k.import), k.call && unit('call', k.call)].filter(Boolean).join(', ');
/** One arrow per pair of files. A pair that both imports and calls is drawn as a call: solid, with the call count. */
const pairStyle = (k: Kinds) => ({kind: k.call !== undefined ? 'call' : 'import', dashed: k.call === undefined, count: k.call ?? k.import});

/** A file is a hub when this many of the files shown use it. Its incoming links fold into a "used by" pill. */
export const hubThreshold = (linkedNodes: number) => Math.min(12, Math.max(6, Math.ceil(linkedNodes / 4)));
/** Below this many arrows a map reads fine as it is, so nothing is folded. */
export const DENSE_LINKS = 24;

/** Links A to C that a longer chain A to B to C already implies. Only links pointing down the layers are considered, so cycles can't hide each other. */
export function impliedLinks(pairs: [string, string][], colOf: Map<string, number>) {
  const out = new Map<string, string[]>();
  for (const [s, t] of pairs) if (colOf.get(t)! > colOf.get(s)!) (out.get(s) || out.set(s, []).get(s)!).push(t);
  const reach = new Map<string, Set<string>>();
  const below = (id: string): Set<string> => {
    let seen = reach.get(id);
    if (seen) return seen;
    reach.set(id, seen = new Set());
    for (const next of out.get(id) || []) { seen.add(next); for (const far of below(next)) seen.add(far); }
    return seen;
  };
  const implied = new Set<string>();
  for (const [s, t] of pairs) {
    if (!(colOf.get(t)! > colOf.get(s)!)) continue;
    if ((out.get(s) || []).some(mid => mid !== t && below(mid).has(t))) implied.add(s + '>' + t);
  }
  return implied;
}

function nodeData(node: FileMapNode | DirectoryMapNode, pulse: string): MapNodeData {
  const folder = node.kind === 'directory';
  return {
    name: folder ? node.label + '/' : node.label, qualified: node.path, path: node.path, pulse,
    pill: folder ? plural(node.file_count, 'file') : plural(node.symbol_count, 'def'),
    location: folder ? plural(node.symbol_count, 'definition') : parentDirectory(node.path) || 'project root',
    warn: folder ? 0 : node.unresolved_call_count + node.unresolved_import_count,
    role: 'node', test: isTestPath(node.path) && !folder, kind: node.kind, layer: layerOf(node.path),
  };
}

/**
 * Project map: importers and callers to the left of what they depend on; unlinked items gridded at the end.
 * A dense map folds the links into its hubs, and `simplify` also folds links a longer chain already implies.
 * Folded links are still in the graph: they show when either end is in focus.
 */
export function projectMapGraph(map: ProjectMap, simplify = false): CanvasGraph & {pairs: number; folded: {hub: number; implied: number}} {
  const key = `map|${map.directory}|${map.level}|${map.relation}`;
  const nodes = map.nodes.items;
  const byId = new Map(nodes.map(n => [n.id, n]));
  const kindsOf = new Map<string, {source: string; target: string; kinds: Kinds}>();
  for (const e of map.edges.items) {
    if (!byId.has(e.source) || !byId.has(e.target) || e.source === e.target) continue;
    const pair = e.source + '>' + e.target;
    const entry = kindsOf.get(pair) || kindsOf.set(pair, {source: e.source, target: e.target, kinds: {}}).get(pair)!;
    entry.kinds[e.kind] = (entry.kinds[e.kind] || 0) + e.count;
  }
  const links = [...kindsOf.values()];
  const out = new Map<string, string[]>(), usedBy = new Map<string, number>();
  for (const e of links) {
    (out.get(e.source) || out.set(e.source, []).get(e.source)!).push(e.target);
    usedBy.set(e.target, (usedBy.get(e.target) || 0) + 1);
  }
  const linked = nodes.filter(n => out.has(n.id) || usedBy.has(n.id)).map(n => n.id);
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

  const dense = links.length > DENSE_LINKS, threshold = hubThreshold(linked.length);
  const hubs = new Set(dense ? linked.filter(id => (usedBy.get(id) || 0) >= threshold) : []);
  const implied = simplify ? impliedLinks(links.map(e => [e.source, e.target]), colOf) : new Set<string>();
  const folded = {hub: 0, implied: 0};

  const canvasNodes: CanvasNode[] = nodes.map(n => ({
    id: n.id, col: colOf.get(n.id)!, slot: slot.get(n.id)!, wave: colOf.get(n.id)! + 1,
    data: {...nodeData(n, key), hub: hubs.has(n.id) ? usedBy.get(n.id) : undefined},
    // After drilling into a folder, its contents spread out from where the folder was.
    anchorId: map.directory ? 'dir:' + map.directory : undefined,
  }));
  const label = (id: string) => byId.get(id)!.path || byId.get(id)!.label;
  const edges: CanvasEdge[] = links.map(e => {
    const fold = hubs.has(e.target) ? 'hub' as const : implied.has(e.source + '>' + e.target) ? 'implied' as const : undefined;
    if (fold) folded[fold]++;
    return {
      id: `link|${e.source}|${e.target}`, source: e.source, target: e.target, ...pairStyle(e.kinds), folded: fold,
      route: route(colOf.get(e.source)!, colOf.get(e.target)!), drawFrom: 'source' as const, wave: colOf.get(e.source)! + 1,
      title: `${label(e.source)} ${linkWords(e.kinds)} ${label(e.target)} (${linkUnits(e.kinds)})`,
    };
  });
  return {key, level: 'map', nodes: canvasNodes, edges, bands: [], maxWave: Math.max(1, ...canvasNodes.map(n => n.wave)), pairs: links.length, folded};
}

const bandLabel = (col: number) => (col === 0 ? 'Selected' : col > 0 ? 'It uses' : col === -1 ? 'Uses it directly' : `${-col} steps away`);
const bandTone = (col: number) => (col === 0 ? 'selected' : col > 0 ? 'callee' : col === -1 ? 'd1' : col === -2 ? 'd2' : 'd3');

/** File view: the file in the middle, files that can reach it in bands by distance, the files it uses on the right. */
export function fileFocusGraph(path: string, impact: FileImpact, outgoing: FileDependencies | null): CanvasGraph & {hidden: number} {
  const key = `file|${path}|${impact.relation}|${impact.depth}`;
  const center = 'file:' + path;
  const nodeOf = (p: string, col: number, role: MapNodeData['role'], wave: number, anchorId?: string, via?: string): CanvasNode => ({
    id: 'file:' + p, col, slot: 0, wave, anchorId,
    data: {
      name: baseName(p), qualified: p, path: p, role, test: isTestPath(p), kind: 'file', pulse: key,
      // Beyond the first hop, the file a change travels through matters more than the folder.
      location: via && via !== path ? 'via ' + baseName(via) : parentDirectory(p) || 'project root',
      pill: role === 'caller' ? 'd=' + wave : undefined, distance: role === 'caller' ? wave : undefined,
    },
  });
  const nodes = new Map<string, CanvasNode>([[center, nodeOf(path, 0, 'selected', 0)]]);
  for (const a of impact.affected.items) nodes.set('file:' + a.path, nodeOf(a.path, -a.distance, 'caller', a.distance, 'file:' + a.via_file, a.via_file));
  const edges: CanvasEdge[] = [];
  for (const a of impact.affected.items) {
    const kinds: Kinds = Object.fromEntries(a.kinds.map(k => [k, 0]));
    edges.push({
      id: `in|${a.path}|${a.via_file}`, source: 'file:' + a.path, target: 'file:' + a.via_file, ...pairStyle(kinds), count: undefined,
      route: 'forward', drawFrom: 'target', wave: a.distance, title: `${a.path} ${linkWords(kinds)} ${a.via_file}`,
    });
  }
  const uses = new Map<string, Kinds>();
  for (const e of outgoing?.edges.items || []) {
    if (e.target === path) continue;
    const kinds = uses.get(e.target) || uses.set(e.target, {}).get(e.target)!;
    kinds[e.kind] = (kinds[e.kind] || 0) + e.count;
  }
  for (const [target, kinds] of uses) {
    const id = 'file:' + target;
    if (!nodes.has(id)) nodes.set(id, nodeOf(target, 1, 'callee', 1, center));
    edges.push({id: `out|${target}`, source: center, target: id, ...pairStyle(kinds),
      route: 'forward', drawFrom: 'source', wave: 1, title: `${path} ${linkWords(kinds)} ${target} (${linkUnits(kinds)})`});
  }
  const columns = new Map<number, string[]>();
  for (const n of [...nodes.values()].sort((a, b) => a.data.path.localeCompare(b.data.path))) (columns.get(n.col) || columns.set(n.col, []).get(n.col)!).push(n.id);
  const callerCols = [...columns.keys()].filter(c => c < 0).sort((a, b) => b - a);
  const {slot} = arrange(columns, edges.map(e => [e.source, e.target]), [...callerCols, 1], col => (col < 0 ? col + 1 : col > 0 ? col - 1 : undefined));
  const canvasNodes = [...nodes.values()].map(n => ({...n, slot: slot.get(n.id)!}));
  const colOf = new Map(canvasNodes.map(n => [n.id, n.col]));
  // On later result pages the next step toward the selection can be on an earlier page; drop those links.
  const routed = edges.filter(e => colOf.has(e.source) && colOf.has(e.target))
    .map(e => ({...e, route: route(colOf.get(e.source)!, colOf.get(e.target)!)}));
  const bands: BandLayout[] = [...columns.keys()].sort((a, b) => a - b)
    .map(col => ({id: 'band:' + col, col, label: bandLabel(col), tone: bandTone(col), distance: col < 0 ? -col : 0}));
  return {key, level: 'file', nodes: canvasNodes, edges: routed, bands, maxWave: Math.max(1, ...canvasNodes.map(n => n.wave)),
    hidden: impact.affected.total - impact.affected.items.length};
}
