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
    api.settings = { detailsOpen: false, detailsWidth: 1 };
    const service = create();
    expect(service.loaded()).toBe(false);
    await vi.waitFor(() => expect(service.loaded()).toBe(true));
    expect(service.settings().detailsOpen).toBe(false);
    expect(service.settings().detailsWidth).toBe(260);
  });

  it('saves every change, the last one last', async () => {
    const service = create();
    await vi.waitFor(() => expect(service.loaded()).toBe(true));
    service.update({ detailsOpen: false });
    service.update({ scanOnStart: false });
    await service.whenSaved();
    expect(api.saved).toHaveLength(2);
    expect(api.saved[1]).toMatchObject({ detailsOpen: false, scanOnStart: false });
  });

  it('a change made before loading finished wins over the stored value', async () => {
    api.settings = { detailsOpen: true, scanOnStart: false };
    const service = create();
    service.update({ detailsOpen: false });
    await vi.waitFor(() => expect(service.loaded()).toBe(true));
    expect(service.settings()).toMatchObject({ detailsOpen: false, scanOnStart: false });
  });

  it('works without a backend: defaults, changes stay in memory', async () => {
    api.failure = { code: 'backend_unavailable', message: 'none' };
    const service = create();
    await vi.waitFor(() => expect(service.loaded()).toBe(true));
    service.update({ detailsOpen: false });
    expect(service.settings().detailsOpen).toBe(false);
  });
});
