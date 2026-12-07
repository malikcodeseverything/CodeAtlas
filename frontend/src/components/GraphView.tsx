import {useEffect, useMemo, useRef, useState} from 'react';
import type {KeyboardEvent} from 'react';
import {Background, BackgroundVariant, ReactFlow, useReactFlow, useStore} from '@xyflow/react';
import {Keyboard, Maximize2, Minus, Plus} from 'lucide-react';
import type {BandLayout, EdgeRoute, Orientation, Placement} from '../graph';
import {fitZoom, NODE_H, NODE_W, place} from '../graph';
import {AstNode, BandNode} from './AstNode';
import type {MapNodeData} from './AstNode';
import {FlowEdge} from './FlowEdge';
import {EDGE_DELAY_MS, glide, LEVEL_MS, MOVE_MS, useMapTransition, usePrefersReducedMotion} from '../motion';
import type {MotionEdge, MotionItem} from '../motion';

const nodeTypes = {map: AstNode, band: BandNode};
const edgeTypes = {flow: FlowEdge};
const HANDLES = {
  horizontal: {forward: ['r', 'l'], same: ['r', 'rt'], back: ['b', 'bt']},
  vertical: {forward: ['b', 't'], same: ['ts', 't'], back: ['r', 'rt']},
} as const;
const SWITCH_MARGIN = 1.12; // only change orientation when the other one is clearly more legible
const ANIMATION_LIMIT = 140;
const QUIET_LIMIT = 24;     // above this many arrows they sit faint until a node is in focus, and counts only show for that node or when zoomed in
const LABEL_ZOOM = 1.15;
const FAR_ZOOM = 0.62;      // below this, cards drop their second row and enlarge the name so it stays readable
const ENTER_DELAY = 160;
const STAGGER_STEP = 12, STAGGER_MAX = 120;

/** Links that skip rows arc out to alternating sides so they don't run through the nodes in between. */
export function bowFor(id: string, span: number) {
  if (span <= 1) return 0;
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return (hash & 1 ? 1 : -1) * Math.min(80 + (span - 2) * 40, 280);
}

/**
 * Where each link meets its node. Links sharing one side of a node spread along it, ordered by where their
 * other end sits, so they fan out without crossing. When a side is too busy to give every arrowhead its own
 * room, links of the same kind merge into one shared arrowhead instead (imports and calls stay apart).
 */
export function portShifts(edges: {id: string; source: string; target: string; route: EdgeRoute; kind?: string}[],
  placement: {nodes: {id: string; x: number; y: number}[]}, orientation: Orientation, minGap = 14) {
  const at = new Map(placement.nodes.map(n => [n.id, {x: n.x + NODE_W / 2, y: n.y + NODE_H / 2}]));
  const groups = new Map<string, {key: string; kind: string; order: number; tie: number}[]>();
  const along = (handle: string) => (handle.startsWith('t') || handle.startsWith('b') ? 'x' : 'y');
  for (const e of edges) {
    const s = at.get(e.source), t = at.get(e.target);
    if (!s || !t) continue;
    const [sourceHandle, targetHandle] = HANDLES[orientation][e.route];
    for (const [end, node, other, handle] of [['s', e.source, t, sourceHandle], ['t', e.target, s, targetHandle]] as const) {
      const axis = along(handle);
      const list = groups.get(end + '|' + node + '|' + handle) || [];
      list.push({key: e.id + '|' + end, kind: e.kind || '', order: axis === 'x' ? other.x : other.y, tie: axis === 'x' ? other.y : other.x});
      groups.set(end + '|' + node + '|' + handle, list);
    }
  }
  const shifts = new Map<string, number>(), mixed = new Set<string>();
  for (const [group, list] of groups) {
    if (list.length < 2) continue;
    const handle = group.slice(group.lastIndexOf('|') + 1);
    const room = along(handle) === 'x' ? NODE_W * 0.7 : NODE_H * 0.7;
    list.sort((a, b) => a.order - b.order || a.tie - b.tie || a.key.localeCompare(b.key));
    const gap = Math.min(18, room / (list.length - 1));
    if (group.startsWith('t|') && gap < minGap) {
      // Too busy: one meeting point per kind, kinds spaced apart, ordered by where their links come from.
      const kinds = [...new Set(list.map(i => i.kind))].sort();
      // Kinds keep their own arrowheads while the side has room for them; otherwise they share one point.
      const slot = kinds.length < 2 || room / (kinds.length - 1) < minGap ? 0 : room / (kinds.length - 1);
      for (const item of list) {
        shifts.set(item.key, (kinds.indexOf(item.kind) - (kinds.length - 1) / 2) * slot);
        // A point shared by imports and calls gets a neutral arrowhead, so two colours never stack.
        if (slot === 0 && kinds.length > 1) mixed.add(item.key);
      }
      continue;
    }
    list.forEach((item, i) => shifts.set(item.key, (i - (list.length - 1) / 2) * gap));
  }
  return {shifts, mixed};
}

