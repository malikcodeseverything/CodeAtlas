import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {Edge, Node} from '@xyflow/react';

/** cubic-bezier(x1, y1, x2, y2) as a function of progress, solved with Newton's method. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
  const slopeX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (x: number) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const error = sampleX(t) - x, slope = slopeX(t);
      if (Math.abs(error) < 1e-5 || Math.abs(slope) < 1e-6) break;
      t -= error / slope;
    }
    return sampleY(Math.min(1, Math.max(0, t)));
  };
}

/** A quick takeoff and a long settle. Shared by nodes and the camera so they move as one. */
export const glide = cubicBezier(0.22, 1, 0.36, 1);
export const MOVE_MS = 560;   // filters, paging and re-centring within a level
export const LEVEL_MS = 640;  // moving between the project, file and symbol levels
export const EDGE_DELAY_MS = 320; // new edges wait until nodes are close to where they will rest
const ENTER_MS = 360;
const EXIT_MS = 220;
const FADE_MS = 120; // the only motion left when movement is reduced or the graph is too large to tween
const ENTER_SPREAD = 0.35; // entering nodes start 35% of the way from their anchor

export function usePrefersReducedMotion() {
  const query = typeof window !== 'undefined' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const [reduced, setReduced] = useState(!!query?.matches);
  useEffect(() => {
    if (!query) return;
    const update = () => setReduced(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [query]);
  return reduced;
}

type Frame = {x: number; y: number; w: number; h: number; o: number; s: number};
type Track = {from: Frame; to: Frame; delay: number; dur: number; remove: boolean};

export type MotionItem = {
  id: string; type: string; zIndex: number;
  x: number; y: number; w: number; h: number;
  data: Record<string, unknown>;
  /** ms to wait before an entering item appears */
  enterDelay: number;
  /** an item this one grows out of when it first appears */
  anchorId?: string;
};
export type MotionEdge = Edge & {data: Record<string, unknown> & {enterDelay: number}};

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Interpolates node frames on every animation frame. Because positions change inside
 * React Flow's own node state, edges are recomputed from the live positions and stay
 * attached while nodes glide, fade in and fade out.
 */
export function useMapTransition(items: MotionItem[], edges: MotionEdge[], instant: boolean, moveMs = MOVE_MS) {
  const live = useRef(new Map<string, Frame>());
  const tracks = useRef(new Map<string, Track>());
  const meta = useRef(new Map<string, MotionItem>());
  const edgeState = useRef(new Map<string, MotionEdge & {exitAt?: number}>());
  const started = useRef(0);
  const raf = useRef(0);
  const [frame, setFrame] = useState<{nodes: Node[]; edges: Edge[]}>({nodes: [], edges: []});

  const render = useCallback((now: number) => {
    const elapsed = now - started.current;
    let running = false;
    for (const [id, track] of tracks.current) {
      const p = track.dur <= 0 ? 1 : Math.min(1, Math.max(0, (elapsed - track.delay) / track.dur));
      const e = glide(p);
      const f = track.from, t = track.to;
      live.current.set(id, {x: lerp(f.x, t.x, e), y: lerp(f.y, t.y, e), w: lerp(f.w, t.w, e), h: lerp(f.h, t.h, e), o: lerp(f.o, t.o, e), s: lerp(f.s, t.s, e)});
      if (p < 1) running = true;
      else if (track.remove) { tracks.current.delete(id); live.current.delete(id); meta.current.delete(id); }
    }
    for (const [id, edge] of edgeState.current) {
      if (edge.exitAt !== undefined && now >= edge.exitAt) edgeState.current.delete(id);
      else if (edge.exitAt !== undefined) running = true;
    }
    const nodes: Node[] = [];
    for (const [id, item] of meta.current) {
      const f = live.current.get(id);
      if (!f) continue;
      nodes.push({
        id, type: item.type, position: {x: f.x, y: f.y}, data: item.data, zIndex: item.zIndex,
        draggable: false, connectable: false, selectable: false, focusable: false,
        width: f.w, height: f.h,
        // Without `measured`, React Flow drops the node's handle positions on every new object and edges vanish mid-move.
        measured: {width: f.w, height: f.h},
        style: {width: f.w, height: f.h, opacity: f.o, ['--enter-scale' as string]: f.s.toFixed(4), pointerEvents: f.o < 0.6 ? 'none' : undefined},
      });
    }
    nodes.sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));
    const present = new Set(nodes.map(n => n.id));
    const visibleEdges = [...edgeState.current.values()].filter(e => present.has(e.source) && present.has(e.target));
    setFrame({nodes, edges: visibleEdges});
    raf.current = running ? requestAnimationFrame(render) : 0;
  }, []);

  useLayoutEffect(() => {
    cancelAnimationFrame(raf.current);
    const now = performance.now();
    const next = new Map(items.map(i => [i.id, i]));
    const newTracks = new Map<string, Track>();
    for (const item of items) {
      const to: Frame = {x: item.x, y: item.y, w: item.w, h: item.h, o: 1, s: 1};
      // Whatever a node is doing right now (gliding, fading in, even fading out) is where it continues from,
      // so an interrupted transition retargets without a jump.
      const current = live.current.get(item.id);
      if (current && instant) {
        newTracks.set(item.id, {from: {...to, o: current.o}, to, delay: 0, dur: current.o < 1 ? FADE_MS : 0, remove: false});
      } else if (current) {
        newTracks.set(item.id, {from: current, to, delay: 0, dur: moveMs, remove: false});
      } else if (instant) {
        const from: Frame = {...to, o: 0};
        newTracks.set(item.id, {from, to, delay: 0, dur: FADE_MS, remove: false});
        live.current.set(item.id, from);
      } else {
        const anchor = item.anchorId ? (live.current.get(item.anchorId) || next.get(item.anchorId)) : undefined;
        const from: Frame = anchor
          ? {...to, x: lerp(anchor.x, to.x, ENTER_SPREAD), y: lerp(anchor.y, to.y, ENTER_SPREAD), o: 0, s: 0.94}
          : {...to, o: 0, s: 0.94};
        newTracks.set(item.id, {from, to, delay: item.enterDelay, dur: ENTER_MS, remove: false});
        live.current.set(item.id, from);
      }
      meta.current.set(item.id, item);
    }
    for (const [id, current] of live.current) {
      if (next.has(id)) continue;
      newTracks.set(id, {from: current, to: {...current, o: 0, s: instant ? current.s : 0.94}, delay: 0, dur: instant ? FADE_MS : EXIT_MS, remove: true});
    }
    tracks.current = newTracks;

    const incoming = new Map(edges.map(e => [e.id, e]));
    for (const [id, edge] of edgeState.current) {
      if (!incoming.has(id) && edge.exitAt === undefined) {
        edgeState.current.set(id, {...edge, className: (edge.className || '') + ' exiting', exitAt: now + (instant ? FADE_MS : EXIT_MS)});
      }
    }
    for (const edge of edges) {
      const previous = edgeState.current.get(edge.id);
      // A persisting edge keeps its original entrance so it is never redrawn.
      const entrance = previous && previous.exitAt === undefined
        ? {enterDelay: previous.data.enterDelay, entering: previous.data.entering, drawFrom: previous.data.drawFrom}
        : {enterDelay: instant ? 0 : edge.data.enterDelay, entering: !instant};
      edgeState.current.set(edge.id, {...edge, data: {...edge.data, ...entrance}});
    }
    started.current = now;
    render(now);
    return () => cancelAnimationFrame(raf.current);
  }, [items, edges, instant, moveMs, render]);

  return frame;
}
