import { TestBed } from '@angular/core/testing';
import { FakeBackendApi, captureSummary, packetRow } from '../../../testing/fake-backend-api';
import { BackendApi } from '../../core/api/backend-api';
import { AnalysisStore } from './analysis.store';
import { CaptureStore, upsertCapture } from './capture.store';

describe('CaptureStore', () => {
  let api: FakeBackendApi;
  let store: CaptureStore;

  beforeEach(() => {
    api = new FakeBackendApi();
    TestBed.configureTestingModule({ providers: [{ provide: BackendApi, useValue: api }] });
    store = TestBed.inject(CaptureStore);
  });

  it('keeps captures newest first', () => {
    expect(upsertCapture([captureSummary(1)], captureSummary(2)).map((c) => c.id)).toEqual([2, 1]);
  });

  it('opens the newest capture and fetches only the first block', async () => {
    api.captures = [captureSummary(2), captureSummary(1)];
    api.packetRows = Array.from({ length: 1200 }, (_, i) => packetRow(i + 1));
    await store.init();
    expect(store.activeId()).toBe(2);
    expect(store.total()).toBe(1200);
    expect(store.window.size).toBe(500);
    expect(api.commands.filter((c) => c.startsWith('capture_packets'))).toEqual([
      'capture_packets 2 0 500 number asc',
    ]);
    await store.fetchBlock(2);
    expect(store.window.get(1100)?.number).toBe(1101);
  });

  it('sorts and filters in the backend and starts the view over', async () => {
    api.captures = [captureSummary(1)];
    api.packetRows = [packetRow(1), packetRow(2, { protocol: 'DNS' }), packetRow(3)];
    await store.init();
    await store.setSort('number', 'desc');
    expect(store.window.get(0)?.number).toBe(3);
    expect(await store.applyFilter('dns')).toBe(true);
    expect(store.total()).toBe(1);
    expect(store.displayFilter()).toBe('dns');
    expect(store.filterHistory()).toEqual(['dns']);
  });

  it('follows a live capture', async () => {
    await store.init();
    await store.start({
      interface: 'en0',
      captureFilter: 'tcp',
      name: null,
      maxPackets: null,
      maxDurationSecs: null,
      maxFileMb: null,
    });
    const id = store.activeId()!;
    expect(store.running()?.id).toBe(id);
    api.emitCapturePackets({ captureId: id, totalAll: 42 });
    expect(store.total()).toBe(42);
    api.emitCaptureStats({
      captureId: id,
      packetCount: 42,
      packetsPerSec: 10,
      bytesPerSec: 1000,
      droppedPackets: null,
      durationSecs: 4,
      fileSizeBytes: 9000,
    });
    expect(store.stats()?.packetsPerSec).toBe(10);
    await store.stop();
    expect(api.commands).toContain(`capture_stop ${id}`);
  });

  it('drops a stale packet detail', async () => {
    api.captures = [captureSummary(1)];
    await store.init();
    api.packetDetails.set(2, {
      captureId: 1,
      frameNumber: 2,
      layers: [],
      bytes: [1],
      truncated: false,
      marked: false,
      comment: null,
    });
    const first = store.selectPacket(1);
    const second = store.selectPacket(2);
    await Promise.all([first, second]);
    expect(store.detail()?.frameNumber).toBe(2);
    expect(store.detailError()).toBeNull();
  });

  it('annotates and loads statistics lazily', async () => {
    api.captures = [captureSummary(1)];
    api.packetRows = [packetRow(1)];
    await store.init();
    await store.annotate(1, true, 'Login');
    expect(store.window.get(0)?.marked).toBe(true);
    const analysis = TestBed.inject(AnalysisStore);
    api.hierarchy = [{ protocol: 'eth', frames: 1, bytes: 60, percent: 100, children: [] }];
    await analysis.loadHierarchy();
    expect(analysis.hierarchy().value?.[0].protocol).toBe('eth');
    await analysis.follow(0);
    expect(analysis.followed().error).toBe('kein Stream');
  });
});
