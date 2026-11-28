import { TestBed } from '@angular/core/testing';
import { FakeBackendApi } from '../../../testing/fake-backend-api';
import { BackendApi } from '../../core/api/backend-api';
import { ReportsStore } from './reports.store';

describe('ReportsStore', () => {
  let api: FakeBackendApi;
  let store: ReportsStore;

  beforeEach(() => {
    api = new FakeBackendApi();
    TestBed.configureTestingModule({ providers: [{ provide: BackendApi, useValue: api }] });
    store = TestBed.inject(ReportsStore);
  });

  it('loads the history with the filter of the active project and starts at page one', async () => {
    api.historyPage = {
      items: [
        {
          kind: 'scan',
          id: 1,
          title: 'LAN',
          detail: '',
          timestamp: 1,
          fileMissing: false,
          refId: 1,
          refSub: null,
        },
      ],
      total: 1,
      counts: [['scan', 1]],
    };
    await store.loadHistory({ kinds: ['scan'], search: 'lan' });
    expect(api.historyFilters.at(-1)).toMatchObject({
      projectId: 1,
      kinds: ['scan'],
      search: 'lan',
      offset: 0,
    });
    expect(store.page()?.total).toBe(1);
    await store.loadHistory({ offset: 200 });
    expect(api.historyFilters.at(-1)?.offset).toBe(200);
  });

  it('makes a report, lists it, reads its spec back and deletes it', async () => {
    const spec = {
      title: 'Bericht',
      projectId: 1,
      fromMs: null,
      toMs: null,
      kinds: [],
      scanIds: [],
      testIds: [],
      captureIds: [],
      compareScans: null,
      compareTests: null,
      format: 'pdf' as const,
    };
    const r = await store.create(spec, [{ title: 'x', pngBase64: 'data:image/png;base64,AA' }]);
    expect(r.error).toBeNull();
    expect(r.report?.format).toBe('pdf');
    expect(store.reports().length).toBe(1);
    expect(api.created[0].charts.length).toBe(1);
    expect((await store.spec(1)).title).toBe('Bericht');
    api.cancelDialog = true;
    expect((await store.create(spec, [])).report).toBeNull();
    await store.remove(1);
    expect(store.reports()).toEqual([]);
  });

  it('stores a monitoring snapshot and reloads the history', async () => {
    expect(await store.snapshot(3)).toBeNull();
    expect(api.commands).toContain('monitoring_snapshot_create 1 3');
    expect(api.commands).toContain('history_list');
    api.failure = { code: 'network_error', message: 'weg' } as never;
    expect((await store.snapshot(3))?.message).toBe('weg');
  });
});
