import {memo} from 'react';
import {Handle, Position} from '@xyflow/react';
import type {Node, NodeProps} from '@xyflow/react';
import type {MapRole} from '../graph';

export type MapNodeData = {
  name: string; qualified: string; location: string; path: string; role: MapRole;
  test: boolean; kind: string; unresolved: number; pulse: string;
};
export type MapFlowNode = Node<MapNodeData, 'map'>;
export type BandNodeData = {label: string; tone: string};
export type BandFlowNode = Node<BandNodeData, 'band'>;

/** One function or class on the map. Handles are invisible anchors for the custom edges. */
export const AstNode = memo(function AstNode({data}: NodeProps<MapFlowNode>) {
  // Handles sit on the unscaled shell so their measured positions stay exact while the card scales in.
  return (
    <div className="map-node-shell" title={`${data.qualified}, ${data.path}`}>
      <Handle type="target" position={Position.Left} id="l" isConnectable={false} />
      <Handle type="source" position={Position.Right} id="r" isConnectable={false} />
      <Handle type="target" position={Position.Right} id="rt" isConnectable={false} />
      <Handle type="source" position={Position.Bottom} id="b" isConnectable={false} />
      <Handle type="target" position={Position.Bottom} id="bt" isConnectable={false} />
      <Handle type="target" position={Position.Top} id="t" isConnectable={false} />
      <Handle type="source" position={Position.Top} id="ts" isConnectable={false} />
      <div className={`map-node role-${data.role}${data.test ? ' is-test' : ''}`}>
        <div className="map-node-name">
          {data.test && <span className="node-tag">test</span>}
          {data.kind === 'class' && <span className="node-tag">class</span>}
          <span className="map-node-label">{data.name}</span>
        </div>
        <div className="map-node-meta">
          <span className="map-node-location">{data.location}</span>
          {data.unresolved > 0 && <span className="map-node-unresolved">{data.unresolved} unresolved</span>}
        </div>
        {data.role === 'selected' && <span key={data.pulse} className="ripple-ring" aria-hidden="true" />}
      </div>
    </div>
  );
});

/** A depth zone behind a column, like the depth bands on a nautical chart. */
export const BandNode = memo(function BandNode({data}: NodeProps<BandFlowNode>) {
  return <div className={`map-band band-${data.tone}`}><span className="map-band-label">{data.label}</span></div>;
});
