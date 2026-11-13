import type {Depth, Project, Relations, SymbolInfo} from './types';
import {isTest} from './types';

/* ------------------------------------------------------------------ */
/* Adjacency and impact traversal                                      */
/* ------------------------------------------------------------------ */

type Adjacency = {out: Map<string, string[]>; inc: Map<string, string[]>};
const adjacencyCache = new WeakMap<Project, Adjacency>();

export function adjacency(project: Project): Adjacency {
  const cached = adjacencyCache.get(project);
  if (cached) return cached;
  const out = new Map<string, Set<string>>(), inc = new Map<string, Set<string>>();
  for (const e of project.edges) {
    if (e.source === e.target) continue;
    if (!out.has(e.source)) out.set(e.source, new Set());
    if (!inc.has(e.target)) inc.set(e.target, new Set());
    out.get(e.source)!.add(e.target);
    inc.get(e.target)!.add(e.source);
  }
  const freeze = (m: Map<string, Set<string>>) => new Map([...m].map(([k, v]) => [k, [...v]]));
  const result = {out: freeze(out), inc: freeze(inc)};
  adjacencyCache.set(project, result);
  return result;
}

/** Breadth-first walk. Each node keeps its shortest distance; cycles terminate. */
function walk(links: Map<string, string[]>, start: string, maxDistance: number) {
  const found = new Map<string, number>();
  const seen = new Set([start]);
  let frontier = [start], distance = 0;
  while (frontier.length && distance < maxDistance) {
    distance++;
    const next: string[] = [];
    for (const id of frontier) for (const to of links.get(id) || []) {
      if (seen.has(to)) continue;
      seen.add(to); found.set(to, distance); next.push(to);
    }
    frontier = next;
  }
  return found;
}

const byLocation = (a: SymbolInfo, b: SymbolInfo) => a.file.localeCompare(b.file) || a.line - b.line;

export function relations(project: Project, selected: string, depth: Depth): Relations {
  if (!selected || !project.symbols.some(s => s.id === selected)) {
    return {callers: new Map(), callees: new Map(), tests: [], affected: [], direct: [], files: new Set()};
  }
  const adj = adjacency(project);
  const callers = walk(adj.inc, selected, depth === 'direct' ? 1 : Infinity);
  // Callees are context, not impact: only what the selection calls directly.
  const callees = walk(adj.out, selected, 1);
  const affected = project.symbols.filter(s => callers.has(s.id))
    .sort((a, b) => callers.get(a.id)! - callers.get(b.id)! || byLocation(a, b));
  return {
    callers, callees, affected,
    direct: affected.filter(s => callers.get(s.id) === 1),
    tests: affected.filter(isTest),
    files: new Set(affected.map(s => s.file)),
  };
}

/** The non-test function most other code depends on: a useful first thing to look at. */
export function mostDependedOn(project: Project): string {
  const adj = adjacency(project);
  const candidates = project.symbols.filter(s => !isTest(s) && s.kind === 'function');
  if (!candidates.length) return project.symbols[0]?.id || '';
  const transitive = project.symbols.length <= 1500;
  let best = candidates[0], bestScore = -1;
  for (const s of candidates) {
    const score = transitive ? walk(adj.inc, s.id, Infinity).size : (adj.inc.get(s.id)?.length || 0);
    if (score > bestScore) { best = s; bestScore = score; }
  }
  return best.id;
}

/* ------------------------------------------------------------------ */
/* Layered layout                                                      */
/* ------------------------------------------------------------------ */

export const NODE_W = 216;
export const NODE_H = 62;
/** Horizontal: columns left to right. Vertical: rows top to bottom. Both read caller -> callee. */
export type Orientation = 'horizontal' | 'vertical';
const H = {along: NODE_W + 104, across: NODE_H + 18};
const V = {along: NODE_H + 70, across: NODE_W + 22};
const BAND_PAD = 22;
const BAND_LABEL = 50;
const BAND_LABEL_V = 36;
const BAND_END = 22;
export const MAX_MAP_NODES = 180;

export type MapRole = 'selected' | 'caller' | 'callee' | 'node';
export type EdgeKind = 'impact' | 'call' | 'other';
export type EdgeRoute = 'forward' | 'same' | 'back';

