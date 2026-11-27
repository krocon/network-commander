import { Injectable, computed, inject, signal } from '@angular/core';
import { BackendApi } from '../api/backend-api';
import { AppError, toAppError } from '../errors/app-error';
import { ToolId, ToolStatus } from '../models/models';

/** The external tools and what detection found for them. */
@Injectable({ providedIn: 'root' })
export class ToolsStore {
  private readonly api = inject(BackendApi);

  readonly tools = signal<ToolStatus[]>([]);
  /** A detection is running. */
  readonly busy = signal(false);
  /** Detection ran at least once (before that nothing is known, not "missing"). */
  readonly detected = signal(false);
  readonly error = signal<AppError | null>(null);

  readonly availableCount = computed(() => this.tools().filter((t) => t.available).length);
  private readonly byId = computed(() => new Map(this.tools().map((t) => [t.id, t])));

  tool(id: ToolId): ToolStatus | undefined {
    return this.byId().get(id);
  }

  isAvailable(id: ToolId): boolean {
    return this.tool(id)?.available ?? false;
  }

  /** Looks for all tools again. Calls while one runs join it. */
  async detect(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      this.tools.set(await this.api.detectTools());
      this.error.set(null);
      this.detected.set(true);
    } catch (e) {
      this.error.set(toAppError(e));
    } finally {
      this.busy.set(false);
    }
  }

  /** Sets or clears (`null`) the executable of a tool; resolves with the error, if any. */
  async setPath(id: ToolId, path: string | null): Promise<AppError | null> {
    try {
      const status = await this.api.setToolPath(id, path);
      this.tools.update((all) => all.map((t) => (t.id === id ? status : t)));
      return null;
    } catch (e) {
      return toAppError(e);
    }
  }

  /** The native file dialog; `null` when cancelled or not possible. */
  pickPath(): Promise<string | null> {
    return this.api.pickToolPath().catch(() => null);
  }
}
