import {
  TopologyDeviceType,
  TopologyEdge,
  TopologyEvidence,
  TopologyGraph,
  TopologyNode,
  TopologyStatus,
} from '../../core/models/topology.models';

export const DEVICE_TYPES: readonly TopologyDeviceType[] = [
  'router',
  'switch',
  'firewall',
  'server',
  'client',
  'wlan_ap',
  'unknown',
];

export const DEVICE_LABELS: Record<TopologyDeviceType, string> = {
  router: 'Router',
  switch: 'Switch',
  firewall: 'Firewall',
  server: 'Server',
  client: 'Client',
  wlan_ap: 'WLAN Access Point',
  unknown: 'Unbekannt',
};

/** Cytoscape node shapes: the type is visible without color. */
export const DEVICE_SHAPES: Record<TopologyDeviceType, string> = {
  router: 'diamond',
  switch: 'round-rectangle',
  firewall: 'octagon',
  server: 'rectangle',
  client: 'ellipse',
  wlan_ap: 'triangle',
  unknown: 'hexagon',
};

export const STATUS_LABELS: Record<TopologyStatus, string> = {
  online: 'Online',
  offline: 'Offline',
  warning: 'Warnung',
  unknown: 'Unbekannt',
};

/** A symbol per status, so the status does not depend on color alone. */
export const STATUS_SYMBOLS: Record<TopologyStatus, string> = {
  online: '●',
  offline: '✕',
  warning: '▲',
  unknown: '?',
};

export const EVIDENCE_LABELS: Record<TopologyEvidence, string> = {
  traceroute: 'Nmap-Traceroute (gestrichelt)',
  zabbix: 'Zabbix-Map (durchgezogen)',
  manual: 'Manuell (gepunktet)',
};

export const TYPE_SOURCE_LABELS: Record<string, string> = {
  override: 'von Hand gesetzt',
  zabbix: 'aus Zabbix (Inventar, Gruppen, Templates)',
  nmap: 'aus der Nmap-Betriebssystemerkennung',
  traceroute: 'Zwischenstation einer Traceroute',
  ports: 'geschätzt aus offenen Ports',
  none: '',
};

export type GroupMode = 'none' | 'segment' | 'hostgroup';
export type SourceFilter = 'all' | 'nmap' | 'zabbix' | 'combined';

export interface TopologyFilter {
  types: TopologyDeviceType[];
  statuses: TopologyStatus[];
  segment: string | null;
  source: SourceFilter;
  text: string;
}

export const DEFAULT_FILTER: TopologyFilter = {
  types: [],
  statuses: [],
  segment: null,
  source: 'all',
  text: '',
};

/** `Nmap`, `Zabbix`, `Kombiniert`. */
export function originOf(node: TopologyNode): string {
  const nmap = node.sources.includes('nmap') || node.sources.includes('traceroute');
  const zabbix = node.sources.includes('zabbix');
  if (node.sources.includes('local')) return 'Dieser Rechner';
  if (nmap && zabbix) return 'Kombiniert';
  return zabbix ? 'Zabbix' : 'Nmap';
}

export function matchesText(node: TopologyNode, text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return true;
  return [node.label, node.ip, node.ipv6, node.hostname, node.mac, node.vendor, node.os]
    .filter((v): v is string => !!v)
    .some((v) => v.toLowerCase().includes(t));
}

export function matchesFilter(node: TopologyNode, f: TopologyFilter): boolean {
  if (f.types.length && !f.types.includes(node.deviceType)) return false;
  if (f.statuses.length && !f.statuses.includes(node.status)) return false;
  if (f.segment !== null && (node.segment ?? '') !== f.segment) return false;
  if (f.source !== 'all' && node.key !== 'local') {
    const o = originOf(node);
    if (f.source === 'nmap' && o !== 'Nmap') return false;
    if (f.source === 'zabbix' && o !== 'Zabbix') return false;
    if (f.source === 'combined' && o !== 'Kombiniert') return false;
  }
  return matchesText(node, f.text);
}