/** Entering nodes and edges follow their rank out from the focus, 12 ms apart, never more than 120 ms late. */
export const stagger = (rank: number) => Math.min(STAGGER_MAX, Math.max(0, rank) * STAGGER_STEP);

/** The node the arrow keys move to: the nearest one in that direction, preferring ones in line with the current node. */
export function nextInDirection<N extends {id: string; x: number; y: number}>(nodes: N[], from: N, dx: number, dy: number): N | null {
  let best: N | null = null, bestScore = Infinity;
  for (const n of nodes) {
    if (n.id === from.id) continue;
    const along = (n.x - from.x) * dx + (n.y - from.y) * dy;
    const across = Math.abs((n.x - from.x) * dy) + Math.abs((n.y - from.y) * dx);
    if (along <= 0) continue;
    const score = along + across * 2.5;
    if (score < bestScore) { best = n; bestScore = score; }
  }
  return best;
}

export type GraphLevel = 'map' | 'file' | 'symbol';
/** A node on any map level. `wave` is its rank out from the focus (0 = immediately). */
export type CanvasNode = {id: string; col: number; slot: number; wave: number; anchorId?: string; data: MapNodeData};
export type CanvasEdge = {
  id: string; source: string; target: string; route: EdgeRoute; kind: string; title: string;
  drawFrom: 'source' | 'target'; wave: number; dashed?: boolean; count?: number;
  /** not drawn until one of its ends is in focus: it points at a hub, or a longer chain already implies it */
  folded?: 'hub' | 'implied';
};
export type CanvasGraph = {key: string; level: GraphLevel; nodes: CanvasNode[]; edges: CanvasEdge[]; bands: BandLayout[]; maxWave: number};

type Props = {
  graph: CanvasGraph;
  /** open a node: drill into a folder or file, or re-centre on a symbol */
  onNodeOpen: (id: string) => void;
  onEdgeClick?: (id: string) => void;
  selectedEdge?: string | null;
  /** Esc with nothing selected: step up one level */
  onBack: () => void;
  /** nodes to light up: a name search and/or one architectural layer; `seek` steps the camera through matches */
  spotlight?: Spotlight;
  onMatches?: (count: number) => void;
};
export type Spotlight = {query: string; layer: string | null; seek: number};

/** Nodes whose name or path contains the query (any case), and that sit in the chosen layer. */
export function spotlightMatches(nodes: CanvasNode[], spot: Spotlight | undefined) {
  const q = spot?.query.trim().toLowerCase() || '';
  if (!q && !spot?.layer) return null;
  return nodes.filter(n => (!q || n.data.name.toLowerCase().includes(q) || n.data.qualified.toLowerCase().includes(q))
    && (!spot?.layer || n.data.layer === spot.layer || (spot.layer === 'test' && n.data.test)));
}

const SHORTCUTS: [string, string][] = [
  ['Arrow keys', 'Move between nodes'], ['Enter', 'Open the node'], ['Esc', 'Clear selection, then go up a level'],
  ['+ and -', 'Zoom'], ['0', 'Fit to view'], ['/', 'Search the map'],
];

