import type { ResourceGraphResult } from "@/services/resource-graph.service";

export type ResourceGraphChains = ReturnType<typeof buildResourceGraphChains>;

/** Index the project-local origins once. Layout uses a single parent; chain
 * traversal keeps every source idea and same-container prerequisite. */
export function buildResourceGraphChains(
  graph: ResourceGraphResult,
  allowed?: ReadonlySet<string>,
  preferredIdeaId?: string,
) {
  const nodes = graph.nodes.filter(({ uuid }) => !allowed || allowed.has(uuid));
  const byId = new Map(nodes.map((node) => [node.uuid, node]));
  const rank = new Map(nodes.map((node, index) => [node.uuid, index]));
  const containerById = new Map<string, string>();
  const originsById = new Map<string, string[]>();
  const childrenById = new Map<string, string[]>();
  const waiting = graph.edges.filter(({ from, to, kind }) =>
    kind === "depends" && from !== to &&
    byId.get(from)?.type === "task" && byId.get(to)?.type === "task",
  );

  for (const node of nodes) {
    const proposal = node.proposalUuid ?? "";
    const idea = node.ideaUuid ?? "";
    if ((node.type === "task" || node.type === "document") && byId.get(proposal)?.type === "proposal") {
      containerById.set(node.uuid, proposal);
    } else if (node.type === "task" && byId.get(idea)?.type === "idea") {
      containerById.set(node.uuid, idea);
    }
  }

  for (const { from, to } of waiting) {
    if (containerById.get(from) !== containerById.get(to)) continue;
    const prerequisites = originsById.get(to) ?? [];
    prerequisites.push(from);
    originsById.set(to, prerequisites);
  }

  for (const node of nodes) {
    const { uuid } = node;
    let origins = originsById.get(uuid) ?? [];
    if (node.type === "proposal") {
      origins = [...new Set(node.sourceIdeaUuids ?? [])].filter((id) => byId.get(id)?.type === "idea");
    } else if (node.type === "idea") {
      const parent = node.parentIdeaUuid ?? "";
      origins = parent !== uuid && byId.get(parent)?.type === "idea" ? [parent] : [];
    } else {
      const container = containerById.get(uuid);
      if (origins.length === 0 && container) origins = [container];
    }
    originsById.set(uuid, origins);
    // A container reaches all its tasks, including a legacy cycle without
    // a clear root task. Task-to-task traversal still follows prerequisites.
    const container = containerById.get(uuid);
    const parents = container && !origins.includes(container) ? [...origins, container] : origins;
    for (const origin of parents) {
      const children = childrenById.get(origin) ?? [];
      children.push(uuid);
      childrenById.set(origin, children);
    }
  }

  function parentById(closedIdeas: ReadonlySet<string>) {
    const parents = new Map<string, string>();
    for (const { uuid, type } of nodes) {
      const origins = originsById.get(uuid) ?? [];
      let parent = origins[0];
      if (type === "proposal") {
        // A selected source can share the chain with another source that is
        // also its ancestor. Keep the proposal under the selected open source.
        parent = preferredIdeaId && origins.includes(preferredIdeaId) && !closedIdeas.has(preferredIdeaId)
          ? preferredIdeaId
          : origins.find((id) => !closedIdeas.has(id)) ?? parent;
      }
      if (parent) parents.set(uuid, parent);
    }

    // Break a malformed cycle at its oldest member (the service supplies
    // creation order). A task falls back to its container when it has one.
    // Otherwise, drop the parent.
    const visited = new Set<string>();
    for (const { uuid } of nodes) {
      const path = new Set<string>();
      let cursor: string | undefined = uuid;
      while (cursor && !visited.has(cursor)) {
        if (path.has(cursor)) {
          let oldest = cursor;
          for (let member = parents.get(cursor); member && member !== cursor; member = parents.get(member)) {
            if (rank.get(member)! < rank.get(oldest)!) oldest = member;
          }
          const container = containerById.get(oldest);
          if (container) parents.set(oldest, container);
          else parents.delete(oldest);
          break;
        }
        path.add(cursor);
        cursor = parents.get(cursor);
      }
      for (const id of path) visited.add(id);
    }
    return parents;
  }

  function chainOf(id: string): Set<string> {
    const chain = new Set<string>();
    if (!byId.has(id)) return chain;
    function walk(nextById: ReadonlyMap<string, string[]>, includeContainers: boolean) {
      const visited = new Set<string>();
      const stack = [id];
      while (stack.length) {
        const current = stack.pop()!;
        if (visited.has(current)) continue;
        visited.add(current);
        chain.add(current);
        for (const next of nextById.get(current) ?? []) stack.push(next);
        const container = includeContainers ? containerById.get(current) : undefined;
        if (container) stack.push(container);
      }
    }
    // Independent walks avoid walking down from the ancestors into siblings.
    walk(originsById, true);
    walk(childrenById, false);
    return chain;
  }

  return { nodes, byId, containerById, originsById, waiting, parentById, chainOf };
}
