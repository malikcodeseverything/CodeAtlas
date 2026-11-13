import {useEffect, useMemo, useRef, useState} from 'react';
import {ReactFlow, useReactFlow, useStore} from '@xyflow/react';
import {Maximize2} from 'lucide-react';
import type {BandLayout, EdgeRoute, Orientation, Placement} from '../graph';
import {fitZoom, NODE_H, NODE_W, place} from '../graph';
import {AstNode, BandNode} from './AstNode';
import type {MapNodeData} from './AstNode';
import {FlowEdge} from './FlowEdge';
import {glide, MOVE_MS, useMapTransition, usePrefersReducedMotion} from '../motion';
import type {MotionEdge, MotionItem} from '../motion';

const nodeTypes = {map: AstNode, band: BandNode};
const edgeTypes = {flow: FlowEdge};
const HANDLES = {
  horizontal: {forward: ['r', 'l'], same: ['r', 'rt'], back: ['b', 'bt']},
  vertical: {forward: ['b', 't'], same: ['ts', 't'], back: ['r', 'rt']},
} as const;
const SWITCH_MARGIN = 1.12; // only change orientation when the other one is clearly more legible
const ANIMATION_LIMIT = 140;

/** Links that skip rows arc out to alternating sides so they don't run through the nodes in between. */
export function bowFor(id: string, span: number) {
  if (span <= 1) return 0;
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) | 0;
  return (hash & 1 ? 1 : -1) * Math.min(80 + (span - 2) * 40, 280);
}

/** A node on any map level. `wave` is the ripple ring it appears in (0 = immediately). */
export type CanvasNode = {id: string; col: number; slot: number; wave: number; anchorId?: string; data: MapNodeData};
export type CanvasEdge = {
  id: string; source: string; target: string; route: EdgeRoute; kind: string; title: string;
  drawFrom: 'source' | 'target'; wave: number; dashed?: boolean; offset?: number;
};
export type CanvasGraph = {key: string; nodes: CanvasNode[]; edges: CanvasEdge[]; bands: BandLayout[]; maxWave: number};

type Props = {
  graph: CanvasGraph;
  onNodeClick: (id: string) => void;
  onEdgeClick?: (id: string) => void;
  selectedEdge?: string | null;
};

/** Animated, auto-oriented graph used by the project map, file view and symbol view. */
export function GraphView({graph, onNodeClick, onEdgeClick, selectedEdge}: Props) {
  const reduced = usePrefersReducedMotion();
  const {fitBounds} = useReactFlow();
  const width = useStore(s => s.width), height = useStore(s => s.height);
  const ready = width > 0 && height > 0;
  const [hovered, setHovered] = useState<string | null>(null);
  const instant = reduced || graph.nodes.length > ANIMATION_LIMIT;
  const empty = graph.nodes.length === 0;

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
    const step = Math.min(210, 900 / Math.max(1, graph.maxWave));
    const ripple = (wave: number) => 90 + Math.max(0, wave - 1) * step;
    const items: MotionItem[] = [
      ...placement.bands.map(b => ({
        id: b.id, type: 'band', zIndex: -1, x: b.x, y: b.y, w: b.width, h: b.height,
        data: {label: b.label, tone: b.tone},
        enterDelay: b.tone === 'selected' ? 0 : b.tone === 'callee' ? 120 : ripple(b.distance) + 40,
      })),
      ...placement.nodes.map(n => ({
        id: n.id, type: 'map', zIndex: 1, x: n.x, y: n.y, w: NODE_W, h: NODE_H, data: n.data,
        enterDelay: n.wave === 0 ? 0 : ripple(n.wave) + 170, anchorId: n.anchorId,
      })),
    ];
    const orientation = placement.orientation;
    const colOf = new Map(graph.nodes.map(n => [n.id, n.col]));
    const edges: MotionEdge[] = graph.edges.map(e => {
      const span = e.route === 'forward' ? (colOf.get(e.target) ?? 0) - (colOf.get(e.source) ?? 0) : 1;
      const [sourceHandle, targetHandle] = HANDLES[orientation][e.route];
      return {
        id: e.id, source: e.source, target: e.target, type: 'flow', sourceHandle, targetHandle, zIndex: 0,
        data: {
          kind: e.kind, shape: `${orientation === 'horizontal' ? 'h' : 'v'}-${e.route}`, title: e.title,
          drawFrom: e.drawFrom, entering: true, enterDelay: ripple(e.wave), dashed: !!e.dashed, offset: e.offset || 0, bow: bowFor(e.id, span),
        },
      };
    });
    return {items, edges};
  }, [graph, placement]);

  const frame = useMapTransition(items, edges, instant);

  // Move the camera with the nodes, on the same curve and duration. Pure resizes snap.
  const lastFit = useRef('');
  useEffect(() => {
    if (!ready || empty) return;
    const key = graph.key + '|' + placement.orientation + '|' + graph.nodes.length;
    const animate = lastFit.current !== '' && lastFit.current !== key && !instant;
    lastFit.current = key;
    void fitBounds(placement.bounds, {padding: 0.16, duration: animate ? MOVE_MS : 0, ease: glide});
  }, [placement, graph, ready, empty, instant, fitBounds]);

  const shownEdges = useMemo(() => frame.edges.map(e => {
    const classes = [e.className || ''];
    if (e.id === selectedEdge) classes.push('is-selected');
    if (hovered) classes.push(e.source === hovered || e.target === hovered ? 'is-highlighted' : 'is-dimmed');
    return classes.length > 1 ? {...e, className: classes.join(' ')} : e;
  }), [frame.edges, hovered, selectedEdge]);

  return (
    <>
      <ReactFlow
        proOptions={{hideAttribution: true}}
        className={'impact-flow' + (hovered ? ' has-hover' : '') + (onEdgeClick ? ' edges-clickable' : '')}
        nodes={frame.nodes} edges={shownEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
        minZoom={0.2} maxZoom={1.25} zoomOnDoubleClick={false}
        nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} nodesFocusable={false} edgesFocusable={false}
        onNodeClick={(_, node) => { if (node.type === 'map') onNodeClick(node.id); }}
        onEdgeClick={onEdgeClick ? (_, edge) => onEdgeClick(edge.id) : undefined}
        onNodeMouseEnter={(_, node) => { if (node.type === 'map') setHovered(node.id); }}
        onNodeMouseLeave={() => setHovered(null)}
        onPaneClick={() => setHovered(null)}
      />
      {!empty && (
        <button className="icon-button map-fit" aria-label="Fit map to view" title="Fit to view"
          onClick={() => void fitBounds(placement.bounds, {padding: 0.16, duration: MOVE_MS, ease: glide})}><Maximize2 size={15} /></button>
      )}
    </>
  );
}
