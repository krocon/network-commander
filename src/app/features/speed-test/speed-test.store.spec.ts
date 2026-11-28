import { TestBed } from '@angular/core/testing';
import { FakeBackendApi, speedConfig, speedTest } from '../../../testing/fake-backend-api';
import { BackendApi } from '../../core/api/backend-api';
import { SpeedTestStore, upsertTest } from './speed-test.store';

describe('SpeedTestStore', () => {
  let api: FakeBackendApi;
  let store: SpeedTestStore;

  beforeEach(() => {
    api = new FakeBackendApi();
    TestBed.configureTestingModule({ providers: [{ provide: BackendApi, useValue: api }] });
    store = TestBed.inject(SpeedTestStore);
  });

  it('keeps the history newest first', () => {
    expect(upsertTest([speedTest(1)], speedTest(2)).map((t) => t.id)).toEqual([2, 1]);
  });

  it('loads history, server, profiles and automation and opens the newest test', async () => {
    api.speedTests = [speedTest(2), speedTest(1)];
    api.serverInfo = {
      processId: 1,
      bindAddress: '127.0.0.1',
      port: 5201,
      oneOff: false,
      startedAt: 0,
    };
    await store.init();
    expect(store.active()?.id).toBe(2);
    expect(store.server()?.port).toBe(5201);
    expect(store.lastFinished()?.id).toBe(2);
  });

  it('starts a test and draws its live points, then loads the stored ones', async () => {
    await store.init();
    expect(await store.start(speedConfig())).toBeNull();
    const running = store.running()!;
    const point = {
      seq: 0,
      startSec: 0,
      endSec: 1,
      direction: 'upload' as const,
      bps: 5,
      bytes: 1,
      retransmits: 0,
      jitterMs: null,
      lostPackets: null,
      totalPackets: null,
    };
    api.emitInterval({ testId: running.id, points: [point] });
    api.emitInterval({ testId: 999, points: [point] });
    expect(store.points()).toHaveLength(1);
    api.speedDetails.set(running.id, {
      summary: { ...running, status: 'finished' },
      intervals: [point, { ...point, seq: 1 }],
    });
    api.emitSpeedTest({ ...running, status: 'finished' });
    await vi.waitFor(() => expect(store.points()).toHaveLength(2));
    expect(store.running()).toBeNull();
  });

  it('shows a test a schedule started', async () => {
    await store.init();
    api.emitSpeedTest(speedTest(50, { status: 'running', scheduleId: 1 }));
    expect(store.activeId()).toBe(50);
  });

  it('runs the local server and saves profiles, schedules and series', async () => {
    await store.init();
    expect(
      await store.startServer({
        bindAddress: '127.0.0.1',
        port: 5201,
        oneOff: false,
        exposeConfirmed: false,
      }),
    ).toBeNull();
    expect(store.server()).not.toBeNull();
    await store.stopServer();
    expect(store.server()).toBeNull();
    expect(await store.saveProfile('TCP', speedConfig())).toBeNull();
    expect(store.profiles()).toHaveLength(1);
    expect(
      await store.saveSchedule({
        id: null,
        name: 'stündlich',
        profileId: 1,
        location: null,
        intervalMins: 60,
        enabled: true,
      }),
    ).toBeNull();
    await store.toggleSchedule(1, false);
    expect(store.schedules()[0].enabled).toBe(false);
    expect(
      await store.saveSeries({
        id: null,
        name: 'Reihe',
        pauseSecs: 5,
        items: [{ profileId: 1, serverAddress: null, location: null }],
      }),
    ).toBeNull();
    await store.runSeries(1);
    expect(store.seriesRun()?.total).toBe(1);
  });

  it('loads trends with a filter', async () => {
    api.history = [
      {
        testId: 1,
        at: 1,
        location: null,
        server: 's',
        protocol: 'tcp',
        downloadBps: 1,
        uploadBps: null,
        jitterMs: null,
        packetLossPct: null,
      },
    ];
    await store.loadTrends({
      location: null,
      server: null,
      protocol: 'tcp',
      fromMs: null,
      toMs: null,
    });
    expect(store.history()).toHaveLength(1);
    expect(api.commands.some((c) => c.startsWith('iperf_location_stats'))).toBe(true);
  });
});
