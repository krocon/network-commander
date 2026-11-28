import { TestBed } from '@angular/core/testing';
import { FakeBackendApi, dashboardSnapshot } from '../../../testing/fake-backend-api';
import { BackendApi } from '../../core/api/backend-api';
import { DashboardStore } from './dashboard.store';

describe('DashboardStore', () => {
  it('loads the snapshot of a project and keeps the newest answer', async () => {
    const api = new FakeBackendApi();
    api.snapshot = dashboardSnapshot(1, { zabbixNote: 'Lab: verbunden' });
    TestBed.configureTestingModule({ providers: [{ provide: BackendApi, useValue: api }] });
    const store = TestBed.inject(DashboardStore);
    const first = store.load(1);
    const second = store.load(2);
    await Promise.all([first, second]);
    expect(store.snapshot()?.projectId).toBe(2);
    expect(store.loading()).toBe(false);
    api.failure = { code: 'storage', message: 'weg' } as never;
    await store.load(2);
    expect(store.error()?.message).toBe('weg');
    expect(store.snapshot()?.projectId).toBe(2);
  });
});