/** Visible nodes and the edges between two visible nodes. */
export function filterGraph(
  graph: TopologyGraph | null,
  f: TopologyFilter,
): { nodes: TopologyNode[]; edges: TopologyEdge[] } {
  if (!graph) return { nodes: [], edges: [] };
  const nodes = graph.nodes.filter((n) => matchesFilter(n, f));
  const keys = new Set(nodes.map((n) => n.key));
  return { nodes, edges: graph.edges.filter((e) => keys.has(e.source) && keys.has(e.target)) };
}

export function segmentsOf(graph: TopologyGraph | null): string[] {
  const s = new Set<string>();
  for (const n of graph?.nodes ?? []) s.add(n.segment ?? '');
  return [...s].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));
}

export function groupOf(node: TopologyNode, mode: GroupMode): string | null {
  if (mode === 'none' || node.key === 'local') return null;
  if (mode === 'segment') return node.segment ?? 'Ohne Segment';
  return node.overridden.groupName ?? node.hostGroups[0] ?? 'Ohne Gruppe';
}

export function groupId(name: string): string {
  return `group:${name}`;
}

/** Text of a node on the canvas: status symbol and name. */
export function nodeCaption(node: TopologyNode): string {
  return `${STATUS_SYMBOLS[node.status]} ${node.label}`;
}

/** Plain element data for Cytoscape (no Cytoscape types: tested without it). */
export interface GraphElement {
  group: 'nodes' | 'edges';
  data: Record<string, string | number | boolean | null>;
  position?: { x: number; y: number };
}

export function buildElements(
  nodes: TopologyNode[],
  edges: TopologyEdge[],
  mode: GroupMode,
): GraphElement[] {
  const out: GraphElement[] = [];
  const groups = new Map<string, number>();
  for (const n of nodes) {
    const g = groupOf(n, mode);
    if (g !== null) groups.set(g, (groups.get(g) ?? 0) + 1);
  }
  for (const [name, count] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    out.push({
      group: 'nodes',
      data: { id: groupId(name), label: `${name} (${count})`, isGroup: true },
    });
  }
  for (const n of nodes) {
    const g = groupOf(n, mode);
    out.push({
      group: 'nodes',
      data: {
        id: n.key,
        label: nodeCaption(n),
        type: n.deviceType,
        status: n.status,
        parent: g === null ? null : groupId(g),
        isGroup: false,
      },
      position: n.position ? { x: n.position.x, y: n.position.y } : undefined,
    });
  }
  for (const e of edges) {
    out.push({
      group: 'edges',
      data: {
        id: e.id,
        source: e.source,
        target: e.target,
        evidence: e.evidence,
        label: e.label ?? '',
      },
    });
  }
  return out;
}

export interface TopologyColors {
  online: string;
  offline: string;
  warning: string;
  unknown: string;
  border: string;
  text: string;
  textDim: string;
  background: string;
  panel: string;
  accent: string;
  font: string;
}

export function readColors(style: Pick<CSSStyleDeclaration, 'getPropertyValue'>): TopologyColors {
  const v = (name: string, fallback: string) =>
    style.getPropertyValue(`--${name}`).trim() || fallback;
  return {
    online: v('status-online', '#4cc38a'),
    offline: v('status-offline', '#f07f7f'),
    warning: v('status-warning', '#e5c35a'),
    unknown: v('status-unknown', '#98a2b0'),
    border: v('border', '#2e343f'),
    text: v('text', '#d7dce3'),
    textDim: v('text-dim', '#98a2b0'),
    background: v('bg-raised', '#252a33'),
    panel: v('bg-panel', '#1e2229'),
    accent: v('accent', '#5aa2f7'),
    font: v('font-ui', 'system-ui, sans-serif'),
  };
}

interface Style {
  selector: string;
  style: Record<string, string | number>;
}

