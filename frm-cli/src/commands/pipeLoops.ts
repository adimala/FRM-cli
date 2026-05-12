import type { Config } from '../env.js';
import { beltGraph } from './beltGraph.js';
import type { ChainSummary, JunctionNode } from './beltGraph.js';

export interface PipeLoop {
  componentId: number;
  chainIds: number[];
  junctionIds: string[];
  totalLengthM: number;
  hasCycle: boolean;  // false = open run, true = closed loop
}

// Build an undirected adjacency list over chainIds via shared junction nodes.
// Each junction with ≥2 chain ends creates edges between all pairs of chains at that junction.
function buildAdjacency(chains: ChainSummary[], junctionNodes: JunctionNode[]): Map<number, Set<number>> {
  const adj = new Map<number, Set<number>>();
  for (const c of chains) adj.set(c.chainId, new Set());

  for (const jn of junctionNodes) {
    const chainIds = jn.connectedChainEnds.map((e) => e.chainId);
    for (let i = 0; i < chainIds.length; i++) {
      for (let j = i + 1; j < chainIds.length; j++) {
        const a = chainIds[i], b = chainIds[j];
        if (adj.has(a) && adj.has(b)) {
          adj.get(a)!.add(b);
          adj.get(b)!.add(a);
        }
      }
    }
  }
  return adj;
}

// DFS over undirected graph — returns true if any back edge found (cycle detected).
function hasCycleDFS(startId: number, adj: Map<number, Set<number>>, visited: Set<number>): boolean {
  const stack: Array<{ node: number; parent: number }> = [{ node: startId, parent: -1 }];
  while (stack.length) {
    const { node, parent } = stack.pop()!;
    if (visited.has(node)) return true;
    visited.add(node);
    for (const neighbor of adj.get(node) ?? []) {
      if (neighbor !== parent) stack.push({ node: neighbor, parent: node });
    }
  }
  return false;
}

// Collect all chain IDs in a connected component via BFS.
function collectComponent(startId: number, adj: Map<number, Set<number>>, visited: Set<number>): number[] {
  const members: number[] = [];
  const queue: number[] = [startId];
  const seen = new Set<number>([startId]);
  while (queue.length) {
    const node = queue.shift()!;
    members.push(node);
    for (const neighbor of adj.get(node) ?? []) {
      if (!seen.has(neighbor)) {
        seen.add(neighbor);
        queue.push(neighbor);
      }
    }
  }
  for (const id of members) visited.add(id);
  return members;
}

export async function pipeLoops(
  cfg: Config,
  opts: { snapRadiusCm?: number; junctionSnapCm?: number; buildingSnapCm?: number } = {}
): Promise<{ loopCount: number; openRunCount: number; components: PipeLoop[] }> {
  const result = await beltGraph(cfg, {
    pipes: true,
    snapRadiusCm: opts.snapRadiusCm,
    junctionSnapCm: opts.junctionSnapCm,
    buildingSnapCm: opts.buildingSnapCm,
  });

  const chains = result.chains as ChainSummary[];
  const junctionNodes = result.junctionNodes;

  const adj = buildAdjacency(chains, junctionNodes);
  const chainById = new Map<number, ChainSummary>(chains.map((c) => [c.chainId, c]));

  // Build junction-to-chain index for reporting which junctions are in a component.
  const junctionsByChain = new Map<number, string[]>();
  for (const jn of junctionNodes) {
    for (const { chainId } of jn.connectedChainEnds) {
      if (!junctionsByChain.has(chainId)) junctionsByChain.set(chainId, []);
      const list = junctionsByChain.get(chainId)!;
      if (!list.includes(jn.id)) list.push(jn.id);
    }
  }

  const visited = new Set<number>();
  const components: PipeLoop[] = [];
  let componentId = 0;

  for (const chainId of adj.keys()) {
    if (visited.has(chainId)) continue;

    const memberIds = collectComponent(chainId, adj, visited);

    // Cycle detection: DFS on subgraph of this component.
    const subAdj = new Map(memberIds.map((id) => [id, new Set<number>([...adj.get(id)!].filter((n) => memberIds.includes(n)))]));
    const cycleSeen = new Set<number>();
    let hasCycle = false;
    for (const id of memberIds) {
      if (!cycleSeen.has(id)) {
        if (hasCycleDFS(id, subAdj, cycleSeen)) { hasCycle = true; break; }
      }
    }

    const junctionIds = [...new Set(memberIds.flatMap((id) => junctionsByChain.get(id) ?? []))];
    const totalLengthM = memberIds.reduce((sum, id) => sum + (chainById.get(id)?.totalLengthM ?? 0), 0);

    components.push({ componentId: componentId++, chainIds: memberIds, junctionIds, totalLengthM, hasCycle });
  }

  // Sort: loops first, then by length descending.
  components.sort((a, b) => {
    if (a.hasCycle !== b.hasCycle) return a.hasCycle ? -1 : 1;
    return b.totalLengthM - a.totalLengthM;
  });

  const loopCount = components.filter((c) => c.hasCycle).length;
  const openRunCount = components.length - loopCount;

  return { loopCount, openRunCount, components };
}
