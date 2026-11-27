import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { BackendApi } from '../api/backend-api';
import { OutputLine, ProcessInfo } from '../models/models';

/** Lines of the selected process kept in the frontend; the backend keeps the same amount. */
export const MAX_OUTPUT_LINES = 5000;

/** `info` put into `list` (newest first): replaces the process with its id or is added. */
export function upsertProcess(list: readonly ProcessInfo[], info: ProcessInfo): ProcessInfo[] {
  const next = list.some((p) => p.id === info.id)
    ? list.map((p) => (p.id === info.id ? info : p))
    : [info, ...list];
  return next.sort((a, b) => b.id - a.id);
}

/** `more` appended to `lines`, cut at the front to `max`. */
export function appendLines(
  lines: readonly OutputLine[],
  more: readonly OutputLine[],
  max = MAX_OUTPUT_LINES,
): OutputLine[] {
  const all = [...lines, ...more];
  return all.length > max ? all.slice(all.length - max) : all;
}

/**
 * The processes of the process manager, live. Output is only held for the selected process: large
 * amounts of data stay in the backend.
 */
@Injectable({ providedIn: 'root' })
export class ProcessStore {
  private readonly api = inject(BackendApi);

  readonly processes = signal<ProcessInfo[]>([]);
  readonly running = computed(() => this.processes().filter((p) => p.state === 'running'));
  readonly selectedId = signal<number | null>(null);
  readonly selected = computed(
    () => this.processes().find((p) => p.id === this.selectedId()) ?? null,
  );
  /** Output of the selected process. */
  readonly output = signal<OutputLine[]>([]);
  readonly dropped = signal(0);

  private started = false;

  constructor() {
    const off: (() => void)[] = [];
    inject(DestroyRef).onDestroy(() => off.forEach((f) => f()));
    this.subscriptions = off;
  }

  private readonly subscriptions: (() => void)[];

  /** Loads the list and follows it. Safe to call more than once. */
  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    try {
      this.subscriptions.push(
        await this.api.onProcessState((info) =>
          this.processes.update((list) => upsertProcess(list, info)),
        ),
        await this.api.onProcessOutput((output) => {
          if (output.id === this.selectedId()) {
            this.output.update((lines) => appendLines(lines, output.lines));
          }
        }),
      );
      const listed = await this.api.listProcesses();
      // states that arrived while the list was on its way are newer than the list
      this.processes.update((now) => now.reduce(upsertProcess, listed));
    } catch {
      // no backend: the list stays empty
    }
  }

  /** Shows the output of a process (`null` = none). */
  async select(id: number | null): Promise<void> {
    this.selectedId.set(id);
    this.output.set([]);
    this.dropped.set(0);
    if (id === null) return;
    try {
      const snapshot = await this.api.processOutput(id);
      if (this.selectedId() !== id) return;
      this.output.set(snapshot.lines);
      this.dropped.set(snapshot.dropped);
    } catch {
      // the process is gone meanwhile: nothing to show
    }
  }

  stop(id: number): Promise<void> {
    return this.api.stopProcess(id).catch(() => undefined);
  }

  async restart(id: number): Promise<void> {
    try {
      const info = await this.api.restartProcess(id);
      this.processes.update((list) => upsertProcess(list, info));
      if (this.selectedId() === id) await this.select(info.id);
    } catch {
      // the state event of the old process says what happened
    }
  }

  async clearFinished(): Promise<void> {
    try {
      this.processes.set(await this.api.clearFinishedProcesses());
      if (this.selectedId() !== null && !this.selected()) await this.select(null);
    } catch {
      // nothing changed
    }
  }
}