/** The Cytoscape stylesheet from the theme tokens. */
export function buildStyle(c: TopologyColors): Style[] {
  const styles: Style[] = [
    {
      selector: 'node',
      style: {
        label: 'data(label)',
        color: c.text,
        'font-family': c.font,
        'font-size': 11,
        'text-valign': 'bottom',
        'text-margin-y': 4,
        'text-wrap': 'ellipsis',
        'text-max-width': '140px',
        width: 30,
        height: 30,
        'background-color': c.background,
        'border-width': 3,
        'border-color': c.unknown,
      },
    },
    {
      selector: 'node[?isGroup]',
      style: {
        shape: 'round-rectangle',
        'background-color': c.panel,
        'background-opacity': 0.6,
        'border-width': 1,
        'border-style': 'dashed',
        'border-color': c.border,
        'text-valign': 'top',
        'text-halign': 'center',
        'text-margin-y': -4,
        color: c.textDim,
        padding: '18px',
      },
    },
  ];
  for (const t of DEVICE_TYPES) {
    styles.push({ selector: `node[type = "${t}"]`, style: { shape: DEVICE_SHAPES[t] } });
  }
  const status: [TopologyStatus, string][] = [
    ['online', c.online],
    ['offline', c.offline],
    ['warning', c.warning],
    ['unknown', c.unknown],
  ];
  for (const [s, color] of status) {
    styles.push({ selector: `node[status = "${s}"]`, style: { 'border-color': color } });
  }
  styles.push(
    {
      selector: 'node[status = "offline"]',
      style: { 'border-style': 'double', 'border-width': 5 },
    },
    {
      selector: 'edge',
      style: {
        width: 2,
        'line-color': c.textDim,
        'curve-style': 'bezier',
        label: 'data(label)',
        'font-size': 10,
        color: c.textDim,
        'text-rotation': 'autorotate',
        'text-background-color': c.panel,
        'text-background-opacity': 1,
      },
    },
    { selector: 'edge[evidence = "traceroute"]', style: { 'line-style': 'dashed' } },
    { selector: 'edge[evidence = "manual"]', style: { 'line-style': 'dotted', width: 3 } },
    { selector: 'edge[evidence = "zabbix"]', style: { 'line-style': 'solid', width: 3 } },
    {
      selector: ':selected',
      style: {
        'overlay-color': c.accent,
        'overlay-opacity': 0.25,
        'overlay-padding': 6,
        'line-color': c.accent,
      },
    },
    { selector: '.match', style: { 'overlay-color': c.accent, 'overlay-opacity': 0.15 } },
  );
  return styles;
}

export function edgesOf(key: string, edges: TopologyEdge[]): TopologyEdge[] {
  return edges.filter((e) => e.source === key || e.target === key);
}

export function edgeTitle(edge: TopologyEdge): string {
  switch (edge.evidence) {
    case 'traceroute':
      return 'Belegt durch Nmap-Traceroute';
    case 'zabbix':
      return 'Belegt durch Zabbix-Map';
    default:
      return 'Manuell angelegt';
  }
}

/** Why there are (few) edges: shown above the graph. */
export function evidenceHint(graph: TopologyGraph | null): string | null {
  if (!graph || graph.nodes.length === 0) return null;
  const s = graph.stats;
  if (s.edgeCount === 0) {
    const trace = s.tracedHosts === 0 ? ' Der Scan enthält keine Traceroute-Daten.' : '';
    return (
      'Verbindungen werden nur angezeigt, wenn sie durch Traceroute, Zabbix oder manuelle Zuordnung ' +
      `belegt sind.${trace}`
    );
  }
  if (s.unconnectedCount > 0) {
    return `${s.unconnectedCount} von ${s.nodeCount} Geräten ohne belegte Verbindung.`;
  }
  return null;
}

