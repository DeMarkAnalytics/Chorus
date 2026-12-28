import { hierarchy, tree, type HierarchyPointNode } from "d3-hierarchy";

import type {
  ResourceGraphNodeType,
  ResourceGraphEdgeKind,
} from "@/services/resource-graph.service";

// --- Input contract ---------------------------------------------------------
//
// These are the layout inputs. They are intentionally structurally compatible
// with the `ForceNode` / `ForceLink` shapes the parent (resource-graph.tsx)
// already produces, but defined HERE so the layout module is self-contained and
// does not depend on the canvas component (which is being rewritten). The
// canvas can import these types from this stable module.

export interface TreeLayoutNode {
  id: string;
  type: ResourceGraphNodeType;
  title: string;
  /** Hub-only (Idea or Proposal): number of direct children. */
  childCount?: number;
  /** Hub-only: whether currently expanded. */
  expanded?: boolean;
  /** True when this node should show an expand/collapse affordance. */
  hasAffordance?: boolean;
  parentId?: string;
}

export interface TreeLayoutLink {
  source: string;
  target: string;
  kind: ResourceGraphEdgeKind;
}

// --- Output contract ---------------------------------------------------------

/** A laid-out node: the original node plus its deterministic coordinates + depth. */
export interface PositionedNode {
  /** The input node id. */
  id: string;
  /** Horizontal coordinate (derivation depth grows rightward). */
  x: number;
  /** Vertical coordinate (siblings spread; forest roots stack). */
  y: number;
  /** 0 for a forest root, +1 per derivation level. */
  depth: number;
}

/** A single entry in the pre-order DFS ordering (consumed by the mobile outline). */
export interface OutlineEntry {
  /** The input node id. */
  id: string;
  /** 0 for a forest root, +1 per derivation level. Drives indentation. */
  depth: number;
}

export interface TreeLayoutResult {
  /** Deterministic coordinates per node, keyed by node id. */
  positions: Map<string, PositionedNode>;
  /**
   * Pre-order DFS ordering of the whole forest (roots in stable order, then
   * each root's subtree pre-order). Each entry carries its depth.
   */
  outline: OutlineEntry[];
  /**
   * The resolved tree-spine parent of each non-root node, keyed by child id.
   * This is the SINGLE source of truth for which edge positioned a node, so the
   * renderer can decide "is this link a solid tree connector?" consistently
   * with the layout (an edge `from -> to` is a spine edge iff
   * `treeParentById.get(to) === from`). Forest roots are absent from the map.
   */
  treeParentById: Map<string, string>;
}

// --- Tunables ----------------------------------------------------------------
//
// Node-size units fed to d3.tree().nodeSize([breadth, depth]). Because we
// rotate the layout (note 4), the FIRST entry is the vertical spacing between
// sibling cards and the SECOND is the horizontal spacing between derivation
// levels. Cards are 46px tall / 200px wide today, so these gaps clear them with
// breathing room.
const ROW_GAP = 72; // vertical distance between sibling rows
const COL_GAP = 280; // horizontal distance between derivation levels
/** Fixed vertical gap inserted between successive forest roots' subtrees. */
const ROOT_GAP = 96;

// --- Internal tree shape -----------------------------------------------------

interface ForestDatum {
  id: string;
  children: ForestDatum[];
}

/** Lay out the resolved forest, then place single non-idea roots in a grid. */
export function computeTreeLayout(nodes: readonly TreeLayoutNode[]): TreeLayoutResult {
  const ids = new Set(nodes.map(({ id }) => id));
  const orderedNodes = [...nodes].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  // --- 2. Build the forest (children indexed by parent, input order kept) ---
  const childrenByParent = new Map<string, TreeLayoutNode[]>();
  const treeParentById = new Map<string, string>();
  const rootNodes: TreeLayoutNode[] = [];
  // Use stable ID order for siblings and roots.
  for (const n of orderedNodes) {
    const parent = n.parentId && ids.has(n.parentId) ? n.parentId : undefined;
    if (parent === undefined) {
      rootNodes.push(n);
    } else {
      treeParentById.set(n.id, parent);
      const bucket = childrenByParent.get(parent);
      if (bucket) bucket.push(n);
      else childrenByParent.set(parent, [n]);
    }
  }

  // Recursively build the datum tree for one root. A `seen` set guards against
  // a pathological cycle in the parent links (should never happen for a valid
  // forest, but keeps the layout total and terminating).
  const buildDatum = (
    node: TreeLayoutNode,
    seen: Set<string>,
  ): ForestDatum => {
    seen.add(node.id);
    const kids = childrenByParent.get(node.id) ?? [];
    const children: ForestDatum[] = [];
    for (const kid of kids) {
      if (seen.has(kid.id)) continue; // break cycles defensively
      children.push(buildDatum(kid, seen));
    }
    return { id: node.id, children };
  };

  // --- 3. Lay out each tree, then stack roots vertically -------------------
  const layout = tree<ForestDatum>().nodeSize([ROW_GAP, COL_GAP]);

  const positions = new Map<string, PositionedNode>();
  const outline: OutlineEntry[] = [];

  // Running vertical offset so successive trees never overlap.
  let yCursor = 0;

  const singles: TreeLayoutNode[] = [];
  for (const root of rootNodes) {
    if (root.type !== "idea" && !childrenByParent.has(root.id)) {
      singles.push(root);
      continue;
    }
    const datum = buildDatum(root, new Set<string>());
    const h = hierarchy<ForestDatum>(datum);
    layout(h);

    // After layout (and BEFORE rotation): d3 `node.x` is the breadth axis,
    // `node.y` is depth. Find this tree's vertical (breadth) extent so we can
    // shift it to start just below the previous tree.
    let minBreadth = Infinity;
    let maxBreadth = -Infinity;
    h.each((d) => {
      const pn = d as HierarchyPointNode<ForestDatum>;
      if (pn.x < minBreadth) minBreadth = pn.x;
      if (pn.x > maxBreadth) maxBreadth = pn.x;
    });
    // Single-node trees have x === 0 for the root.
    if (!Number.isFinite(minBreadth)) {
      minBreadth = 0;
      maxBreadth = 0;
    }
    // Shift so this tree's top breadth sits at the current cursor.
    const shift = yCursor - minBreadth;

    // Pre-order DFS (eachBefore) gives the outline ordering AND the positions.
    h.eachBefore((d) => {
      const pn = d as HierarchyPointNode<ForestDatum>;
      const id = pn.data.id;
      positions.set(id, {
        id,
        // Rotate to left -> right: depth (d3 y) -> horizontal,
        // breadth (d3 x) -> vertical.
        x: pn.y,
        y: pn.x + shift,
        depth: pn.depth,
      });
      outline.push({ id, depth: pn.depth });
    });

    // Advance the cursor past this tree plus a fixed gap.
    yCursor = maxBreadth + shift + ROOT_GAP;
  }

  // Choose a fixed aspect ratio so resizing the window never reshuffles cards.
  const columns = Math.max(1, Math.ceil(Math.sqrt(singles.length * (16 / 9) * ROW_GAP / COL_GAP)));
  singles.forEach(({ id }, index) => {
    positions.set(id, {
      id, depth: 0,
      x: (index % columns) * COL_GAP,
      y: yCursor + Math.floor(index / columns) * ROW_GAP,
    });
    outline.push({ id, depth: 0 });
  });
  return { positions, outline, treeParentById };
}
