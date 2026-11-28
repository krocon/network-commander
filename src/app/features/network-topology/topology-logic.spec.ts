import { topologyGraph, topologyNode } from '../../../testing/fake-backend-api';
import { TopologyEdge } from '../../core/models/topology.models';
import {
  DEFAULT_FILTER,
  blockLayout,
  buildElements,
  buildStyle,
  edgeTitle,
  edgesOf,
  evidenceHint,
  filterGraph,
  groupOf,
  matchesFilter,
  metricText,
  nodeCaption,
  originOf,
  readColors,
  searchNodes,
  segmentsOf,
} from './topology-logic';

function edge(source: string, target: string, change: Partial<TopologyEdge> = {}): TopologyEdge {
  return {
    id: `trace:${source}|${target}`,
    source,
    target,
    evidence: 'traceroute',
    label: null,
    details: ['Nmap-Traceroute Scan #1, TTL 1 → 2 (Ziel 10.0.0.5)'],
    manualId: null,
    notes: null,
    ...change,
  };
}

const router = topologyNode('ip:10.0.0.1', {
  label: 'gw',
  deviceType: 'router',
  sources: ['traceroute'],
});
const nas = topologyNode('mac:AA:BB:CC:00:00:01', {
  label: 'NAS',
  ip: '10.0.0.5',
  mac: 'AA:BB:CC:00:00:01',
  vendor: 'Synology',
  sources: ['nmap', 'zabbix'],
  hostGroups: ['Storage'],
  status: 'warning',
});
const cam = topologyNode('zbx:1:9', {
  label: 'Kamera',
  ip: null,
  segment: null,
  deviceType: 'client',
  sources: ['zabbix'],
  status: 'offline',
});
const graph = topologyGraph([router, nas, cam], [edge(router.key, nas.key)]);

describe('topology-logic', () => {
  it('names the origin of a node', () => {
    expect(originOf(router)).toBe('Nmap');
    expect(originOf(nas)).toBe('Kombiniert');
    expect(originOf(cam)).toBe('Zabbix');
    expect(originOf(topologyNode('local', { sources: ['local'] }))).toBe('Dieser Rechner');
  });

  it('filters by type, status, segment, source and text, and drops dangling edges', () => {
    expect(matchesFilter(nas, { ...DEFAULT_FILTER, types: ['server'] })).toBe(true);
    expect(matchesFilter(router, { ...DEFAULT_FILTER, types: ['server'] })).toBe(false);
    expect(matchesFilter(cam, { ...DEFAULT_FILTER, statuses: ['offline'] })).toBe(true);
    expect(matchesFilter(cam, { ...DEFAULT_FILTER, segment: '' })).toBe(true);
    expect(matchesFilter(nas, { ...DEFAULT_FILTER, segment: '' })).toBe(false);
    expect(matchesFilter(nas, { ...DEFAULT_FILTER, source: 'combined' })).toBe(true);
    expect(matchesFilter(nas, { ...DEFAULT_FILTER, source: 'zabbix' })).toBe(false);
    expect(matchesFilter(nas, { ...DEFAULT_FILTER, text: 'synology' })).toBe(true);
    const v = filterGraph(graph, { ...DEFAULT_FILTER, types: ['server'] });
    expect(v.nodes.map((n) => n.label)).toEqual(['NAS']);
    expect(v.edges).toEqual([]);
    expect(filterGraph(graph, DEFAULT_FILTER).edges.length).toBe(1);
    expect(filterGraph(null, DEFAULT_FILTER)).toEqual({ nodes: [], edges: [] });
  });

  it('searches exact matches first', () => {
    const a = topologyNode('ip:10.0.0.50', { label: 'host-10.0.0.5-backup', ip: '10.0.0.50' });
    expect(searchNodes([a, nas], '10.0.0.5').map((n) => n.label)).toEqual([
      'NAS',
      'host-10.0.0.5-backup',
    ]);
    expect(searchNodes([a, nas], ' ')).toEqual([]);
  });

  it('groups by segment or host group, with an override first', () => {
    expect(groupOf(nas, 'segment')).toBe('10.0.0.0/24');
    expect(groupOf(cam, 'segment')).toBe('Ohne Segment');
    expect(groupOf(nas, 'hostgroup')).toBe('Storage');
    expect(groupOf(router, 'hostgroup')).toBe('Ohne Gruppe');
    const moved = {
      ...nas,
      overridden: { customLabel: null, deviceType: null, groupName: 'Keller' },
    };
    expect(groupOf(moved, 'hostgroup')).toBe('Keller');
    expect(groupOf(nas, 'none')).toBeNull();
    expect(segmentsOf(graph)).toEqual(['10.0.0.0/24', '']);
  });

  it('builds compound parents, nodes with saved positions and edges', () => {
    const placed = { ...router, position: { nodeKey: router.key, x: 5, y: 6, locked: false } };
    const els = buildElements([placed, nas, cam], [edge(router.key, nas.key)], 'segment');
    const groups = els.filter((e) => e.data['isGroup']);
    expect(groups.map((g) => g.data['label'])).toEqual(['10.0.0.0/24 (2)', 'Ohne Segment (1)']);
    const r = els.find((e) => e.data['id'] === router.key)!;
    expect(r.position).toEqual({ x: 5, y: 6 });
    expect(r.data['parent']).toBe('group:10.0.0.0/24');
    expect(r.data['label']).toBe('● gw');
    expect(els.find((e) => e.data['id'] === cam.key)!.data['label']).toBe('✕ Kamera');
    expect(els.filter((e) => e.group === 'edges')[0].data['evidence']).toBe('traceroute');
    expect(buildElements([nas], [], 'none').every((e) => e.data['parent'] !== 'x')).toBe(true);
    expect(nodeCaption(nas)).toBe('▲ NAS');
  });

  it('takes all colors from the theme tokens and styles edges per evidence', () => {
    const tokens: Record<string, string> = {
      '--status-online': '#0f0',
      '--status-offline': '#f00',
      '--accent': '#00f',
    };
    const colors = readColors({ getPropertyValue: (n: string) => tokens[n] ?? '' });
    expect(colors.online).toBe('#0f0');
    const style = buildStyle(colors);
    const find = (sel: string) => style.find((s) => s.selector === sel)?.style;
    expect(find('node[status = "offline"]')?.['border-color']).toBe('#f00');
    expect(find('node[type = "router"]')?.['shape']).toBe('diamond');
    expect(find('edge[evidence = "traceroute"]')?.['line-style']).toBe('dashed');
    expect(find('edge[evidence = "manual"]')?.['line-style']).toBe('dotted');
    expect(find('edge[evidence = "zabbix"]')?.['line-style']).toBe('solid');
  });

  it('explains the evidence and why edges are missing', () => {
    expect(edgeTitle(edge('a', 'b'))).toBe('Belegt durch Nmap-Traceroute');
    expect(edgeTitle(edge('a', 'b', { evidence: 'zabbix' }))).toBe('Belegt durch Zabbix-Map');
    expect(edgeTitle(edge('a', 'b', { evidence: 'manual' }))).toBe('Manuell angelegt');
    expect(edgesOf(nas.key, graph.edges).length).toBe(1);
    const none = topologyGraph([nas]);
    expect(evidenceHint(none)).toContain('nur angezeigt, wenn sie durch Traceroute');
    expect(evidenceHint(none)).toContain('keine Traceroute-Daten');
    const some = { ...graph, stats: { ...graph.stats, edgeCount: 1, unconnectedCount: 1 } };
    expect(evidenceHint(some)).toBe('1 von 3 Geräten ohne belegte Verbindung.');
    expect(evidenceHint(null)).toBeNull();
  });

  it('formats Zabbix metrics only when there are values', () => {
    const m = [
      { key: 'cpu', value: 12 },
      { key: 'memory', value: null },
    ];
    expect(metricText(m, ['cpu', 'memory'], (k, v) => `${k}=${v}`)).toBe('cpu=12');
    expect(metricText(m, ['memory'], (k, v) => `${k}=${v}`)).toBeNull();
    expect(metricText(null, ['cpu'], (k, v) => `${k}=${v}`)).toBeNull();
  });
});

