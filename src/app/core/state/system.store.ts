import { Injectable, inject, signal } from '@angular/core';
import { BackendApi } from '../api/backend-api';
import { SystemInfo } from '../models/models';

/** Facts about the app and the machine, loaded once. */
@Injectable({ providedIn: 'root' })
export class SystemStore {
  private readonly api = inject(BackendApi);

  /** The desktop backend is there (not a plain browser). */
  readonly backendAvailable = this.api.available;
  readonly info = signal<SystemInfo | null>(null);

  private started = false;

  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    try {
      this.info.set(await this.api.systemInfo());
    } catch {
      // no backend
    }
  }
}