export type MapNodeLayout = {id: string; col: number; slot: number; distance: number; role: MapRole; symbol: SymbolInfo};
export type PlacedNode = MapNodeLayout & {x: number; y: number};
export type MapEdgeLayout = {id: string; source: string; target: string; kind: EdgeKind; route: EdgeRoute; lines: number[]; distance: number};
export type BandLayout = {id: string; col: number; label: string; tone: string; distance: number};
export type PlacedBand = BandLayout & {x: number; y: number; width: number; height: number};
export type Bounds = {x: number; y: number; width: number; height: number};
export type MapLayout = {
  key: string; mode: 'focus' | 'overview' | 'empty';
  nodes: MapNodeLayout[]; edges: MapEdgeLayout[]; bands: BandLayout[];
  maxDistance: number; hidden: number;
};

export const emptyLayout = (key: string, hidden = 0): MapLayout =>
  ({key, mode: 'empty', nodes: [], edges: [], bands: [], maxDistance: 0, hidden});

/**
 * Order nodes inside each column to reduce edge crossings (barycenter heuristic),
 * then place columns left to right and centre each column vertically.
 */
/** `columns` holds ids per column in their initial order. */
export function arrange(columns: Map<number, string[]>, links: [string, string][], sequence: number[], reference: (col: number) => number | undefined) {
  const colOf = new Map<string, number>();
  for (const [col, list] of columns) for (const id of list) colOf.set(id, col);
  const neighbours = new Map<string, string[]>();
  for (const [a, b] of links) {
    if (colOf.get(a) === colOf.get(b)) continue;
    (neighbours.get(a) || neighbours.set(a, []).get(a)!).push(b);
    (neighbours.get(b) || neighbours.set(b, []).get(b)!).push(a);
  }
  const order = new Map<number, string[]>();
  for (const [col, list] of columns) order.set(col, [...list]);
  const y = new Map<string, number>();
  const place = (col: number) => {
    const ids = order.get(col)!;
    ids.forEach((id, i) => y.set(id, i - (ids.length - 1) / 2));
  };
  const cols = [...order.keys()].sort((a, b) => a - b);
  cols.forEach(place);
  const sweep = (sequence: number[], side: number) => {
    for (const col of sequence) {
      const ids = order.get(col)!;
      const score = new Map(ids.map(id => {
        const near = (neighbours.get(id) || []).filter(n => colOf.get(n) === col + side);
        return [id, near.length ? near.reduce((t, n) => t + y.get(n)!, 0) / near.length : y.get(id)!];
      }));
      ids.sort((a, b) => score.get(a)! - score.get(b)!);
      place(col);
    }
  };
  for (let i = 0; i < 6; i++) {
    sweep(cols, -1);
    sweep([...cols].reverse(), 1);
  }
  // Straighten: move each node toward the nodes it connects to in the reference column,
  // keep the crossing-reduced order and the minimum spacing, then balance the column.
  for (const col of sequence) {
    const ref = reference(col);
    if (ref === undefined || !order.has(ref) || !order.has(col)) continue;
    const ids = order.get(col)!;
    const desired = ids.map(id => {
      const near = (neighbours.get(id) || []).filter(n => colOf.get(n) === ref);
      return near.length ? near.reduce((t, n) => t + y.get(n)!, 0) / near.length : y.get(id)!;
    });
    const placed = [...desired];
    for (let i = 1; i < placed.length; i++) placed[i] = Math.max(placed[i], placed[i - 1] + 1);
    for (let i = placed.length - 2; i >= 0; i--) placed[i] = Math.min(placed[i], placed[i + 1] - 1);
    for (let i = 1; i < placed.length; i++) placed[i] = Math.max(placed[i], placed[i - 1] + 1);
    const shift = desired.reduce((t, d, i) => t + d - placed[i], 0) / placed.length;
    ids.forEach((id, i) => y.set(id, placed[i] + shift));
  }
  return {slot: y, colOf};
}

function edgesBetween(project: Project, visible: Set<string>) {
  const merged = new Map<string, {source: string; target: string; lines: number[]}>();
  for (const e of project.edges) {
    if (e.source === e.target || !visible.has(e.source) || !visible.has(e.target)) continue;
    const id = e.source + '->' + e.target;
    const entry = merged.get(id) || {source: e.source, target: e.target, lines: []};
    entry.lines.push(e.line);
    merged.set(id, entry);
  }
  return merged;
}

function boundsOf(rects: {x: number; y: number; width: number; height: number}[]): Bounds {
  if (!rects.length) return {x: 0, y: 0, width: 1, height: 1};
  const minX = Math.min(...rects.map(r => r.x)), minY = Math.min(...rects.map(r => r.y));
  const maxX = Math.max(...rects.map(r => r.x + r.width)), maxY = Math.max(...rects.map(r => r.y + r.height));
  return {x: minX, y: minY, width: maxX - minX, height: maxY - minY};
}

export const route = (from: number, to: number): EdgeRoute => (from < to ? 'forward' : from === to ? 'same' : 'back');