/** Nodes of the search, best match first (exact address or name before partial). */
export function searchNodes(nodes: TopologyNode[], text: string): TopologyNode[] {
  const t = text.trim().toLowerCase();
  if (!t) return [];
  const exact = (n: TopologyNode) =>
    [n.ip, n.label.toLowerCase(), n.hostname?.toLowerCase(), n.mac?.toLowerCase()].includes(t);
  return nodes
    .filter((n) => matchesText(n, t))
    .sort((a, b) => Number(exact(b)) - Number(exact(a)) || a.label.localeCompare(b.label));
}

/** CPU / RAM and throughput text of Zabbix metrics. */
export function metricText(
  metrics: { key: string; value: number | null }[] | null,
  keys: string[],
  format: (key: string, v: number) => string,
): string | null {
  if (!metrics) return null;
  const parts = keys
    .map((k) => metrics.find((m) => m.key === k))
    .filter((m): m is { key: string; value: number } => m?.value != null)
    .map((m) => format(m.key, m.value));
  return parts.length ? parts.join(' · ') : null;
}

export interface LayoutNode {
  id: string;
  group: string | null;
  type: TopologyDeviceType;
  label: string;
}

const TYPE_RANK: Record<TopologyDeviceType, number> = {
  firewall: 0,
  router: 1,
  switch: 2,
  wlan_ap: 3,
  server: 4,
  client: 5,
  unknown: 6,
};
const CELL_W = 130;
const CELL_H = 100;
const BLOCK_GAP = 160;

/**
 * Deterministic layout: one block per group (network devices first, connected nodes next to each
 * other), blocks in rows. Force layouts blow up with compound nodes and many cross-group edges;
 * this one does not, is fast for thousands of nodes and gives the same picture each time.
 */
export function blockLayout(
  nodes: LayoutNode[],
  edges: { source: string; target: string }[],
  origin: { x: number; y: number } = { x: 0, y: 0 },
): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  if (nodes.length === 0) return out;
  const groups = new Map<string, LayoutNode[]>();
  for (const n of nodes) {
    const g = n.group ?? '';
    const list = groups.get(g);
    if (list) list.push(n);
    else groups.set(g, [n]);
  }
  const neighbours = new Map<string, string[]>();
  for (const e of edges) {
    neighbours.set(e.source, [...(neighbours.get(e.source) ?? []), e.target]);
    neighbours.set(e.target, [...(neighbours.get(e.target) ?? []), e.source]);
  }
  const maxRow = Math.max(1400, Math.sqrt(nodes.length) * CELL_W * 1.5);
  let x = origin.x;
  let y = origin.y;
  let rowHeight = 0;
  for (const name of [...groups.keys()].sort((a, b) =>
    a === '' ? 1 : b === '' ? -1 : a.localeCompare(b),
  )) {
    const members = groups.get(name) ?? [];
    const ids = new Set(members.map((m) => m.id));
    const sorted = [...members].sort(
      (a, b) => TYPE_RANK[a.type] - TYPE_RANK[b.type] || a.label.localeCompare(b.label),
    );
    // breadth-first inside the group, so a chain of hops stays together
    const order: string[] = [];
    const seen = new Set<string>();
    for (const start of sorted) {
      if (seen.has(start.id)) continue;
      const queue = [start.id];
      seen.add(start.id);
      while (queue.length) {
        const id = queue.shift() as string;
        order.push(id);
        for (const n of (neighbours.get(id) ?? []).filter((n) => ids.has(n)).sort()) {
          if (!seen.has(n)) {
            seen.add(n);
            queue.push(n);
          }
        }
      }
    }
    const cols = Math.max(1, Math.ceil(Math.sqrt(order.length)));
    const rows = Math.ceil(order.length / cols);
    const width = cols * CELL_W;
    if (x > origin.x && x + width > origin.x + maxRow) {
      x = origin.x;
      y += rowHeight + BLOCK_GAP;
      rowHeight = 0;
    }
    order.forEach((id, i) => {
      out.set(id, { x: x + (i % cols) * CELL_W, y: y + Math.floor(i / cols) * CELL_H });
    });
    x += width + BLOCK_GAP;
    rowHeight = Math.max(rowHeight, rows * CELL_H);
  }
  return out;
}
