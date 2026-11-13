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
};
export type FlowEdgeType = Edge<FlowEdgeData, 'flow'>;

/** Returns the SVG path plus the angle (degrees) of the line where it meets its target. */
const towards = (fromX: number, fromY: number, x: number, y: number) => Math.atan2(y - fromY, x - fromX) * 180 / Math.PI;

export function edgePath(shape: EdgeShape, sx: number, sy: number, tx: number, ty: number, bow = 0) {
  switch (shape) {
    case 'h-forward': { // left to right; a long link bows up or down past the columns it skips
      const d = Math.max(36, (tx - sx) * (bow ? 0.3 : 0.5));
      return {d: `M${sx},${sy} C${sx + d},${sy + bow} ${tx - d},${ty + bow} ${tx},${ty}`, angle: bow ? towards(tx - d, ty + bow, tx, ty) : 0};
    }
    case 'v-forward': { // top to bottom; a long link bows sideways past the rows it skips
      const d = Math.max(30, (ty - sy) * (bow ? 0.3 : 0.5));
      return {d: `M${sx},${sy} C${sx + bow},${sy + d} ${tx + bow},${ty - d} ${tx},${ty}`, angle: bow ? towards(tx + bow, ty - d, tx, ty) : 90};
    }
    case 'h-same': case 'v-back': { // both ends on the right: a bracket bowing out to the side
      const k = 34 + Math.min(90, Math.abs(ty - sy) * 0.22);
      return {d: `M${sx},${sy} C${sx + k},${sy} ${tx + k},${ty} ${tx},${ty}`, angle: 180};
    }
    case 'v-same': { // both ends on top: an arch over the row
      const k = 34 + Math.min(80, Math.abs(tx - sx) * 0.18);
      return {d: `M${sx},${sy} C${sx},${sy - k} ${tx},${ty - k} ${tx},${ty}`, angle: 90};
    }
    case 'h-back': { // a cycle pointing back left: loop underneath
      const k = 46 + Math.min(120, Math.abs(tx - sx) * 0.12);
      return {d: `M${sx},${sy} C${sx},${sy + k} ${tx},${ty + k} ${tx},${ty}`, angle: -90};
    }
  }
}

export const FlowEdge = memo(function FlowEdge({sourceX, sourceY, targetX, targetY, data}: EdgeProps<FlowEdgeType>) {
  if (!data) return null;
  const o = data.offset || 0, across = data.shape.startsWith('h-') ? [0, o] : [o, 0];
  const sx = sourceX + across[0], sy = sourceY + across[1], tx = targetX + across[0], ty = targetY + across[1];
  const {d, angle} = edgePath(data.shape, sx, sy, tx, ty, data.bow || 0);
  const style = {'--edge-delay': `${data.enterDelay}ms`} as CSSProperties;
  // Dashes need real lengths, so a dashed edge fades in rather than drawing along its normalized length.
  const draw = data.entering ? (data.dashed ? ' fade' : ` draw draw-from-${data.drawFrom}`) : '';
  return (
    <g className={`flow-edge kind-${data.kind}${data.dashed ? ' is-dashed' : ''}`} style={style}>
      <path className="flow-edge-hit" d={d}><title>{data.title}</title></path>
      <path className={'flow-edge-line' + draw} d={d} pathLength={data.dashed ? undefined : 1} />
      <path className={'flow-edge-arrow' + (data.entering ? ` arrive arrive-${data.dashed ? 'target' : data.drawFrom}` : '')}
        d="M0,0 L-8,-4.2 L-8,4.2 Z" transform={`translate(${tx},${ty}) rotate(${angle})`} />
    </g>
  );
});
