import { Injectable, computed, inject, signal } from '@angular/core';
import { BackendApi } from '../api/backend-api';
import { AppError, toAppError } from '../errors/app-error';
import { Project, ProjectDraft } from '../models/project.models';
import { SettingsService } from '../settings/settings.service';

/**
 * Projects (prompt 011): the list, the active project (kept in the settings and told to the
 * backend, which files new records under it and filters the lists), and listeners that reload
 * their lists when the project changes.
 */
@Injectable({ providedIn: 'root' })
export class ProjectsStore {
  private readonly api = inject(BackendApi);
  private readonly settings = inject(SettingsService);

  readonly projects = signal<Project[]>([]);
  readonly activeId = signal(1);
  readonly error = signal<AppError | null>(null);
  /** Increases with every switch (pages that load per project react to it). */
  readonly revision = signal(0);
  readonly active = computed(() => this.projects().find((p) => p.id === this.activeId()) ?? null);

  private readonly listeners = new Set<() => void>();
  private started: Promise<void> | null = null;

  /** Runs `fn` after each switch of the project; returns the unsubscribe. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Loads the list and activates the stored project once the settings are in. */
  init(): Promise<void> {
    this.started ??= (async () => {
      await whenTrue(this.settings.loaded);
      await this.load();
      const wanted = this.settings.settings().activeProjectId;
      await this.activate(wanted, wanted === 1);
    })();
    return this.started;
  }

  async load(): Promise<void> {
    try {
      this.projects.set(await this.api.projectsList());
      this.error.set(null);
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  /** Makes `id` active; `quiet` skips the listeners (nothing to reload at the start). */
  async activate(id: number, quiet = false): Promise<void> {
    try {
      const real = await this.api.projectActivate(id);
      const changed = real !== this.activeId();
      this.activeId.set(real);
      if (this.settings.settings().activeProjectId !== real) {
        this.settings.update({ activeProjectId: real });
      }
      if (changed || !quiet) {
        this.revision.update((r) => r + 1);
        for (const fn of this.listeners) fn();
      }
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  async save(draft: ProjectDraft): Promise<AppError | null> {
    try {
      await this.api.projectSave(draft);
      await this.load();
      return null;
    } catch (e) {
      return toAppError(e);
    }
  }

  /** Deletes a project; its records move to `Standard`, which becomes active if needed. */
  async remove(id: number): Promise<AppError | null> {
    try {
      await this.api.projectDelete(id);
      await this.load();
      if (this.activeId() === id) await this.activate(1);
      return null;
    } catch (e) {
      return toAppError(e);
    }
  }
}

function whenTrue(flag: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = () => (flag() ? resolve() : setTimeout(check, 10));
    check();
  });
}
