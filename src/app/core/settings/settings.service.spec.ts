import { TestBed } from '@angular/core/testing';
import { FakeBackendApi } from '../../../testing/fake-backend-api';
import { BackendApi } from '../api/backend-api';
import { SettingsService } from './settings.service';

describe('SettingsService', () => {
  let api: FakeBackendApi;

  function create(): SettingsService {
    TestBed.configureTestingModule({ providers: [{ provide: BackendApi, useValue: api }] });
    return TestBed.inject(SettingsService);
  }

  beforeEach(() => (api = new FakeBackendApi()));

  it('loads the stored settings and repairs them', async () => {
    api.settings = { sidebarCollapsed: true, processPanelHeight: 1 };
    const service = create();
    expect(service.loaded()).toBe(false);
    await vi.waitFor(() => expect(service.loaded()).toBe(true));
    expect(service.settings().sidebarCollapsed).toBe(true);
    expect(service.settings().processPanelHeight).toBe(140);
  });

  it('saves every change, the last one last', async () => {
    const service = create();
    await vi.waitFor(() => expect(service.loaded()).toBe(true));
    service.update({ sidebarCollapsed: true });
    service.update({ processPanelOpen: true });
    await service.whenSaved();
    expect(api.saved).toHaveLength(2);
    expect(api.saved[1]).toMatchObject({ sidebarCollapsed: true, processPanelOpen: true });
  });

  it('a change made before loading finished wins over the stored value', async () => {
    api.settings = { sidebarCollapsed: false, processPanelOpen: true };
    const service = create();
    service.update({ sidebarCollapsed: true });
    await vi.waitFor(() => expect(service.loaded()).toBe(true));
    expect(service.settings()).toMatchObject({ sidebarCollapsed: true, processPanelOpen: true });
  });

  it('works without a backend: defaults, changes stay in memory', async () => {
    api.failure = { code: 'backend_unavailable', message: 'none' };
    const service = create();
    await vi.waitFor(() => expect(service.loaded()).toBe(true));
    service.update({ sidebarCollapsed: true });
    expect(service.settings().sidebarCollapsed).toBe(true);
  });
});
