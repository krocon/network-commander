import { TestBed } from '@angular/core/testing';
import { FakeBackendApi, topologyGraph, topologyNode } from '../../../testing/fake-backend-api';
import { BackendApi } from '../../core/api/backend-api';
import { TopologyStore } from './topology.store';

describe('TopologyStore', () => {
  let api: FakeBackendApi;
  let store: TopologyStore;

  beforeEach(() => {
    api = new FakeBackendApi();
    TestBed.configureTestingModule({ providers: [{ provide: BackendApi, useValue: api }] });
    store = TestBed.inject(TopologyStore);
    api.topology = topologyGraph([
      topologyNode('ip:10.0.0.1', { label: 'gw', deviceType: 'router' }),
      topologyNode('ip:10.0.0.5', {
        label: 'nas',
        sources: ['nmap', 'zabbix'],
        zabbixServerId: 1,
        zabbixHostId: '500',
      }),
    ]);
  });

  it('loads with the query and merges changes into it', async () => {
    await store.load();
    expect(store.graph()?.nodes.length).toBe(2);
    await store.load({ live: true, scanId: 4 });
    expect(api.topologyQueries.at(-1)).toMatchObject({ live: true, scanId: 4, useNmap: true });
    expect(store.query().scanId).toBe(4);
  });

  it('loads the Zabbix metrics of a selected node and drops a late answer', async () => {
    await store.load();
    api.zMetrics = {
      hostId: '500',
      metrics: [{ key: 'cpu', label: 'CPU', value: 30, unit: '%', itemKey: 'x', clock: 1 }],
      items: [],
      interfaces: [],
    } as never;
    store.select('ip:10.0.0.5');
    await vi.waitFor(() => expect(store.metrics()?.metrics[0].value).toBe(30));
    expect(api.commands).toContain('zabbix_host_metrics 1 500');
    store.select('ip:10.0.0.1');
    expect(store.metrics()).toBeNull();
    expect(api.commands.filter((c) => c.startsWith('zabbix_host_metrics')).length).toBe(1);
  });

  it('draws a manual connection, counts it and deletes it again', async () => {
    await store.load();
    store.startConnect('ip:10.0.0.1');
    expect(await store.connect('ip:10.0.0.5', ' Port 3 ', '')).toBeNull();
    expect(store.connectFrom()).toBeNull();
    const e = store.graph()!.edges[0];
    expect(e).toMatchObject({ evidence: 'manual', label: 'Port 3', notes: null });
    expect(store.graph()!.stats.byEvidence.manual).toBe(1);
    expect(store.graph()!.stats.unconnectedCount).toBe(0);
    expect(store.selectedEdge()?.id).toBe(e.id);
    await store.deleteEdge(e.manualId!);
    expect(store.graph()!.edges).toEqual([]);
    expect(store.graph()!.stats.unconnectedCount).toBe(2);
  });

  it('saves moved positions and jumps to search hits', async () => {
    await store.load();
    await store.savePositions([{ nodeKey: 'ip:10.0.0.5', x: 1, y: 2, locked: false }]);
    expect(api.savedPositions).toEqual([{ nodeKey: 'ip:10.0.0.5', x: 1, y: 2, locked: false }]);
    expect(store.graph()!.nodes[1].position?.x).toBe(1);
    const tick = store.focusTick();
    expect(store.jumpToMatch('nas')).toBe(true);
    expect(store.selectedKey()).toBe('ip:10.0.0.5');
    expect(store.focusTick()).toBe(tick + 1);
    expect(store.jumpToMatch('nichts')).toBe(false);
    store.setFilter({ types: ['router'] });
    expect(store.jumpToMatch('nas')).toBe(false);
  });

  it('sends overrides and reloads', async () => {
    await store.load();
    const err = await store.setOverride('ip:10.0.0.1', {
      customLabel: 'Gateway',
      deviceType: 'firewall',
      groupName: null,
    });
    expect(err).toBeNull();
    expect(api.overrides[0].value.deviceType).toBe('firewall');
    expect(api.topologyQueries.length).toBe(2);
  });

  it('reports a failed load', async () => {
    api.failure = { code: 'storage', message: 'kaputt' } as never;
    await store.load();
    expect(store.error()?.message).toBe('kaputt');
  });
});
