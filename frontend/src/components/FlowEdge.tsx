import {memo} from 'react';
import type {CSSProperties} from 'react';
import type {Edge, EdgeProps} from '@xyflow/react';

export type EdgeShape = 'h-forward' | 'h-same' | 'h-back' | 'v-forward' | 'v-same' | 'v-back';

export type FlowEdgeData = {
  kind: string; shape: EdgeShape; title: string;
  drawFrom: 'source' | 'target'; enterDelay: number; entering: boolean;
  /** imports are dashed; a dashed edge fades in instead of drawing */
  dashed?: boolean;
  /** perpendicular shift in px, so an import and a call between the same pair stay distinct */
  offset?: number;
  /** sideways bow in px for links that skip rows, so they arc around the nodes in between */
  bow?: number;
  /** import statements or call sites behind this link, when the API reports it */
  count?: number;
};
export type FlowEdgeType = Edge<FlowEdgeData, 'flow'>;

const towards = (fromX: number, fromY: number, x: number, y: number) => Math.atan2(y - fromY, x - fromX) * 180 / Math.PI;

/** Returns the SVG path, the angle (degrees) of the line where it meets its target, and the curve's midpoint. */
export function edgePath(shape: EdgeShape, sx: number, sy: number, tx: number, ty: number, bow = 0, labelAt = 0.5) {
  let c1: [number, number], c2: [number, number], angle: number;
  switch (shape) {
    case 'h-forward': { // left to right; a long link bows up or down past the columns it skips
      const d = Math.max(36, (tx - sx) * (bow ? 0.3 : 0.5));
      c1 = [sx + d, sy + bow]; c2 = [tx - d, ty + bow]; angle = bow ? towards(tx - d, ty + bow, tx, ty) : 0;
      break;
    }
    case 'v-forward': { // top to bottom; a long link bows sideways past the rows it skips
      const d = Math.max(30, (ty - sy) * (bow ? 0.3 : 0.5));
      c1 = [sx + bow, sy + d]; c2 = [tx + bow, ty - d]; angle = bow ? towards(tx + bow, ty - d, tx, ty) : 90;
      break;
    }
    case 'h-same': case 'v-back': { // both ends on the right: a bracket bowing out to the side
      const k = 34 + Math.min(90, Math.abs(ty - sy) * 0.22);
      c1 = [sx + k, sy]; c2 = [tx + k, ty]; angle = 180;
      break;
    }
    case 'v-same': { // both ends on top: an arch over the row
      const k = 34 + Math.min(80, Math.abs(tx - sx) * 0.18);
      c1 = [sx, sy - k]; c2 = [tx, ty - k]; angle = 90;
      break;
    }
    case 'h-back': { // a cycle pointing back left: loop underneath
      const k = 46 + Math.min(120, Math.abs(tx - sx) * 0.12);
      c1 = [sx, sy + k]; c2 = [tx, ty + k]; angle = -90;
      break;
    }
  }
  const t = labelAt, u = 1 - t, at = (a: number, b: number, c: number, d: number) => u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
  const mid: [number, number] = [at(sx, c1[0], c2[0], tx), at(sy, c1[1], c2[1], ty)];
  return {d: `M${sx},${sy} C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${tx},${ty}`, angle, mid};
}

/** Busier links are drawn a little heavier, so they stand out without a label. */
export const weightOf = (count = 1) => (count >= 6 ? 3 : count >= 2 ? 2 : 1);

export const FlowEdge = memo(function FlowEdge({sourceX, sourceY, targetX, targetY, data}: EdgeProps<FlowEdgeType>) {
  if (!data) return null;
  const o = data.offset || 0, across = data.shape.startsWith('h-') ? [0, o] : [o, 0];
  const sx = sourceX + across[0], sy = sourceY + across[1], tx = targetX + across[0], ty = targetY + across[1];
  const {d, angle, mid} = edgePath(data.shape, sx, sy, tx, ty, data.bow || 0, o < 0 ? 0.36 : o > 0 ? 0.64 : 0.5); // a parallel pair keeps its two counts apart
  const label = data.count && data.count > 1 ? data.count.toLocaleString() : '';
  const labelWidth = 12 + label.length * 6.4;
  const style = {'--edge-delay': `${data.enterDelay}ms`} as CSSProperties;
  // Dashes need real lengths, so a dashed edge fades in rather than drawing along its normalized length.
  const draw = data.entering ? (data.dashed ? ' fade' : ` draw draw-from-${data.drawFrom}`) : '';
  return (
    <g className={`flow-edge kind-${data.kind} weight-${weightOf(data.count)}${data.dashed ? ' is-dashed' : ''}`} style={style}>
      <path className="flow-edge-hit" d={d}><title>{data.title}</title></path>
      <path className={'flow-edge-line' + draw} d={d} pathLength={data.dashed ? undefined : 1} />
      <path className={'flow-edge-arrow' + (data.entering ? ` arrive arrive-${data.dashed ? 'target' : data.drawFrom}` : '')}
        d="M0,0 L-8,-4.2 L-8,4.2 Z" transform={`translate(${tx},${ty}) rotate(${angle})`} />
      {label && (
        <g className="flow-edge-label" transform={`translate(${mid[0]},${mid[1]})`} aria-hidden="true">
          <rect x={-labelWidth / 2} y={-8} width={labelWidth} height={16} rx={8} />
          <text y={3.5} textAnchor="middle">{label}</text>
        </g>
      )}
    </g>
  );
});
