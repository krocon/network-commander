import { Injectable, computed, inject, signal } from '@angular/core';
import { ProjectsStore } from '../../core/state/projects.store';
import { BackendApi } from '../../core/api/backend-api';
import { AppError, toAppError } from '../../core/errors/app-error';
import {
  NodeOverride,
  SavedPosition,
  TopologyGraph,
  TopologyQuery,
} from '../../core/models/topology.models';
import { HostMetrics } from '../../core/models/zabbix.models';
import {
  DEFAULT_FILTER,
  GroupMode,
  TopologyFilter,
  edgesOf,
  filterGraph,
  searchNodes,
  segmentsOf,
} from './topology-logic';

export const DEFAULT_QUERY: TopologyQuery = {
  scanId: null,
  zabbixServerId: null,
  useNmap: true,
  useZabbix: true,
  includeManual: true,
  live: false,
};

/**
 * Network Topology: the graph of Nmap + Zabbix + manual edges, filter and grouping, the selection
 * with the Zabbix metrics of the selected node, the "draw a connection" mode.
 */
@Injectable({ providedIn: 'root' })
export class TopologyStore {
  private readonly api = inject(BackendApi);
  private readonly projects = inject(ProjectsStore);

  constructor() {
    // another project: other scans and manual edges
    this.projects.onChange(() => {
      if (this.graph()) void this.load({ scanId: null });
    });
  }

  readonly graph = signal<TopologyGraph | null>(null);
  readonly query = signal<TopologyQuery>(DEFAULT_QUERY);
  readonly loading = signal(false);
  readonly error = signal<AppError | null>(null);
  readonly filter = signal<TopologyFilter>(DEFAULT_FILTER);
  readonly groupMode = signal<GroupMode>('segment');
  readonly selectedKey = signal<string | null>(null);
  readonly selectedEdgeId = signal<string | null>(null);
  /** Key of the first end while the user picks the second one. */
  readonly connectFrom = signal<string | null>(null);
  readonly metrics = signal<HostMetrics | null>(null);
  readonly metricsError = signal<string | null>(null);
  /** Increases with each search jump; the graph centers the selected node. */
  readonly focusTick = signal(0);

  readonly visible = computed(() => filterGraph(this.graph(), this.filter()));
  readonly segments = computed(() => segmentsOf(this.graph()));
  readonly selected = computed(
    () => this.graph()?.nodes.find((n) => n.key === this.selectedKey()) ?? null,
  );
  readonly selectedEdge = computed(
    () => this.graph()?.edges.find((e) => e.id === this.selectedEdgeId()) ?? null,
  );
  readonly selectedEdges = computed(() => {
    const key = this.selectedKey();
    return key ? edgesOf(key, this.graph()?.edges ?? []) : [];
  });

  private loadSeq = 0;

  async load(change: Partial<TopologyQuery> = {}): Promise<void> {
    const query = { ...this.query(), ...change };
    this.query.set(query);
    const seq = ++this.loadSeq;
    this.loading.set(true);
    try {
      const graph = await this.api.topologyLoad(query);
      if (seq !== this.loadSeq) return;
      this.graph.set(graph);
      this.error.set(null);
      if (this.selectedKey() && !graph.nodes.some((n) => n.key === this.selectedKey())) {
        this.select(null);
      }
      if (this.selectedEdgeId() && !graph.edges.some((e) => e.id === this.selectedEdgeId())) {
        this.selectedEdgeId.set(null);
      }
    } catch (e) {
      if (seq === this.loadSeq) this.error.set(toAppError(e));
    } finally {
      if (seq === this.loadSeq) this.loading.set(false);
    }
  }

  setFilter(change: Partial<TopologyFilter>): void {
    this.filter.update((f) => ({ ...f, ...change }));
  }

  /** Selects a node; in connect mode the second node finishes the connection request instead. */
  select(key: string | null): void {
    this.selectedEdgeId.set(null);
    if (key === this.selectedKey()) return;
    this.selectedKey.set(key);
    this.metrics.set(null);
    this.metricsError.set(null);
    const node = this.selected();
    if (node?.zabbixServerId != null && node.zabbixHostId) {
      void this.loadMetrics(node.zabbixServerId, node.zabbixHostId, key);
    }
  }

  selectEdge(id: string | null): void {
    this.selectedEdgeId.set(id);
  }

  private async loadMetrics(serverId: number, hostId: string, key: string | null): Promise<void> {
    try {
      const m = await this.api.zabbixHostMetrics(serverId, hostId);
      if (this.selectedKey() === key) this.metrics.set(m);
    } catch (e) {
      if (this.selectedKey() === key) this.metricsError.set(toAppError(e).message);
    }
  }

  /** Jumps to the best match of the search text among the visible nodes. */
  jumpToMatch(text: string): boolean {
    const hit = searchNodes(this.visible().nodes, text)[0];
    if (!hit) return false;
    this.select(hit.key);
    this.focusTick.update((t) => t + 1);
    return true;
  }

  focus(key: string): void {
    this.select(key);
    this.focusTick.update((t) => t + 1);
  }

  async savePositions(positions: SavedPosition[]): Promise<void> {
    if (positions.length === 0) return;
    const byKey = new Map(positions.map((p) => [p.nodeKey, p]));
    // keep the graph in step without a new array (the canvas keeps its own positions)
    for (const n of this.graph()?.nodes ?? []) {
      const p = byKey.get(n.key);
      if (p) n.position = p;
    }
    try {
      await this.api.topologySavePositions(positions);
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  async resetPositions(): Promise<void> {
    try {
      await this.api.topologyResetPositions();
      this.graph.set(null);
      await this.load();
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  startConnect(from: string): void {
    this.connectFrom.set(from);
  }

  cancelConnect(): void {
    this.connectFrom.set(null);
  }

  async connect(target: string, label: string, notes: string): Promise<AppError | null> {
    const source = this.connectFrom();
    if (!source) return null;
    try {
      const edge = await this.api.topologyEdgeAdd({
        sourceKey: source,
        targetKey: target,
        label: label.trim() || null,
        notes: notes.trim() || null,
      });
      this.connectFrom.set(null);
      this.graph.update((g) => (g ? withStats({ ...g, edges: [...g.edges, edge] }) : g));
      this.selectedEdgeId.set(edge.id);
      return null;
    } catch (e) {
      return toAppError(e);
    }
  }

  async deleteEdge(manualId: number): Promise<void> {
    try {
      await this.api.topologyEdgeDelete(manualId);
      this.graph.update((g) =>
        g ? withStats({ ...g, edges: g.edges.filter((e) => e.manualId !== manualId) }) : g,
      );
      this.selectedEdgeId.set(null);
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  async setOverride(key: string, value: NodeOverride): Promise<AppError | null> {
    try {
      await this.api.topologyNodeOverride(key, value);
      await this.load();
      return null;
    } catch (e) {
      return toAppError(e);
    }
  }
}

/** Edge counts after a local change (same rules as Rust). */
export function withStats(g: TopologyGraph): TopologyGraph {
  const connected = new Set<string>();
  const by = { traceroute: 0, zabbix: 0, manual: 0 };
  for (const e of g.edges) {
    connected.add(e.source);
    connected.add(e.target);
    by[e.evidence] += 1;
  }
  return {
    ...g,
    stats: {
      ...g.stats,
      edgeCount: g.edges.length,
      byEvidence: by,
      unconnectedCount: g.nodes.filter((n) => !connected.has(n.key)).length,
    },
  };
}
