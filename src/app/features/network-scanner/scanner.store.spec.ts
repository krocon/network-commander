import { TestBed } from '@angular/core/testing';
import {
  FakeBackendApi,
  scanHost,
  scanRequest,
  scanSummary,
} from '../../../testing/fake-backend-api';
import { BackendApi } from '../../core/api/backend-api';
import { NetworkScannerStore, liveHostsChanged, upsertScan } from './scanner.store';

describe('NetworkScannerStore', () => {
  let api: FakeBackendApi;
  let store: NetworkScannerStore;

  beforeEach(() => {
    api = new FakeBackendApi();
    TestBed.configureTestingModule({ providers: [{ provide: BackendApi, useValue: api }] });
    store = TestBed.inject(NetworkScannerStore);
  });

  it('keeps the history newest first', () => {
    const list = upsertScan([scanSummary(1)], scanSummary(2));
    expect(list.map((s) => s.id)).toEqual([2, 1]);
    expect(upsertScan(list, scanSummary(1, { label: 'x' }))[1].label).toBe('x');
  });

  it('loads the history and opens the newest scan with its hosts', async () => {
    api.scans = [scanSummary(2), scanSummary(1)];
    api.details.set(2, {
      summary: scanSummary(2),
      hosts: [scanHost(1, { openPortCount: 2 }), scanHost(2, { status: 'down' })],
    });
    await store.init();
    expect(store.activeScan()?.id).toBe(2);
    expect(store.hosts()).toHaveLength(2);
    expect(store.onlineHosts()).toHaveLength(1);
    expect(store.openPortCount()).toBe(2);
    store.setFilter({ status: 'down' });
    expect(store.filteredHosts().map((h) => h.id)).toEqual([2]);
    store.selectHost(1);
    expect(store.selectedHost()?.id).toBe(1);
    expect(store.lastFinished()?.id).toBe(2);
  });

  it('starts a scan, follows it and loads its hosts when it ends', async () => {
    await store.init();
    expect(await store.start(scanRequest())).toBeNull();
    const running = store.runningScan()!;
    expect(store.scanning()).toBe(true);
    expect(store.activeScanId()).toBe(running.id);
    api.emitScan({ ...running, progress: { percent: 50, message: 'Connect Scan', etaSecs: 3 } });
    expect(store.activeScan()?.progress?.percent).toBe(50);

    api.details.set(running.id, {
      summary: { ...running, status: 'finished' },
      hosts: [scanHost(5)],
    });
    api.emitScan({ ...running, status: 'finished' });
    await vi.waitFor(() => expect(store.hosts()).toHaveLength(1));
    expect(store.scanning()).toBe(false);
  });

  it('shows the hosts of a running scan as they are found', async () => {
    await store.init();
    await store.start(scanRequest());
    const running = store.runningScan()!;
    api.details.set(running.id, {
      summary: { ...running, onlineCount: 2 },
      hosts: [scanHost(-1, { ip: '192.168.1.1' }), scanHost(-2, { ip: '192.168.1.2' })],
    });
    api.emitScan({ ...running, onlineCount: 1 });
    api.emitScan({ ...running, onlineCount: 2 });
    await vi.waitFor(() => expect(store.hosts()).toHaveLength(2));
    // one fetch for the burst of updates
    expect(api.commands.filter((c) => c === `scanner_detail ${running.id}`)).toHaveLength(1);
    store.selectHost(-2);

    api.details.set(running.id, {
      summary: { ...running, status: 'finished', onlineCount: 2 },
      hosts: [scanHost(11, { ip: '192.168.1.1' }), scanHost(12, { ip: '192.168.1.2' })],
    });
    api.emitScan({ ...running, status: 'finished', onlineCount: 2 });
    await vi.waitFor(() => expect(store.hosts()[0].id).toBe(11));
    expect(store.selectedHostId()).toBe(12);
  });

  it('reloads only when a running scan reports other hosts', () => {
    const running = scanSummary(1, { status: 'running', onlineCount: 1 });
    expect(liveHostsChanged(running, { ...running, onlineCount: 2 })).toBe(true);
    expect(liveHostsChanged(running, { ...running, openPortCount: 9 })).toBe(true);
    expect(liveHostsChanged(running, { ...running })).toBe(false);
    expect(liveHostsChanged(running, { ...running, status: 'finished', onlineCount: 2 })).toBe(
      false,
    );
  });

  it('stops the running scan and reports a refused start', async () => {
    await store.init();
    await store.start(scanRequest());
    await store.stop();
    expect(api.commands).toContain(`scanner_stop ${store.runningScan()!.id}`);
    api.failure = { code: 'invalid_input', message: 'bitte bestätigen' };
    const error = await store.start(scanRequest({ authorizedConfirmed: false }));
    expect(error?.code).toBe('invalid_input');
    expect(store.error()?.message).toBe('bitte bestätigen');
  });

  it('deletes a scan and opens the next one', async () => {
    api.scans = [scanSummary(2), scanSummary(1)];
    await store.init();
    await store.remove(2);
    expect(store.scans().map((s) => s.id)).toEqual([1]);
    expect(store.activeScanId()).toBe(1);
  });

  it('loads the raw XML of the open scan', async () => {
    api.scans = [scanSummary(3)];
    api.rawXml.set(3, '<nmaprun/>');
    await store.init();
    await store.loadRawXml();
    expect(store.rawXml()).toBe('<nmaprun/>');
  });

  it('loads, saves and deletes profiles', async () => {
    await store.init();
    await vi.waitFor(() => expect(store.profiles()).toHaveLength(1));
    const error = await store.saveProfile({
      id: null,
      name: 'Mein Profil',
      description: '',
      options: store.profiles()[0].options,
    });
    expect(error).toBeNull();
    expect(store.profile()?.name).toBe('Mein Profil');
    await store.deleteProfile(store.profileId()!);
    expect(store.profileId()).toBeNull();
    expect(store.profiles()).toHaveLength(1);
  });

  it('imports profiles and tells what was left out', async () => {
    api.imports = { imported: [], warnings: ['Option „-oN“ wird nicht unterstützt'] };
    expect(await store.importProfiles()).toEqual([
      '0 Profile importiert',
      'Option „-oN“ wird nicht unterstützt',
    ]);
  });

  it('loads the NSE catalog once and compares scans', async () => {
    api.catalog = {
      scriptsDir: '/s',
      scripts: [{ name: 'http-title', categories: ['safe'], description: null }],
    };
    await store.loadCatalog();
    await store.loadCatalog();
    expect(api.commands.filter((c) => c === 'scanner_nse_list')).toHaveLength(1);
    api.diff = {
      scanA: scanSummary(1),
      scanB: scanSummary(2),
      added: [],
      removed: [],
      changed: [],
      moved: [],
      unchanged: 3,
    };
    await store.compare(1, 2);
    expect(store.diff()?.unchanged).toBe(3);
  });
});
