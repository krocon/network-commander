import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { BackendApi } from '../api/backend-api';
import { AppError, toAppError } from '../errors/app-error';
import { InstallPlan, InstallRunState, InstallStatus, ToolId, ToolStatus } from '../models/models';

const FINISHED: ReadonlySet<InstallRunState> = new Set([
  'completed',
  'partial_failure',
  'failed',
  'cancelled',
]);

export function installFinished(status: InstallStatus | null): boolean {
  return status !== null && FINISHED.has(status.state);
}

/**
 * Whether `next` may replace `now`: an answer of a command can arrive after the events of the same
 * run, and a finished run never goes back to running.
 */
export function newerInstallStatus(now: InstallStatus | null, next: InstallStatus): boolean {
  if (now === null || next.runId > now.runId) return true;
  if (next.runId < now.runId) return false;
  return !(installFinished(now) && !installFinished(next));
}

/** The external tools, what detection found for them, and the installer (prompt 014/015). */
@Injectable({ providedIn: 'root' })
export class ToolsStore {
  private readonly api = inject(BackendApi);

  readonly tools = signal<ToolStatus[]>([]);
  /** A detection is running. */
  readonly busy = signal(false);
  /** Detection ran at least once (before that nothing is known, not "missing"). */
  readonly detected = signal(false);
  readonly error = signal<AppError | null>(null);

  /** What installing every missing tool would run; `null` when nothing is missing or no backend. */
  readonly installPlan = signal<InstallPlan | null>(null);
  /** The plan could not be loaded (not set without a backend: the page then shows static hints). */
  readonly planError = signal<AppError | null>(null);
  readonly installStatus = signal<InstallStatus | null>(null);
  /** Starting or stopping an installation was refused. */
  readonly installError = signal<AppError | null>(null);
  readonly installing = computed(() => this.installStatus()?.state === 'running');
  /** The run the user closed the result of. */
  private readonly dismissedRun = signal(0);
  /** The run to show: running, or finished and not closed yet. */
  readonly shownRun = computed(() => {
    const status = this.installStatus();
    if (!status || status.state === 'idle' || status.runId === this.dismissedRun()) return null;
    return status;
  });

  readonly availableCount = computed(() => this.tools().filter((t) => t.available).length);
  private readonly byId = computed(() => new Map(this.tools().map((t) => [t.id, t])));

  private started = false;
  /** The last run whose end refreshed the tools. */
  private refreshedRun = 0;
  private readonly subscriptions: (() => void)[] = [];

  constructor() {
    inject(DestroyRef).onDestroy(() => this.subscriptions.forEach((off) => off()));
  }

  tool(id: ToolId): ToolStatus | undefined {
    return this.byId().get(id);
  }

  isAvailable(id: ToolId): boolean {
    return this.tool(id)?.available ?? false;
  }

  /** Follows the installer (a run may already be going on). Safe to call more than once. */
  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    try {
      this.subscriptions.push(await this.api.onToolInstall((status) => this.accept(status)));
      const status = await this.api.getToolInstallStatus();
      // a run that ended before the app (re)loaded needs no refresh: detection follows anyway
      if (installFinished(status)) this.refreshedRun = Math.max(this.refreshedRun, status.runId);
      this.accept(status);
    } catch {
      // no backend: there is no installer
    }
  }

  /** Looks for all tools again. Calls while one runs join it. */
  async detect(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    let ok = false;
    try {
      this.tools.set(await this.api.detectTools());
      this.error.set(null);
      this.detected.set(true);
      ok = true;
    } catch (e) {
      this.error.set(toAppError(e));
    } finally {
      this.busy.set(false);
    }
    if (ok) await this.refreshPlan();
  }

  /** Sets or clears (`null`) the executable of a tool; resolves with the error, if any. */
  async setPath(id: ToolId, path: string | null): Promise<AppError | null> {
    try {
      const status = await this.api.setToolPath(id, path);
      this.tools.update((all) => all.map((t) => (t.id === id ? status : t)));
    } catch (e) {
      return toAppError(e);
    }
    await this.refreshPlan();
    return null;
  }

  /** The native file dialog; `null` when cancelled or not possible. */
  pickPath(): Promise<string | null> {
    return this.api.pickToolPath().catch(() => null);
  }

  /** Loads the plan for every missing tool. Without a backend it stays `null`, without an error. */
  async loadInstallPlan(): Promise<void> {
    try {
      this.installPlan.set(await this.api.getToolInstallPlan());
      this.planError.set(null);
    } catch (e) {
      const error = toAppError(e);
      this.installPlan.set(null);
      this.planError.set(error.code === 'backend_unavailable' ? null : error);
    }
  }

  /** Starts installing `ids` (the user confirmed it); resolves `false` when it was refused. */
  async installTools(ids: readonly ToolId[]): Promise<boolean> {
    this.installError.set(null);
    try {
      this.accept(await this.api.startToolInstall([...ids], true));
      return true;
    } catch (e) {
      this.installError.set(toAppError(e));
      return false;
    }
  }

  async stopInstall(): Promise<void> {
    try {
      this.accept(await this.api.stopToolInstall());
    } catch (e) {
      this.installError.set(toAppError(e));
    }
  }

  /** Hides the result of the finished run. */
  dismissInstall(): void {
    const status = this.installStatus();
    if (status && installFinished(status)) this.dismissedRun.set(status.runId);
  }

  /** Only when something is missing: the plan detects all tools in the backend once more. */
  private async refreshPlan(): Promise<void> {
    if (this.tools().some((t) => !t.available)) {
      await this.loadInstallPlan();
    } else {
      this.installPlan.set(null);
      this.planError.set(null);
    }
  }

  private accept(status: InstallStatus): void {
    if (!newerInstallStatus(this.installStatus(), status)) return;
    this.installStatus.set(status);
    if (installFinished(status) && status.runId > this.refreshedRun) {
      this.refreshedRun = status.runId;
      void this.afterRun(status);
    }
  }

  /** The tools as the backend detected them after the run, then a fresh plan. */
  private async afterRun(status: InstallStatus): Promise<void> {
    if (status.tools.length) {
      this.tools.set(status.tools);
      this.detected.set(true);
      await this.refreshPlan();
    } else {
      await this.detect();
    }
  }
}
