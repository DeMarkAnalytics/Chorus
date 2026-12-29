import type { ResourceGraphEdge, ResourceGraphNodeType } from "@/services/resource-graph.service";
import type { ResourceGraphChains } from "./resource-graph-chains";

export function computeVisibleSet(
  chains: ResourceGraphChains,
  closedIdeas: ReadonlySet<string>,
  closedProposals: ReadonlySet<string>,
  visibleTypes: Partial<Record<ResourceGraphNodeType, boolean>> = {},
) {
  const { nodes, byId, containerById, originsById, waiting } = chains;
  const childCountByHub = new Map<string, number>();
  const available = new Set<string>();
  const increment = (id: string) => childCountByHub.set(id, (childCountByHub.get(id) ?? 0) + 1);

  for (const { uuid, type } of nodes) {
    if (type === "idea") available.add(uuid);
    if (type !== "proposal") continue;
    const sources = originsById.get(uuid) ?? [];
    for (const idea of sources) increment(idea);
    if (!sources.length || sources.some((id) => !closedIdeas.has(id))) available.add(uuid);
  }
  for (const { uuid, type } of nodes) {
    if (type !== "task" && type !== "document") continue;
    const container = containerById.get(uuid);
    if (!container) {
      available.add(uuid);
      continue;
    }
    increment(container);
    if (available.has(container) && !closedIdeas.has(container) && !closedProposals.has(container)) {
      available.add(uuid);
    }
  }

  const visibleNodeUuids = new Set(
    nodes.filter(({ uuid, type }) => available.has(uuid) && visibleTypes[type] !== false)
      .map(({ uuid }) => uuid),
  );
  const rawParents = chains.parentById(closedIdeas);
  const parentById = new Map<string, string>();
  const edges: ResourceGraphEdge[] = [];
  const resolveVisible = (id: string | undefined): string[] => {
    if (!id) return [];
    if (visibleNodeUuids.has(id)) return [id];
    if (byId.get(id)?.type === "proposal") {
      // Every source can still contribute a solid line via its visible ancestor.
      const primary = rawParents.get(id);
      const sources = [primary, ...(originsById.get(id) ?? []).filter((source) => source !== primary)];
      return [...new Set(sources.flatMap(resolveVisible))];
    }
    return resolveVisible(rawParents.get(id));
  };

  for (const id of visibleNodeUuids) {
    const type = byId.get(id)?.type;
    const parent = rawParents.get(id);
    const parents = type === "proposal"
      ? [...new Set([parent, ...(originsById.get(id) ?? [])].flatMap(resolveVisible))]
      : resolveVisible(parent);
    if (parents[0]) parentById.set(id, parents[0]);
    for (const from of parents) {
      const kind = type === "idea"
        ? "lineage"
        : type === "task" && from === parent && byId.get(from)?.type === "task"
          ? "depends"
          : "derive";
      edges.push({ from, to: id, kind });
    }
  }
  for (const edge of waiting) {
    if (visibleNodeUuids.has(edge.from) && visibleNodeUuids.has(edge.to) &&
        parentById.get(edge.to) !== edge.from) {
      edges.push(edge);
    }
  }
  return { visibleNodeUuids, childCountByHub, parentById, edges };
}