/** Animated, auto-oriented graph used by the project map, file view and symbol view. */
export function GraphView({graph, onNodeOpen, onEdgeClick, selectedEdge, onBack, spotlight, onMatches}: Props) {
  const reduced = usePrefersReducedMotion();
  const {fitBounds, zoomIn, zoomOut, getViewport, setCenter} = useReactFlow();
  const width = useStore(s => s.width), height = useStore(s => s.height);
  const zoomedIn = useStore(s => s.transform[2] > LABEL_ZOOM);
  const far = useStore(s => s.transform[2] < FAR_ZOOM);
  const [ring, setRing] = useState(false); // the focus outline is for keyboard arrivals only
  const byPointer = useRef(false);
  const ready = width > 0 && height > 0;
  const [hovered, setHovered] = useState<string | null>(null);
  const [locked, setLocked] = useState<string | null>(null);   // a clicked folder keeps its neighbourhood lit
  const [cursor, setCursor] = useState<string | null>(null);   // keyboard position
  const [help, setHelp] = useState(false);
  const instant = reduced || graph.nodes.length > ANIMATION_LIMIT;
  const empty = graph.nodes.length === 0;

  // Moving between levels takes a touch longer than a filter or page change. Decided once per graph.
  const pace = useRef<{graph: CanvasGraph | null; ms: number}>({graph: null, ms: MOVE_MS});
  if (pace.current.graph !== graph) {
    pace.current = {graph, ms: pace.current.graph && pace.current.graph.level !== graph.level ? LEVEL_MS : MOVE_MS};
  }
  const moveMs = pace.current.ms;

  // Selection and keyboard position belong to one graph.
  useEffect(() => { setLocked(null); setCursor(null); setHovered(null); }, [graph.key]);

  // Pick the orientation that fits this pane at the larger zoom, with hysteresis.
  const orientationRef = useRef<Orientation | null>(null);
  const placement: Placement<CanvasNode> = useMemo(() => {
    const horizontal = place(graph, 'horizontal'), vertical = place(graph, 'vertical');
    if (!ready || empty) return orientationRef.current === 'vertical' ? vertical : horizontal;
    const zh = Math.min(1.25, fitZoom(horizontal.bounds, width, height)), zv = Math.min(1.25, fitZoom(vertical.bounds, width, height));
    let next = orientationRef.current ?? (zv > zh ? 'vertical' : 'horizontal');
    if (zv > zh * SWITCH_MARGIN) next = 'vertical';
    else if (zh > zv * SWITCH_MARGIN) next = 'horizontal';
    orientationRef.current = next;
    return next === 'vertical' ? vertical : horizontal;
  }, [graph, ready, empty, width, height]);

  const {items, edges} = useMemo(() => {
    const items: MotionItem[] = [
      ...placement.bands.map(b => ({
        id: b.id, type: 'band', zIndex: -1, x: b.x, y: b.y, w: b.width, h: b.height,
        data: {label: b.label, tone: b.tone}, enterDelay: b.tone === 'selected' ? 0 : 80 + stagger(b.distance),
      })),
      ...placement.nodes.map(n => ({
        id: n.id, type: 'map', zIndex: 1, x: n.x, y: n.y, w: NODE_W, h: NODE_H, data: n.data,
        enterDelay: n.wave === 0 ? 0 : ENTER_DELAY + stagger(n.wave), anchorId: n.anchorId,
      })),
    ];
    const orientation = placement.orientation;
    // Arrowheads keep one size on screen, so the room each needs on a node's side depends on the zoom that
    // fits this graph: about 11px on screen, never closer.
    const fit = ready && !empty ? Math.min(1.25, fitZoom(placement.bounds, width, height)) : 1;
    const {shifts, mixed} = portShifts(graph.edges, placement, orientation, 11 * Math.min(4, Math.max(0.8, 1 / fit)));
    const colOf = new Map(graph.nodes.map(n => [n.id, n.col]));
    const edges: MotionEdge[] = graph.edges.map(e => {
      const span = e.route === 'forward' ? (colOf.get(e.target) ?? 0) - (colOf.get(e.source) ?? 0) : 1;
      const [sourceHandle, targetHandle] = HANDLES[orientation][e.route];
      return {
        id: e.id, source: e.source, target: e.target, type: 'flow', sourceHandle, targetHandle, zIndex: 0,
        data: {
          kind: e.kind, shape: `${orientation === 'horizontal' ? 'h' : 'v'}-${e.route}`, title: e.title, count: e.count,
          drawFrom: e.drawFrom, entering: true, enterDelay: EDGE_DELAY_MS + stagger(e.wave), dashed: !!e.dashed, bow: bowFor(e.id, span),
          sourceShift: shifts.get(e.id + '|s') || 0, targetShift: shifts.get(e.id + '|t') || 0, mixedArrow: mixed.has(e.id + '|t'),
        },
      };
    });
    return {items, edges};
  }, [graph, placement, ready, empty, width, height]);

  const frame = useMapTransition(items, edges, instant, moveMs);

  // Move the camera with the nodes, on the same curve and duration. Pure resizes snap.
  const lastFit = useRef('');
  useEffect(() => {
    if (!ready || empty) return;
    const key = graph.key + '|' + placement.orientation + '|' + graph.nodes.length;
    const animate = lastFit.current !== '' && lastFit.current !== key && !instant;
    lastFit.current = key;
    void fitBounds(placement.bounds, {padding: 0.16, duration: animate ? moveMs : 0, ease: glide});
  }, [placement, graph, ready, empty, instant, moveMs, fitBounds]);

  // The node in focus, and everything one link away from it. The rest is dimmed.
  const focus = hovered ?? cursor ?? locked;
  const near = useMemo(() => {
    if (!focus) return null;
    const ids = new Set([focus]);
    for (const e of graph.edges) { if (e.source === focus) ids.add(e.target); else if (e.target === focus) ids.add(e.source); }
    return ids;
  }, [focus, graph.edges]);

  // A search or a chosen layer lights its nodes; pointing at a node still shows that node's neighbourhood.
  const matches = useMemo(() => spotlightMatches(graph.nodes, spotlight), [graph.nodes, spotlight?.query, spotlight?.layer]);
  const matched = useMemo(() => matches && new Set(matches.map(n => n.id)), [matches]);
  useEffect(() => { onMatches?.(matches ? matches.length : -1); }, [matches, onMatches]);
  // Enter in the search box steps through the matches, in reading order, centring each one.
  const seekRef = useRef(spotlight?.seek ?? 0);
  useEffect(() => {
    const seek = spotlight?.seek ?? 0;
    if (seek === seekRef.current) return;
    seekRef.current = seek;
    if (!matches?.length) return;
    const order = placement.nodes.filter(n => matched!.has(n.id)).sort((a, b) => a.y - b.y || a.x - b.x);
    const target = order[((seek - 1) % order.length + order.length) % order.length];
    setCursor(target.id);
    void setCenter(target.x + NODE_W / 2, target.y + NODE_H / 2, {zoom: Math.max(getViewport().zoom, 0.85), duration: instant ? 0 : 420, ease: glide});
  }, [spotlight?.seek, matches, matched, placement, instant, setCenter, getViewport]);

  const shownNodes = useMemo(() => frame.nodes.map(n => {
    if (n.type !== 'map') return n;
    const classes: string[] = [];
    if (near) classes.push(near.has(n.id) ? 'is-near' : 'is-dimmed');
    else if (matched) classes.push(matched.has(n.id) ? 'is-match' : 'is-dimmed');
    if (n.id === locked) classes.push('is-locked');
    if (n.id === cursor) classes.push('is-cursor');
    return classes.length ? {...n, className: classes.join(' ')} : n;
  }), [frame.nodes, near, matched, locked, cursor]);

  const foldedIds = useMemo(() => new Set(graph.edges.filter(e => e.folded).map(e => e.id)), [graph.edges]);
  const quiet = graph.edges.length - foldedIds.size > QUIET_LIMIT;
  const shownEdges = useMemo(() => frame.edges.map(e => {
    const classes = [e.className || ''];
    if (foldedIds.has(e.id)) classes.push('is-folded');
    if (e.id === selectedEdge) classes.push('is-selected');
    if (focus) classes.push(e.source === focus || e.target === focus ? 'is-highlighted' : 'is-dimmed');
    else if (matched) classes.push(matched.has(e.source) && matched.has(e.target) ? 'is-highlighted' : 'is-dimmed');
    return classes.length > 1 ? {...e, className: classes.join(' ')} : e;
  }), [frame.edges, focus, matched, selectedEdge, foldedIds]);

  const dataOf = (id: string) => graph.nodes.find(n => n.id === id)?.data;
  function activate(id: string) {
    // A folder is selected first, so its links can be read before leaving the view. A second click opens it.
    if (dataOf(id)?.kind === 'directory' && locked !== id) { setLocked(id); return; }
    onNodeOpen(id);
  }

  const fit = () => void fitBounds(placement.bounds, {padding: 0.16, duration: instant ? 0 : MOVE_MS, ease: glide});

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) return;
    const arrows: Record<string, [number, number]> = {ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1]};
    const move = arrows[event.key];
    if (move) {
      event.preventDefault();
      if (!placement.nodes.length) return;
      const current = placement.nodes.find(n => n.id === cursor);
      const next = current ? nextInDirection(placement.nodes, current, move[0], move[1])
        : placement.nodes.find(n => n.data.role === 'selected') || placement.nodes[0];
      if (!next) return;
      setCursor(next.id); setHovered(null);
      // Bring the node into view if it sits outside the visible part of the canvas.
      const v = getViewport(), cx = next.x + NODE_W / 2, cy = next.y + NODE_H / 2;
      const sx = cx * v.zoom + v.x, sy = cy * v.zoom + v.y;
      if (sx < 60 || sy < 60 || sx > width - 60 || sy > height - 60) void setCenter(cx, cy, {zoom: v.zoom, duration: instant ? 0 : 320, ease: glide});
    } else if (event.key === 'Enter' && cursor) { event.preventDefault(); onNodeOpen(cursor); }
    else if (event.key === 'Escape') {
      event.preventDefault();
      if (help) setHelp(false);
      else if (cursor || locked) { setCursor(null); setLocked(null); }
      else onBack();
    }
    else if (event.key === '+' || event.key === '=') void zoomIn({duration: 200});
    else if (event.key === '-') void zoomOut({duration: 200});
    else if (event.key === '0') fit();
    else if (event.key === '?') setHelp(v => !v);
    else if (event.key === '/') { event.preventDefault(); document.querySelector<HTMLInputElement>('.hud-search input')?.focus(); }
  }

  const labels = !quiet || zoomedIn;
  const cursorName = cursor ? dataOf(cursor)?.qualified : '';
  return (
    <div className={'graph-stage' + (ring ? ' show-ring' : '')} tabIndex={0} role="application" onKeyDown={onKeyDown}
      onPointerDown={e => { byPointer.current = true; setRing(false); if (!(e.target as HTMLElement).closest('button')) e.currentTarget.focus({preventScroll: true}); }}
      onFocus={e => { if (e.target === e.currentTarget) setRing(!byPointer.current); byPointer.current = false; }}
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) { setCursor(null); setRing(false); } }}
      aria-label="Dependency graph. Arrow keys move between nodes, Enter opens one, Escape goes back.">
      <ReactFlow
        proOptions={{hideAttribution: true}}
        className={'impact-flow' + (focus || matched ? ' has-focus' : '') + (quiet ? ' is-quiet' : '') + (labels ? ' labels-on' : '') + (far ? ' lod-far' : '') + (onEdgeClick ? ' edges-clickable' : '')}
        nodes={shownNodes} edges={shownEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
        minZoom={0.2} maxZoom={1.25} zoomOnDoubleClick={false}
        nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} nodesFocusable={false} edgesFocusable={false}
        onNodeClick={(event, node) => {
          if (node.type !== 'map') return;
          if ((event.target as HTMLElement).closest('.map-node-open')) onNodeOpen(node.id); else activate(node.id);
        }}
        onEdgeClick={onEdgeClick ? (_, edge) => onEdgeClick(edge.id) : undefined}
        onNodeMouseEnter={(_, node) => { if (node.type === 'map') setHovered(node.id); }}
        onNodeMouseLeave={() => setHovered(null)}
        onPaneClick={() => { setHovered(null); setLocked(null); setCursor(null); }}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={2} color="var(--grid-dot)" />
      </ReactFlow>
      <span className="sr-only" role="status">{cursorName ? `${cursorName}. Press Enter to open.` : ''}</span>
      {!empty && (
        <div className="hud hud-zoom" role="group" aria-label="Canvas controls">
          <button aria-label="Zoom out" title="Zoom out (-)" onClick={() => void zoomOut({duration: 200})}><Minus size={15} /></button>
          <button aria-label="Zoom in" title="Zoom in (+)" onClick={() => void zoomIn({duration: 200})}><Plus size={15} /></button>
          <button aria-label="Fit map to view" title="Fit to view (0)" onClick={fit}><Maximize2 size={14} /></button>
          <button aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)" aria-expanded={help} onClick={() => setHelp(v => !v)}><Keyboard size={15} /></button>
        </div>
      )}
      {help && (
        <div className="hud hud-help" role="dialog" aria-label="Keyboard shortcuts">
          <dl>{SHORTCUTS.map(([keys, what]) => <div key={keys}><dt>{keys}</dt><dd>{what}</dd></div>)}</dl>
          <p>Click the canvas first so it has keyboard focus.</p>
        </div>
      )}
    </div>
  );
}
