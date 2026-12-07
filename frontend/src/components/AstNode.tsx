import {memo} from 'react';
import {Handle, Position} from '@xyflow/react';
import type {Node, NodeProps} from '@xyflow/react';
import {Box, FileCode, FlaskConical, Folder, SquareFunction} from 'lucide-react';
import type {MapRole} from '../graph';
import type {Layer} from '../layers';

export type MapNodeData = {
  name: string; qualified: string; location: string; path: string; role: MapRole;
  test: boolean; kind: string; pulse: string;
  /** short metric on the right of the first row, such as "19 files" or "d=2" */
  pill?: string;
  /** set on a hub: how many of the files shown use it. Their links are folded into this number. */
  hub?: number;
  /** hops from the focused node, for nodes a change could reach */
  distance?: number;
  /** calls or imports in this node that static analysis could not resolve */
  warn?: number;
  /** architectural layer guessed from the path, on the project map */
  layer?: Layer | null;
};
export type MapFlowNode = Node<MapNodeData, 'map'>;
export type BandNodeData = {label: string; tone: string};
export type BandFlowNode = Node<BandNodeData, 'band'>;

const LAYER_NAMES: Record<Layer, string> = {api: 'API', service: 'service', data: 'data', ui: 'UI', config: 'config', util: 'utility', test: 'test'};

/** The accent bar: what the node is, or, for nodes a change can reach, how far away it is. */
export function toneOf(data: MapNodeData) {
  if (data.role === 'selected') return 'focus';
  if (data.test) return 'test';
  if (data.role === 'caller') return (data.distance ?? 1) <= 1 ? 'direct' : 'transitive';
  if (data.layer) return 'layer-' + data.layer;
  return data.kind === 'directory' ? 'dir' : data.kind === 'file' ? 'file' : 'symbol';
}

const iconOf = (data: MapNodeData) =>
  data.test ? FlaskConical : data.kind === 'directory' ? Folder : data.kind === 'file' ? FileCode : data.kind === 'class' ? Box : SquareFunction;

/** One folder, file, function or class on the map. Handles are invisible anchors for the custom edges. */
export const AstNode = memo(function AstNode({data}: NodeProps<MapFlowNode>) {
  const Icon = iconOf(data);
  // Handles sit on the unscaled shell so their measured positions stay exact while the card scales in.
  return (
    <div className="map-node-shell" title={`${data.qualified}${data.layer ? `, ${LAYER_NAMES[data.layer]} layer` : ''}`}>
      <Handle type="target" position={Position.Left} id="l" isConnectable={false} />
      <Handle type="source" position={Position.Right} id="r" isConnectable={false} />
      <Handle type="target" position={Position.Right} id="rt" isConnectable={false} />
      <Handle type="source" position={Position.Bottom} id="b" isConnectable={false} />
      <Handle type="target" position={Position.Bottom} id="bt" isConnectable={false} />
      <Handle type="target" position={Position.Top} id="t" isConnectable={false} />
      <Handle type="source" position={Position.Top} id="ts" isConnectable={false} />
      <div className={`map-node tone-${toneOf(data)} role-${data.role}${data.kind === 'directory' ? ' is-folder' : ''}${data.warn ? ' has-warn' : ''}`}>
        <div className="map-node-top">
          <Icon size={14} className="map-node-icon" aria-hidden="true" />
          <span className="map-node-label">{data.name}</span>
          {data.test ? <span className="map-node-pill is-test">TEST</span>
            : data.hub ? <span className="map-node-pill is-hub" title="Links into this file are folded. Point at it to show them.">used by {data.hub}</span>
            : data.pill && <span className="map-node-pill">{data.pill}</span>}
          {data.kind === 'directory' && <span className="map-node-pill map-node-open">Open</span>}
        </div>
        <div className="map-node-bottom">
          <span className="map-node-location">{data.location}</span>
          {!!data.warn && <span className="map-node-warn" title={`${data.warn} unresolved ${data.warn === 1 ? 'call or import' : 'calls or imports'}`}><i aria-hidden="true" />{data.warn}</span>}
        </div>
        {data.role === 'selected' && <span key={data.pulse} className="ripple-ring" aria-hidden="true" />}
      </div>
    </div>
  );
});

/** A labelled zone behind a column: how many steps its nodes are from the focused one. */
export const BandNode = memo(function BandNode({data}: NodeProps<BandFlowNode>) {
  return <div className={`map-band band-${data.tone}`}><span className="map-band-label">{data.label}</span></div>;
});
