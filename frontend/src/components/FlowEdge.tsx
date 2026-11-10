import {memo} from 'react';
import type {CSSProperties} from 'react';
import type {Edge, EdgeProps} from '@xyflow/react';
import type {EdgeKind} from '../graph';

export type EdgeShape = 'h-forward' | 'h-same' | 'h-back' | 'v-forward' | 'v-same' | 'v-back';

export type FlowEdgeData = {
  kind: EdgeKind; shape: EdgeShape; title: string;
  drawFrom: 'source' | 'target'; enterDelay: number; entering: boolean;
};
export type FlowEdgeType = Edge<FlowEdgeData, 'flow'>;

/** Returns the SVG path plus the angle (degrees) of the line where it meets its target. */
export function edgePath(shape: EdgeShape, sx: number, sy: number, tx: number, ty: number) {
  switch (shape) {
    case 'h-forward': { // left to right
      const d = Math.max(36, (tx - sx) * 0.5);
      return {d: `M${sx},${sy} C${sx + d},${sy} ${tx - d},${ty} ${tx},${ty}`, angle: 0};
    }
    case 'v-forward': { // top to bottom
      const d = Math.max(30, (ty - sy) * 0.5);
      return {d: `M${sx},${sy} C${sx},${sy + d} ${tx},${ty - d} ${tx},${ty}`, angle: 90};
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
  const {d, angle} = edgePath(data.shape, sourceX, sourceY, targetX, targetY);
  const style = {'--edge-delay': `${data.enterDelay}ms`} as CSSProperties;
  const draw = data.entering ? ` draw draw-from-${data.drawFrom}` : '';
  return (
    <g className={`flow-edge kind-${data.kind}`} style={style}>
      <path className="flow-edge-hit" d={d}><title>{data.title}</title></path>
      <path className={'flow-edge-line' + draw} d={d} pathLength={1} />
      <path className={'flow-edge-arrow' + (data.entering ? ` arrive arrive-${data.drawFrom}` : '')}
        d="M0,0 L-8,-4.2 L-8,4.2 Z" transform={`translate(${targetX},${targetY}) rotate(${angle})`} />
    </g>
  );
});
