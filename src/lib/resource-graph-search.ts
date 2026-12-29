import type { ResourceGraphNode } from "@/services/resource-graph.service";
import type { ResourceGraphChains } from "./resource-graph-chains";

/**
 * Compute the set of node ids whose title matches the query as a
 * case-insensitive substring.
 *
 * @param nodes The nodes to search — the caller passes its ALREADY
 *   type-filtered node list (so a filtered-out type can never match). Only
 *   `uuid` + `title` are read, so any node-like value works.
 * @param query The raw search query (untrimmed). Whitespace is trimmed before
 *   matching.
 * @returns `null` when the query is blank/whitespace-only ("not searching");
 *   otherwise a `Set` of matching node ids — empty when nothing matched.
 */
export function computeSearchMatches(
  nodes: readonly Pick<ResourceGraphNode, "uuid" | "title">[],
  query: string,
): Set<string> | null {
  const needle = query.trim().toLowerCase();
  if (needle === "") return null; // not searching — distinct from "zero hits"

  const matches = new Set<string>();
  for (const n of nodes) {
    if (n.title.toLowerCase().includes(needle)) {
      matches.add(n.uuid);
    }
  }
  return matches; // possibly empty — "searched, zero hits"
}

/** Find the closed hubs that prevent a search match from showing. */
export function expandAncestorsForMatches(
  chains: ResourceGraphChains,
  matchIds: ReadonlySet<string>,
  closedIdeas: ReadonlySet<string>,
  closedProposals: ReadonlySet<string>,
) {
  const ideaUuids = new Set<string>();
  const proposalUuids = new Set<string>();
  function revealSource(proposal: string) {
    const sources = chains.originsById.get(proposal) ?? [];
    if (sources.length && sources.every((id) => closedIdeas.has(id) && !ideaUuids.has(id))) {
      ideaUuids.add(sources[0]);
    }
  }

  for (const id of matchIds) {
    if (chains.byId.get(id)?.type === "proposal") revealSource(id);
    const container = chains.containerById.get(id);
    if (!container) continue;
    if (chains.byId.get(container)?.type === "proposal") {
      if (closedProposals.has(container)) proposalUuids.add(container);
      revealSource(container);
    } else if (closedIdeas.has(container)) {
      ideaUuids.add(container);
    }
  }
  return { ideaUuids, proposalUuids };
}

/**
 * Order a match set by pre-order DFS outline order for prev/next navigation.
 *
 * Walks the outline once (the `computeTreeLayout(...).outline` array, or any
 * `{ id }[]` in that order) and keeps the entries present in `matchIds`,
 * preserving outline order so "next" steps top-to-bottom / left-to-right rather
 * than in `Set` insertion order. A match id absent from the outline (e.g. a
 * node that is not currently laid out) is omitted.
 *
 * @param matchIds The match set from {@link computeSearchMatches}.
 * @param outline The pre-order DFS outline (only `id` is read).
 * @returns The matching ids in outline order.
 */
export function orderMatchIdsByOutline(
  matchIds: ReadonlySet<string>,
  outline: readonly { id: string }[],
): string[] {
  const ordered: string[] = [];
  for (const entry of outline) {
    if (matchIds.has(entry.id)) ordered.push(entry.id);
  }
  return ordered;
}
