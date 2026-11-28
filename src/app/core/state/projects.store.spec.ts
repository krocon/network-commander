import { TestBed } from '@angular/core/testing';
import { FakeBackendApi, project } from '../../../testing/fake-backend-api';
import { BackendApi } from '../api/backend-api';
import { SettingsService } from '../settings/settings.service';
import { ProjectsStore } from './projects.store';

describe('ProjectsStore', () => {
  let api: FakeBackendApi;
  // injected in each test, after the stored settings are set
  const inject = () => TestBed.inject(ProjectsStore);

  beforeEach(() => {
    api = new FakeBackendApi();
    api.projects.push(project(2, 'RZ'));
    TestBed.configureTestingModule({ providers: [{ provide: BackendApi, useValue: api }] });
  });

  it('activates the stored project at the start and tells the backend', async () => {
    api.settings = { activeProjectId: 2 };
    const store = inject();
    let changes = 0;
    store.onChange(() => changes++);
    await store.init();
    expect(store.activeId()).toBe(2);
    expect(api.commands).toContain('project_activate 2');
    expect(store.active()?.name).toBe('RZ');
    expect(changes).toBe(1);
  });

  it('falls back to Standard for a deleted project and stores that', async () => {
    api.settings = { activeProjectId: 9 };
    const store = inject();
    await store.init();
    expect(store.activeId()).toBe(1);
    expect(TestBed.inject(SettingsService).settings().activeProjectId).toBe(1);
  });

  it('switches, saves and deletes; deleting the active one goes back to Standard', async () => {
    const store = inject();
    await store.init();
    const seen: number[] = [];
    const off = store.onChange(() => seen.push(store.activeId()));
    await store.activate(2);
    expect(seen).toEqual([2]);
    expect(TestBed.inject(SettingsService).settings().activeProjectId).toBe(2);
    expect(
      await store.save({
        id: null,
        name: 'Büro',
        description: null,
        colorToken: null,
        zabbixServerIds: [],
      }),
    ).toBeNull();
    expect(store.projects().map((p) => p.name)).toContain('Büro');
    expect(await store.remove(2)).toBeNull();
    expect(store.activeId()).toBe(1);
    expect(seen).toEqual([2, 1]);
    off();
    expect((await store.remove(1))?.message).toBe('Standard bleibt');
  });
});
