import { Injectable, inject, signal } from '@angular/core';
import { BackendApi } from '../api/backend-api';
import { DEFAULT_SETTINGS, Settings, mergeSettings } from './settings.models';

/**
 * The settings of the app: loaded once from the backend (SQLite), changed with `update`, saved after
 * every change. Saves run one after the other, so the last change is what is stored.
 */
@Injectable({ providedIn: 'root' })
export class SettingsService {
  private readonly api = inject(BackendApi);

  readonly settings = signal<Settings>(DEFAULT_SETTINGS);
  /** The stored settings are in (or there is no backend to load them from). */
  readonly loaded = signal(false);

  /** Changes made before the stored settings arrived: they win over what was stored. */
  private early: Partial<Settings> = {};
  private saving: Promise<void> = Promise.resolve();

  constructor() {
    this.api
      .loadSettings()
      .then((saved) => this.settings.set({ ...mergeSettings(saved), ...this.early }))
      .catch(() => undefined)
      .finally(() => this.loaded.set(true));
  }

  update(change: Partial<Settings>): void {
    if (!this.loaded()) this.early = { ...this.early, ...change };
    this.settings.update((s) => ({ ...s, ...change }));
    const snapshot = this.settings();
    this.saving = this.saving
      .then(() => this.api.saveSettings(snapshot))
      .catch((e) => console.warn('settings could not be saved', e));
  }

  /** Resolves when everything changed so far is stored (tests). */
  whenSaved(): Promise<void> {
    return this.saving;
  }
}
