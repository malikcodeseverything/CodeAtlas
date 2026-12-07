import {memo} from 'react';
import type {CSSProperties} from 'react';
import {useStore} from '@xyflow/react';
import type {Edge, EdgeProps} from '@xyflow/react';

export type EdgeShape = 'h-forward' | 'h-same' | 'h-back' | 'v-forward' | 'v-same' | 'v-back';

export type FlowEdgeData = {
  kind: string; shape: EdgeShape; title: string;
  drawFrom: 'source' | 'target'; enterDelay: number; entering: boolean;
  /** imports are dashed; a dashed edge fades in instead of drawing */
  dashed?: boolean;
  /** shift in px along the side each end attaches to, so links meeting one side never pile onto one point */
  sourceShift?: number;
  targetShift?: number;
  /** this arrowhead is shared with links of the other kind, so it is drawn in a neutral colour */
  mixedArrow?: boolean;
  /** sideways bow in px for links that skip rows, so they arc around the nodes in between */
  bow?: number;
  /** import statements or call sites behind this link, when the API reports it */
  count?: number;
};
export type FlowEdgeType = Edge<FlowEdgeData, 'flow'>;

/** The side each end attaches to, as the unit vector pointing out of that side. */
const SIDES: Record<EdgeShape, {out: [number, number]; into: [number, number]}> = {
  'h-forward': {out: [1, 0], into: [1, 0]},    // right side of the source, into the left side of the target
  'v-forward': {out: [0, 1], into: [0, 1]},    // bottom of the source, into the top of the target
  'h-same': {out: [1, 0], into: [-1, 0]},      // right side to right side
  'v-back': {out: [1, 0], into: [-1, 0]},
  'v-same': {out: [0, -1], into: [0, 1]},      // top to top
  'h-back': {out: [0, 1], into: [0, -1]},      // bottom to bottom
};
/** Whether an end's attachment point slides along x (top or bottom side) or along y (left or right side). */
export const slidesAlongX = (dir: [number, number]) => dir[0] === 0;

export const ARROW_LENGTH = 9;
export const ARROW_HALF_WIDTH = 4.5;

/**
 * Geometry for one link. Every link ends in a short straight run perpendicular to the target's side, so the
 * arrowhead sits on a straight piece of line and always points the way the line travels. The drawn line
 * stops at the arrowhead's base: nothing pokes through its tip. `scale` keeps arrowheads one size on screen.
 */
export function edgePath(shape: EdgeShape, sx: number, sy: number, tx: number, ty: number, bow = 0, labelAt = 0.5, scale = 1) {
  const {into} = SIDES[shape];
  const arrow = ARROW_LENGTH * scale, lead = arrow + 6 * scale;
  // The curve ends where the straight run begins; the line then runs on to the arrowhead's base.
  const ex = tx - into[0] * lead, ey = ty - into[1] * lead;
  const bx = tx - into[0] * arrow, by = ty - into[1] * arrow;
  let c1: [number, number], c2: [number, number];
  switch (shape) {
    case 'h-forward': { // left to right; a long link bows up or down past the columns it skips
      const d = Math.max(30, (ex - sx) * (bow ? 0.35 : 0.5));
      c1 = [sx + d, sy + bow * 1.6]; c2 = [ex - d, ey];
      break;
    }
    case 'v-forward': { // top to bottom; a long link bows sideways past the rows it skips
      const d = Math.max(26, (ey - sy) * (bow ? 0.35 : 0.5));
      c1 = [sx + bow * 1.6, sy + d]; c2 = [ex, ey - d];
      break;
    }
    case 'h-same': case 'v-back': { // both ends on the right: a bracket bowing out to the side
      const k = 34 + Math.min(90, Math.abs(ty - sy) * 0.22);
      c1 = [sx + k, sy]; c2 = [ex + k, ey];
      break;
    }
    case 'v-same': { // both ends on top: an arch over the row
      const k = 34 + Math.min(80, Math.abs(tx - sx) * 0.18);
      c1 = [sx, sy - k]; c2 = [ex, ey - k];
      break;
    }
    case 'h-back': { // a cycle pointing back left: loop underneath
      const k = 46 + Math.min(120, Math.abs(tx - sx) * 0.12);
      c1 = [sx, sy + k]; c2 = [ex, ey + k];
      break;
    }
  }
  const angle = Math.atan2(into[1], into[0]) * 180 / Math.PI;
  const t = labelAt, u = 1 - t, at = (a: number, b: number, c: number, d: number) => u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
  const mid: [number, number] = [at(sx, c1[0], c2[0], ex), at(sy, c1[1], c2[1], ey)];
  return {d: `M${sx},${sy} C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${ex},${ey} L${bx},${by}`, angle, mid, tip: [tx, ty] as [number, number]};
}

/** Busier links are drawn a little heavier, so they stand out without a label. */
export const weightOf = (count = 1) => (count >= 6 ? 3 : count >= 2 ? 2 : 1);

export const FlowEdge = memo(function FlowEdge({sourceX, sourceY, targetX, targetY, data}: EdgeProps<FlowEdgeType>) {
  // Arrowheads keep one size on screen: smaller in the canvas when zoomed in, larger when zoomed out.
  const scale = useStore(s => Math.round(Math.min(4, Math.max(0.8, 1 / s.transform[2])) * 10) / 10);
  if (!data) return null;
  const {out, into} = SIDES[data.shape];
  const ss = data.sourceShift || 0, ts = data.targetShift || 0;
  const sx = sourceX + (slidesAlongX(out) ? ss : 0), sy = sourceY + (slidesAlongX(out) ? 0 : ss);
  const tx = targetX + (slidesAlongX(into) ? ts : 0), ty = targetY + (slidesAlongX(into) ? 0 : ts);
  const {d, angle, mid} = edgePath(data.shape, sx, sy, tx, ty, data.bow || 0, 0.5, scale);
  const label = data.count && data.count > 1 ? data.count.toLocaleString() : '';
  const labelWidth = 12 + label.length * 6.4;
  const style = {'--edge-delay': `${data.enterDelay}ms`} as CSSProperties;
  // Dashes need real lengths, so a dashed edge fades in rather than drawing along its normalized length.
  const draw = data.entering ? (data.dashed ? ' fade' : ` draw draw-from-${data.drawFrom}`) : '';
  return (
    <g className={`flow-edge kind-${data.kind} weight-${weightOf(data.count)}${data.dashed ? ' is-dashed' : ''}`} style={style}>
      <path className="flow-edge-hit" d={d}><title>{data.title}</title></path>
      <path className={'flow-edge-line' + draw} d={d} pathLength={data.dashed ? undefined : 1} />
      <path className={'flow-edge-arrow' + (data.mixedArrow ? ' is-mixed' : '') + (data.entering ? ` arrive arrive-${data.dashed ? 'target' : data.drawFrom}` : '')}
        d={`M0,0 L${-ARROW_LENGTH * scale},${-ARROW_HALF_WIDTH * scale} L${-ARROW_LENGTH * scale},${ARROW_HALF_WIDTH * scale} Z`}
        transform={`translate(${tx},${ty}) rotate(${angle})`} />
      {label && (
        <g className="flow-edge-label" transform={`translate(${mid[0]},${mid[1]})`} aria-hidden="true">
          <rect x={-labelWidth / 2} y={-8} width={labelWidth} height={16} rx={8} />
          <text y={3.5} textAnchor="middle">{label}</text>
        </g>
      )}
    </g>
  );
});
