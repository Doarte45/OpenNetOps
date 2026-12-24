/** The Nodes and Links of a Topology, as the store holds them and the
 *  `.onops` file saves them. */

import type { NetopsConfig } from "./netops";

/** One of a GNS3 node's ports: its name and where GNS3 addresses it. */
export interface Gns3Port {
  name: string;
  adapter_number: number;
  port_number: number;
}

/** Where a node lives on a GNS3 server. Set by the import, or by the GNS3
 *  sync once a node added on the canvas has been created there. */
export interface Gns3NodeMeta {
  project_id: string;
  /** Empty until the node exists in GNS3 (added on the canvas, not yet
   *  created). */
  node_id: string;
  template_id?: string | null;
  template_name?: string | null;
  /** Run state at import time; live state comes from polling. */
  status?: string | null;
  /** Why the importer picked this node's vendor (shown in the inspector). */
  vendor_reason?: string;
  /** Size of the node's GNS3 symbol, to convert positions. */
  width?: number;
  height?: number;
  /** Every port the node has. Its length is the most links it can take. */
  ports?: Gns3Port[];
}

export type ShapeKind = "rect" | "circle" | "text";

export interface OnopsShape {
  kind: ShapeKind;
  width: number;
  height: number;
  fill?: string;
  /** 0..1 alpha for the fill. Defaults to 0.12 when unset. */
  fillOpacity?: number;
  stroke?: string;
  /** 0..1 alpha for the stroke. Defaults to 1 when unset. */
  strokeOpacity?: number;
  strokeWidth?: number;
  /** Text content for text nodes; optional label for rect/circle. */
  text?: string;
  fontSize?: number;
  /** Text color. */
  color?: string;
}

export interface OnopsNode {
  id: string;
  name: string;
  kind: string; // SymbolKind.kind, or "shape-rect" | "shape-circle" | "text" for annotations
  node_type: string;
  x: number;
  y: number;
  netops?: NetopsConfig;
  /** Present only for annotation nodes (rect, circle, text). */
  shape?: OnopsShape;
  /** Present on nodes imported from a GNS3 project. */
  gns3?: Gns3NodeMeta;
}

export interface OnopsLink {
  id: string;
  source: string; // node id
  target: string; // node id
  /** React Flow handle id on the source node ("t"/"b"/"l"/"r"). */
  source_handle?: string;
  /** React Flow handle id on the target node. */
  target_handle?: string;
  /** Interface name on the source device (e.g. "GigabitEthernet0/0", "eth0"). */
  source_interface?: string;
  /** Interface name on the target device. */
  target_interface?: string;
  source_port?: number;
  target_port?: number;
  /** The GNS3 link this is, on a GNS3-linked topology. */
  gns3_link_id?: string;
}