describe('blockLayout', () => {
  it('puts each group in its own block, network devices and neighbours first', () => {
    const nodes = [
      { id: 'c1', group: 'A', type: 'client' as const, label: 'c1' },
      { id: 'r1', group: 'A', type: 'router' as const, label: 'r1' },
      { id: 's1', group: 'A', type: 'server' as const, label: 's1' },
      { id: 'c2', group: 'A', type: 'client' as const, label: 'c2' },
      { id: 'x', group: 'B', type: 'server' as const, label: 'x' },
      { id: 'y', group: null, type: 'unknown' as const, label: 'y' },
    ];
    const pos = blockLayout(nodes, [{ source: 'r1', target: 'c2' }]);
    expect(pos.size).toBe(6);
    // router first, its neighbour c2 second
    expect(pos.get('r1')).toEqual({ x: 0, y: 0 });
    expect(pos.get('c2')).toEqual({ x: 130, y: 0 });
    expect(pos.get('c1')?.y).toBe(100);
    // group B starts right of group A, the group-less last
    expect(pos.get('x')!.x).toBeGreaterThan(130);
    expect(pos.get('y')!.x).toBeGreaterThan(pos.get('x')!.x);
    expect(new Set([...pos.values()].map((p) => `${p.x},${p.y}`)).size).toBe(6);
  });

  it('stays compact for many nodes and starts at the given origin', () => {
    const nodes = Array.from({ length: 500 }, (_, i) => ({
      id: `n${i}`,
      group: `G${i % 8}`,
      type: 'client' as const,
      label: `n${i}`,
    }));
    const pos = blockLayout(nodes, [], { x: 1000, y: 50 });
    const xs = [...pos.values()].map((p) => p.x);
    const ys = [...pos.values()].map((p) => p.y);
    expect(Math.min(...xs)).toBe(1000);
    expect(Math.min(...ys)).toBe(50);
    expect(Math.max(...xs) - 1000).toBeLessThan(6000);
    expect(Math.max(...ys)).toBeLessThan(6000);
    expect(blockLayout([], [])).toEqual(new Map());
  });
});
