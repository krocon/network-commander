import { TestBed } from '@angular/core/testing';
import {
  FakeBackendApi,
  zabbixHost,
  zabbixProblem,
  zabbixServer,
} from '../../../testing/fake-backend-api';
import { BackendApi } from '../../core/api/backend-api';
import { MonitoringStore } from './monitoring.store';

describe('MonitoringStore', () => {
  let api: FakeBackendApi;
  let store: MonitoringStore;

  beforeEach(() => {
    api = new FakeBackendApi();
    TestBed.configureTestingModule({ providers: [{ provide: BackendApi, useValue: api }] });
    store = TestBed.inject(MonitoringStore);
  });

  it('saves a server, sends the secret once and keeps none of it', async () => {
    await store.init();
    expect(store.serverId()).toBeNull();
    const error = await store.saveServer(
      {
        id: null,
        name: 'Lab',
        url: 'https://z.local',
        authMode: 'token',
        username: null,
        allowInsecureTls: false,
        enabled: true,
      },
      'T0K3N',
    );
    expect(error).toBeNull();
    expect(store.server()?.hasSecret).toBe(true);
    expect(JSON.stringify(store.servers())).not.toContain('T0K3N');
    const status = await store.test(store.serverId()!);
    expect(status?.ok).toBe(true);
    expect(store.connected()).toHaveLength(1);
    await store.deleteServer(store.serverId()!);
    expect(store.servers()).toEqual([]);
  });

  it('loads hosts and metrics of the server on screen only', async () => {
    api.zServers = [zabbixServer(1), zabbixServer(2)];
    api.zHosts = [zabbixHost('10084')];
    api.zMetrics = { hostId: '10084', metrics: [], items: [] };
    await store.init();
    expect(store.serverId()).toBe(1);
    await store.loadHosts();
    expect(store.hosts()).toHaveLength(1);
    await store.selectHost('10084');
    expect(store.metrics()?.hostId).toBe('10084');
    store.choose(2);
    expect(store.hosts()).toEqual([]);
  });

  it('refreshes without overtaking and acknowledges', async () => {
    api.zServers = [zabbixServer(1)];
    api.zDashboard = {
      serverId: 1,
      totalHosts: 2,
      availableHosts: 1,
      unavailableHosts: 1,
      problemsBySeverity: [0, 0, 0, 0, 0, 1],
      activeProblems: 1,
      networkThroughputBps: 1e6,
      cpuUsagePct: 20,
      memoryUsagePct: 30,
      interfaceTraffic: [],
      networkLatencyMs: 2,
      systemAvailabilityPct: 50,
      refreshedAt: 1,
    };
    api.zProblems = [zabbixProblem('1', { severity: 2 }), zabbixProblem('2', { severity: 5 })];
    await store.init();
    await Promise.all([store.refreshDashboard(), store.refreshDashboard()]);
    expect(api.commands.filter((c) => c.startsWith('zabbix_dashboard'))).toHaveLength(1);
    await store.loadProblems();
    expect(store.problems()[0].eventId).toBe('2');
    expect(
      await store.acknowledge({
        eventIds: ['2'],
        message: 'schaue',
        close: false,
        changeSeverity: null,
      }),
    ).toBeNull();
    expect(store.problems()[0].acknowledged).toBe(true);
  });
});
