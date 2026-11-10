import {useEffect, useMemo, useRef, useState} from 'react';
import {ReactFlow, ReactFlowProvider, Background, BackgroundVariant, Controls, useReactFlow, useStore} from '@xyflow/react';
import type {Depth, Project} from '../types';
import {isTest} from '../types';
import type {MapLayout, Orientation, Placement} from '../graph';
import {fitZoom, NODE_H, NODE_W, place} from '../graph';
import {AstNode, BandNode} from './AstNode';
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

type Props = {
  project: Project | null; layout: MapLayout; selected: string; depth: Depth;
  onSelect: (id: string) => void; onDepth: (depth: Depth) => void;
  onUpload: () => void; onExample: () => void; busy: boolean;
};

export function DependencyCanvas(p: Props) {
  const chosen = p.project?.symbols.find(s => s.id === p.selected);
  return (
    <section className="map-pane" aria-label="Impact map">
      <div className="pane-heading map-heading">
        <div className="map-title">
          <h2>{chosen ? <>What depends on <code>{chosen.name}</code></> : p.project ? 'Calls across the whole project' : 'Impact map'}</h2>
          {chosen && <span className="map-subtitle">{chosen.file}, line {chosen.line}</span>}
        </div>
        {chosen && (
          <div className="segmented" role="group" aria-label="How far to follow callers">
            <button aria-pressed={p.depth === 'direct'} onClick={() => p.onDepth('direct')}>Direct callers</button>
            <button aria-pressed={p.depth === 'transitive'} onClick={() => p.onDepth('transitive')}>All callers</button>
          </div>
        )}
      </div>
      <div className="map-body">
        {p.project
          ? <ReactFlowProvider><MapView key={p.project.id} project={p.project} layout={p.layout} onSelect={p.onSelect} /></ReactFlowProvider>
          : <div className="map-empty">
              <h3>Open a Python project to map it</h3>
              <p>CodeAtlas reads the source without running it, then shows which functions depend on the one you pick.</p>
              <div className="map-empty-actions">
                <button className="button primary" onClick={p.onUpload} disabled={p.busy}>Upload ZIP</button>
                <button className="button" onClick={p.onExample} disabled={p.busy}>Open example project</button>
              </div>
              <small>Up to 10 MB of Python source. Reports send relevant code to Google Gemini, so only upload code you’re allowed to share.</small>
            </div>}
        {p.project && <MapCaption project={p.project} layout={p.layout} name={chosen?.name} />}
      </div>
      <div className="map-legend" aria-label="Legend">
        <span><i className="swatch line-impact" />Calls toward the selection</span>
        <span><i className="swatch line-call" />Called by the selection</span>
        <span><i className="swatch box-callee" />Callee</span>
        <span><i className="swatch text-unresolved">2</i>Unresolved calls can hide callers</span>
      </div>
    </section>
  );
}

function MapCaption({project, layout, name}: {project: Project; layout: MapLayout; name?: string}) {
  let text = '';
  if (layout.mode === 'empty' && !name) {
    text = layout.hidden > 0
      ? `${layout.hidden} connected functions are too many to draw at once. Pick one from the file list to map what depends on it.`
      : 'No resolved calls between functions in this project. Pick a function from the file list to inspect it.';
  } else if (layout.mode === 'focus' && layout.nodes.filter(n => n.role === 'caller').length === 0) {
    text = `Nothing in this project calls ${name}. That isn’t proof it’s unused: entry points, dynamic calls and code outside the upload aren’t visible to static analysis.`;
  } else if (layout.hidden > 0) {
    text = layout.mode === 'focus'
      ? `${layout.hidden} more ${layout.hidden === 1 ? 'caller isn’t' : 'callers aren’t'} drawn. The full list is in the report.`
      : `${layout.hidden} ${layout.hidden === 1 ? 'function has' : 'functions have'} no resolved calls, so ${layout.hidden === 1 ? 'it isn’t' : 'they aren’t'} drawn.`;
  }
  if (!text || project.symbols.length === 0) return null;
  return <p className={'map-caption' + (layout.mode === 'empty' ? ' centred' : '')}>{text}</p>;
}

