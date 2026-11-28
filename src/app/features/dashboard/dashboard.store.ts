import { Injectable, inject, signal } from '@angular/core';
import { BackendApi } from '../../core/api/backend-api';
import { AppError, toAppError } from '../../core/errors/app-error';
import { DashboardSnapshot } from '../../core/models/project.models';

/** The dashboard snapshot of the active project; an answer for another project is dropped. */
@Injectable({ providedIn: 'root' })
export class DashboardStore {
  private readonly api = inject(BackendApi);

  readonly snapshot = signal<DashboardSnapshot | null>(null);
  readonly loading = signal(false);
  readonly error = signal<AppError | null>(null);
  private seq = 0;

  async load(projectId: number): Promise<void> {
    const seq = ++this.seq;
    this.loading.set(true);
    try {
      const s = await this.api.dashboardSnapshot(projectId);
      if (seq !== this.seq) return;
      this.snapshot.set(s);
      this.error.set(null);
    } catch (e) {
      if (seq === this.seq) this.error.set(toAppError(e));
    } finally {
      if (seq === this.seq) this.loading.set(false);
    }
  }
}
