/** Parameter schemas of the agent's diagram tools that depend on nothing
 *  but TypeBox (the rest live in tools.ts beside the palette they use). */

import { Type } from "typebox";

export const positionSchema = Type.Object(
  {
    x: Type.Number(),
    y: Type.Number(),
  },
  {
    description:
      "Approximate centre of the node in a reference picture, x to the right and y downward. " +
      "Use one unit for both axes (e.g. estimated image pixels) so the aspect ratio holds; " +
      "only relative placement matters — the canvas is scaled and de-overlapped automatically.",
  },
);

export const linkSpecSchema = Type.Object({
  source: Type.String({ description: "Source node name" }),
  target: Type.String({ description: "Target node name" }),
  source_interface: Type.Optional(Type.String()),
  target_interface: Type.Optional(Type.String()),
});

export const layoutDirSchema = Type.Optional(
  Type.Union([Type.Literal("LR"), Type.Literal("TB")], {
    description: "Layout direction: LR (left-to-right) or TB (top-to-bottom). Default LR.",
  }),
);

export const addLinksParams = Type.Object({
  links: Type.Array(linkSpecSchema, { minItems: 1 }),
});

export const removeItemsParams = Type.Object({
  nodes: Type.Optional(Type.Array(Type.String(), { description: "Node names to remove. Incident links are removed too." })),
  links: Type.Optional(
    Type.Array(
      Type.Object({ source: Type.String(), target: Type.String() }),
      { description: "Links to remove, identified by endpoint names (order-insensitive)." },
    ),
  ),
});

export const updateNodeParams = Type.Object({
  name: Type.String({ description: "Current node name" }),
  patch: Type.Object({
    new_name: Type.Optional(Type.String()),
    vendor: Type.Optional(Type.String()),
    simulated: Type.Optional(Type.Boolean({ description: "Whether the Simulator answers its commands (VyOS, Cisco IOS and VPCS only)" })),
    mgmt_ip: Type.Optional(Type.String()),
    tags: Type.Optional(Type.Array(Type.String())),
  }),
});

export const relayoutParams = Type.Object({ direction: layoutDirSchema });

export const arrangeNodesParams = Type.Object({
  positions: Type.Array(
    Type.Object({
      name: Type.String({ description: "Node name" }),
      x: Type.Number(),
      y: Type.Number(),
    }),
    {
      minItems: 2,
      description:
        "Where each node should sit relative to the others, x to the right and y downward, " +
        "in any one unit (e.g. a 0-100 grid). Only relative placement matters. Nodes not listed stay put.",
    },
  ),
});