function MapView({project, layout, onSelect}: {project: Project; layout: MapLayout; onSelect: (id: string) => void}) {
  const reduced = usePrefersReducedMotion();
  const {fitBounds} = useReactFlow();
  const width = useStore(s => s.width), height = useStore(s => s.height);
  const ready = width > 0 && height > 0;
  const [hovered, setHovered] = useState<string | null>(null);
  const instant = reduced || layout.nodes.length > ANIMATION_LIMIT;

  // Pick the orientation that fits this pane at the larger zoom, with hysteresis.
  const orientationRef = useRef<Orientation | null>(null);
  const placement: Placement = useMemo(() => {
    const horizontal = place(layout, 'horizontal'), vertical = place(layout, 'vertical');
    if (!ready || layout.mode === 'empty') return orientationRef.current === 'vertical' ? vertical : horizontal;
    const zh = Math.min(1.25, fitZoom(horizontal.bounds, width, height)), zv = Math.min(1.25, fitZoom(vertical.bounds, width, height));
    let next = orientationRef.current ?? (zv > zh ? 'vertical' : 'horizontal');
    if (zv > zh * SWITCH_MARGIN) next = 'vertical';
    else if (zh > zv * SWITCH_MARGIN) next = 'horizontal';
    orientationRef.current = next;
    return next === 'vertical' ? vertical : horizontal;
  }, [layout, ready, width, height]);

  const {items, edges} = useMemo(() => {
    const step = Math.min(210, 900 / Math.max(1, layout.maxDistance));
    const ripple = (distance: number) => 90 + Math.max(0, distance - 1) * step;
    const byId = new Map(layout.nodes.map(n => [n.id, n]));
    const unresolved = new Map<string, number>();
    for (const u of project.unresolved) unresolved.set(u.source, (unresolved.get(u.source) || 0) + 1);

    const anchorOf = (id: string) => {
      const node = byId.get(id)!;
      if (node.role === 'callee') return layout.nodes.find(n => n.role === 'selected')?.id;
      if (node.role === 'caller') {
        const towardSelection = layout.edges.find(e => e.source === id && (byId.get(e.target)?.distance ?? -1) === node.distance - 1);
        return towardSelection?.target;
      }
      return undefined;
    };

    const items: MotionItem[] = [
      ...placement.bands.map(b => ({
        id: b.id, type: 'band', zIndex: -1, x: b.x, y: b.y, w: b.width, h: b.height,
        data: {label: b.label, tone: b.tone},
        enterDelay: b.tone === 'selected' ? 0 : b.tone === 'callee' ? 120 : ripple(b.distance) + 40,
      })),
      ...placement.nodes.map(n => ({
        id: n.id, type: 'map', zIndex: 1, x: n.x, y: n.y, w: NODE_W, h: NODE_H,
        data: {
          name: n.symbol.name, qualified: n.symbol.qualified_name, location: `${n.symbol.file.split('/').pop()}:${n.symbol.line}`, path: `${n.symbol.file}:${n.symbol.line}`,
          role: n.role, test: isTest(n.symbol), kind: n.symbol.kind, unresolved: unresolved.get(n.id) || 0, pulse: layout.key,
        },
        enterDelay: n.role === 'selected' ? 0 : n.role === 'callee' ? 200 : ripple(layout.mode === 'overview' ? n.col + 1 : n.distance) + 170,
        anchorId: anchorOf(n.id),
      })),
    ];

    const name = (id: string) => byId.get(id)?.symbol.name || id;
    const edges: MotionEdge[] = layout.edges.map(e => {
      const [sourceHandle, targetHandle] = HANDLES[placement.orientation][e.route];
      const lines = e.lines.length > 1 ? `lines ${e.lines.join(', ')}` : `line ${e.lines[0]}`;
      const file = byId.get(e.source)?.symbol.file;
      return {
        id: e.id, source: e.source, target: e.target, type: 'flow', sourceHandle, targetHandle, zIndex: 0,
        data: {
          kind: e.kind, shape: `${placement.orientation === 'horizontal' ? 'h' : 'v'}-${e.route}`, title: `${name(e.source)} calls ${name(e.target)} (${file}, ${lines})`,
          drawFrom: e.kind === 'impact' ? 'target' : 'source', entering: true,
          enterDelay: e.kind === 'call' ? 120 : ripple(e.distance),
        },
      };
    });
    return {items, edges};
  }, [layout, placement, project]);

  const frame = useMapTransition(items, edges, instant);

  // Move the camera with the nodes, on the same curve and duration. Pure resizes snap.
  const lastFit = useRef('');
  useEffect(() => {
    if (!ready || layout.mode === 'empty') return;
    const key = layout.key + '|' + placement.orientation + '|' + layout.nodes.length;
    const animate = lastFit.current !== '' && lastFit.current !== key && !instant;
    lastFit.current = key;
    void fitBounds(placement.bounds, {padding: 0.16, duration: animate ? MOVE_MS : 0, ease: glide});
  }, [placement, layout, ready, instant, fitBounds]);

  const shownEdges = useMemo(() => frame.edges.map(e => {
    if (!hovered) return e;
    const touches = e.source === hovered || e.target === hovered;
    return {...e, className: `${e.className || ''} ${touches ? 'is-highlighted' : 'is-dimmed'}`};
  }), [frame.edges, hovered]);

  return (
    <ReactFlow
      className={'impact-flow' + (hovered ? ' has-hover' : '')}
      nodes={frame.nodes} edges={shownEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
      minZoom={0.2} maxZoom={1.25} zoomOnDoubleClick={false}
      nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} nodesFocusable={false} edgesFocusable={false}
      onNodeClick={(_, node) => { if (node.type === 'map') onSelect(node.id); }}
      onNodeMouseEnter={(_, node) => { if (node.type === 'map') setHovered(node.id); }}
      onNodeMouseLeave={() => setHovered(null)}
      onPaneClick={() => setHovered(null)}
    >
      <Background variant={BackgroundVariant.Lines} gap={160} color="#DCE7EB" lineWidth={1} />
      <Controls showInteractive={false} position="bottom-right" fitViewOptions={{padding: 0.16, duration: MOVE_MS, ease: glide}} />
    </ReactFlow>
  );
}
