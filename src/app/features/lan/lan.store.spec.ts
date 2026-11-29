import { TestBed } from '@angular/core/testing';
import { FakeBackendApi, device, scanState } from '../../../testing/fake-backend-api';
import { BackendApi } from '../../core/api/backend-api';
import { SettingsService } from '../../core/settings/settings.service';
import { LIVE_PAUSE_MS, LanStore } from './lan.store';

describe('LanStore', () => {
  let api: FakeBackendApi;

  async function create(settings: object): Promise<LanStore> {
    api.settings = settings;
    TestBed.configureTestingModule({ providers: [{ provide: BackendApi, useValue: api }] });
    const settingsService = TestBed.inject(SettingsService);
    await vi.waitFor(() => expect(settingsService.loaded()).toBe(true));
    const store = TestBed.inject(LanStore);
    await store.init();
    return store;
  }

  beforeEach(() => (api = new FakeBackendApi()));
  afterEach(() => vi.useRealTimers());

  it('passes interface, range and port check of the settings; an unknown interface is automatic', async () => {
    const range = { first: '192.168.178.10', last: '192.168.178.20' };
    const store = await create({ scanInterface: 'en7', scanRange: range, scanPorts: false });
    expect(store.options(false)).toEqual({
      interface: 'en7',
      range,
      ports: false,
      extraPorts: [],
      keep: false,
    });
    TestBed.inject(SettingsService).update({ scanInterface: 'en9' });
    expect(store.options(true).interface).toBeNull();
  });

  it('runs a live scan round after round, keeping the list, until it is stopped', async () => {
    const store = await create({ scanMode: 'live' });
    vi.useFakeTimers();
    await store.start();
    expect(store.live()).toBe(true);
    expect(api.starts.map((o) => o.keep)).toEqual([false]);

    api.emitLanState(scanState([device('192.168.178.1')], { scanId: 1 }));
    expect(store.running()).toBe(true);
    await vi.advanceTimersByTimeAsync(LIVE_PAUSE_MS);
    expect(api.starts.map((o) => o.keep)).toEqual([false, true]);

    // a second "done" of the same round does not start two rounds
    api.emitLanState(scanState([], { scanId: 2 }));
    api.emitLanState(scanState([], { scanId: 2 }));
    await vi.advanceTimersByTimeAsync(LIVE_PAUSE_MS);
    expect(api.starts).toHaveLength(3);

    await store.stop();
    api.emitLanState(scanState([], { scanId: 3 }));
    await vi.advanceTimersByTimeAsync(LIVE_PAUSE_MS * 2);
    expect(api.starts).toHaveLength(3);
    expect(store.live()).toBe(false);
  });

  it('ends a live scan when a round cannot start', async () => {
    const store = await create({ scanMode: 'live' });
    api.failure = { code: 'network_error', message: 'weg' };
    await store.start();
    expect(store.live()).toBe(false);
    expect(store.error()).toContain('weg');
  });

  it('port-scans a device with the setting and keeps only the newest port scan', async () => {
    const store = await create({ portScan: { kind: 'list', top: 1000, list: '22, 80' } });
    await store.startPortScan('192.168.178.4');
    expect(api.portScans).toEqual([
      { ip: '192.168.178.4', spec: { kind: 'list', list: '22, 80' } },
    ]);
    expect(store.portScan()).toMatchObject({ scanId: 1, ip: '192.168.178.4', running: true });

    api.emitPortScan({ ...store.portScan(), done: 2, open: [22], running: false });
    expect(store.portScan().open).toEqual([22]);
    api.emitPortScan({ ...store.portScan(), scanId: 0, open: [] });
    expect(store.portScan().open).toEqual([22]);

    // the open port is learned and stored first
    await TestBed.inject(SettingsService).whenSaved();
    api.failure = { code: 'invalid_input', message: 'kein Gerät der Liste' };
    await store.startPortScan('10.0.0.1');
    expect(store.portScanError()).toContain('kein Gerät der Liste');
  });

  it('remembers open ports of port scans and checks them from then on', async () => {
    const store = await create({ learnedPorts: [22] });
    await store.startPortScan('192.168.178.4');
    expect(api.portScans[0].spec).toEqual({ kind: 'common', top: 1000, extra: [22] });
    api.emitPortScan({ ...store.portScan(), done: 50, open: [22, 111] });
    api.emitPortScan({ ...store.portScan(), done: 90, open: [22, 111, 3128], running: false });
    const settings = TestBed.inject(SettingsService);
    expect(settings.settings().learnedPorts).toEqual([22, 111, 3128]);
    expect(store.options(false).extraPorts).toEqual([22, 111, 3128]);
    await store.startPortScan('192.168.178.1');
    expect(api.portScans[1].spec).toEqual({ kind: 'common', top: 1000, extra: [22, 111, 3128] });
  });
});