const bandLabel = (col: number) =>
  col === 0 ? 'Selected' : col > 0 ? 'It calls' : col === -1 ? 'Calls it directly' : `${-col} calls away`;
const bandTone = (col: number) => (col === 0 ? 'selected' : col > 0 ? 'callee' : col === -1 ? 'd1' : col === -2 ? 'd2' : 'd3');

/** Selected symbol in the centre, callers in bands by distance to the left, direct callees to the right. */
export function layoutImpact(project: Project, selected: string, rel: Relations): MapLayout {
  const key = project.id + '|' + selected;
  const symbols = new Map(project.symbols.map(s => [s.id, s]));
  const chosen = symbols.get(selected);
  if (!chosen) return emptyLayout(key);

  const allCallees = [...rel.callees.keys()].filter(id => id !== selected && !rel.callers.has(id));
  const calleeIds = allCallees.slice(0, MAX_MAP_NODES - 1);
  const room = Math.max(0, MAX_MAP_NODES - 1 - calleeIds.length);
  const callerIds = [...rel.callers.keys()].sort((a, b) => rel.callers.get(a)! - rel.callers.get(b)!);
  const shownCallers = callerIds.slice(0, room);
  const hidden = callerIds.length - shownCallers.length + allCallees.length - calleeIds.length;

  const columns = new Map<number, string[]>([[0, [chosen.id]]]);
  const push = (col: number, id: string) => { if (symbols.has(id)) (columns.get(col) || columns.set(col, []).get(col)!).push(id); };
  const located = (ids: string[]) => ids.map(id => symbols.get(id)!).filter(Boolean).sort(byLocation).map(s => s.id);
  for (const id of located(shownCallers)) push(-rel.callers.get(id)!, id);
  for (const id of located(calleeIds)) push(1, id);

  const visible = new Set<string>([selected, ...shownCallers, ...calleeIds]);
  const merged = edgesBetween(project, visible);
  const callerCols = [...columns.keys()].filter(c => c < 0).sort((a, b) => b - a);
  const {slot, colOf} = arrange(columns, [...merged.values()].map(e => [e.source, e.target]),
    [...callerCols, 1], col => (col < 0 ? col + 1 : col > 0 ? col - 1 : undefined));

  const nodes: MapNodeLayout[] = [...visible].map(id => {
    const col = colOf.get(id)!;
    return {id, col, slot: slot.get(id)!, distance: col < 0 ? -col : 0,
      role: id === selected ? 'selected' : col < 0 ? 'caller' : 'callee', symbol: symbols.get(id)!};
  });

  const isImpacted = (id: string) => id === selected || rel.callers.has(id);
  const edges: MapEdgeLayout[] = [...merged].map(([id, e]) => {
    const kind: EdgeKind = rel.callers.has(e.source) && isImpacted(e.target) ? 'impact'
      : e.source === selected && rel.callees.has(e.target) ? 'call' : 'other';
    const distance = kind === 'call' ? 1 : Math.max(rel.callers.get(e.source) || 1, 1);
    return {id, source: e.source, target: e.target, kind, route: route(colOf.get(e.source)!, colOf.get(e.target)!), lines: e.lines.sort((a, b) => a - b), distance};
  });

  const bands: BandLayout[] = [...columns.keys()].sort((a, b) => a - b)
    .map(col => ({id: 'band:' + col, col, label: bandLabel(col), tone: bandTone(col), distance: col < 0 ? -col : 0}));
  const maxDistance = Math.max(0, ...nodes.map(n => n.distance));
  return {key, mode: 'focus', nodes, edges, bands, maxDistance, hidden};
}

/**
 * Longest-path layering with cycles broken by DFS back edges, then each node pulled down to sit
 * just above the nearest thing it points to, so most edges span one column.
 */
export function layerIds(ids: string[], out: (id: string) => string[]): Map<string, number> {
  const members = new Set(ids);
  const state = new Map<string, 1 | 2>();
  const back = new Set<string>();
  for (const start of ids) {
    if (state.has(start)) continue;
    const stack: [string, number][] = [[start, 0]];
    state.set(start, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const next = out(top[0])[top[1]++];
      if (next === undefined) { state.set(top[0], 2); stack.pop(); continue; }
      if (!members.has(next)) continue;
      if (state.get(next) === 1) back.add(top[0] + '->' + next);
      else if (!state.has(next)) { state.set(next, 1); stack.push([next, 0]); }
    }
  }
  const forward = (from: string) => out(from).filter(to => members.has(to) && to !== from && !back.has(from + '->' + to));
  const indegree = new Map(ids.map(id => [id, 0]));
  for (const id of ids) for (const to of forward(id)) indegree.set(to, indegree.get(to)! + 1);
  const layer = new Map(ids.map(id => [id, 0]));
  const queue = ids.filter(id => indegree.get(id) === 0);
  const topological: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    topological.push(id);
    for (const to of forward(id)) {
      layer.set(to, Math.max(layer.get(to)!, layer.get(id)! + 1));
      indegree.set(to, indegree.get(to)! - 1);
      if (indegree.get(to) === 0) queue.push(to);
    }
  }
  for (const id of [...topological].reverse()) {
    const targets = forward(id);
    if (targets.length) layer.set(id, Math.max(layer.get(id)!, Math.min(...targets.map(t => layer.get(t)!)) - 1));
  }
  return layer;
}

/** Whole-project view: callers on the left, the things they call to the right (longest-path layering). */
export function layoutOverview(project: Project): MapLayout {
  const key = project.id + '|overview';
  const adj = adjacency(project);
  const connected = project.symbols.filter(s => adj.out.has(s.id) || adj.inc.has(s.id));
  if (!connected.length || connected.length > MAX_MAP_NODES) return emptyLayout(key, connected.length);
  const ids = new Set(connected.map(s => s.id));
  const layer = layerIds(connected.map(s => s.id), id => adj.out.get(id) || []);
  const columns = new Map<number, string[]>();
  for (const s of [...connected].sort(byLocation)) { const col = layer.get(s.id)!; (columns.get(col) || columns.set(col, []).get(col)!).push(s.id); }
  const merged = edgesBetween(project, ids);
  const ordered = [...columns.keys()].sort((a, b) => a - b);
  const {slot, colOf} = arrange(columns, [...merged.values()].map(e => [e.source, e.target]), ordered.slice(1), col => col - 1);
  const nodes: MapNodeLayout[] = connected.map(s => ({id: s.id, col: colOf.get(s.id)!, slot: slot.get(s.id)!, distance: colOf.get(s.id)!, role: 'node', symbol: s}));
  const edges: MapEdgeLayout[] = [...merged].map(([id, e]) => ({id, source: e.source, target: e.target, kind: 'other', route: route(colOf.get(e.source)!, colOf.get(e.target)!), lines: e.lines.sort((a, b) => a - b), distance: colOf.get(e.source)! + 1}));
  return {key, mode: 'overview', nodes, edges, bands: [], maxDistance: Math.max(0, ...nodes.map(n => n.col)), hidden: project.symbols.length - connected.length};
}

/* ------------------------------------------------------------------ */
/* Placement on screen                                                 */
/* ------------------------------------------------------------------ */

export type LayoutNode = {id: string; col: number; slot: number};
export type Placement<N extends LayoutNode = MapNodeLayout> = {orientation: Orientation; nodes: (N & {x: number; y: number})[]; bands: PlacedBand[]; bounds: Bounds};

/** Turns abstract columns and slots into canvas coordinates for one orientation. */
export function place<N extends LayoutNode>(layout: {nodes: N[]; bands: BandLayout[]}, orientation: Orientation): Placement<N> {
  const horizontal = orientation === 'horizontal';
  const nodes = layout.nodes.map(n => horizontal
    ? {...n, x: n.col * H.along, y: n.slot * H.across}
    : {...n, x: n.slot * V.across, y: n.col * V.along});
  const slots = layout.nodes.map(n => n.slot);
  const lo = Math.min(...slots), hi = Math.max(...slots);
  const bands: PlacedBand[] = layout.bands.map(b => horizontal
    ? {...b, x: b.col * H.along - BAND_PAD, y: lo * H.across - BAND_LABEL, width: NODE_W + BAND_PAD * 2, height: (hi - lo) * H.across + NODE_H + BAND_LABEL + BAND_END}
    : {...b, x: lo * V.across - BAND_PAD, y: b.col * V.along - BAND_LABEL_V, width: (hi - lo) * V.across + NODE_W + BAND_PAD * 2, height: NODE_H + BAND_LABEL_V + 14});
  const bounds = boundsOf([...nodes.map(n => ({x: n.x, y: n.y, width: NODE_W, height: NODE_H})), ...bands]);
  return {orientation, nodes, bands, bounds};
}

/** The zoom at which a placement fits a viewport, so the map can pick the more legible orientation. */
export function fitZoom(bounds: Bounds, width: number, height: number, padding = 0.16) {
  return Math.min(width * (1 - padding) / Math.max(1, bounds.width), height * (1 - padding) / Math.max(1, bounds.height));
}
