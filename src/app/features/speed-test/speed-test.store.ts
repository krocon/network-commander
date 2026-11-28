import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { ProjectsStore } from '../../core/state/projects.store';
import { BackendApi } from '../../core/api/backend-api';
import { AppError, toAppError } from '../../core/errors/app-error';
import {
  IntervalPoint,
  LocationStats,
  PerformancePoint,
  ScheduleDraft,
  SeriesDraft,
  SeriesRun,
  ServerInfo,
  ServerRequest,
  SpeedTestComparison,
  SpeedTestConfig,
  SpeedTestFilter,
  SpeedTestProfile,
  SpeedTestSchedule,
  SpeedTestSeries,
  SpeedTestSummary,
} from '../../core/models/iperf.models';
import { DEFAULT_SPEED_FORM, SpeedForm, appendPoints } from './speed-test-logic';

export const HISTORY_LIMIT = 500;

export function upsertTest(
  list: readonly SpeedTestSummary[],
  test: SpeedTestSummary,
): SpeedTestSummary[] {
  const next = list.some((t) => t.id === test.id)
    ? list.map((t) => (t.id === test.id ? test : t))
    : [test, ...list];
  return next.sort((a, b) => b.startedAt - a.startedAt || b.id - a.id);
}

/**
 * The Speed Test: the history, the test on screen with its points (live while it runs), the local
 * server, profiles, schedules and series. Points are only held for the test on screen.
 */
@Injectable({ providedIn: 'root' })
export class SpeedTestStore {
  private readonly api = inject(BackendApi);
  private readonly projects = inject(ProjectsStore);

  readonly form = signal<SpeedForm>(DEFAULT_SPEED_FORM);
  readonly tests = signal<SpeedTestSummary[]>([]);
  readonly activeId = signal<number | null>(null);
  readonly points = signal<IntervalPoint[]>([]);
  readonly server = signal<ServerInfo | null>(null);
  readonly profiles = signal<SpeedTestProfile[]>([]);
  readonly schedules = signal<SpeedTestSchedule[]>([]);
  readonly series = signal<SpeedTestSeries[]>([]);
  readonly seriesRun = signal<SeriesRun | null>(null);
  readonly comparison = signal<SpeedTestComparison | null>(null);
  readonly locations = signal<LocationStats[]>([]);
  readonly history = signal<PerformancePoint[]>([]);
  readonly error = signal<AppError | null>(null);
  readonly loaded = signal(false);

  readonly active = computed(() => this.tests().find((t) => t.id === this.activeId()) ?? null);
  readonly running = computed(() => this.tests().find((t) => t.status === 'running') ?? null);
  readonly lastFinished = computed(() => this.tests().find((t) => t.status === 'finished') ?? null);
  readonly locationNames = computed(() =>
    [
      ...new Set(
        this.tests()
          .map((t) => t.location?.trim())
          .filter((l): l is string => !!l),
      ),
    ].sort(),
  );

  private started = false;
  private readonly off: (() => void)[] = [];

  constructor() {
    inject(DestroyRef).onDestroy(() => this.off.forEach((f) => f()));
  }

  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.projects.onChange(() => void this.reloadList());
    try {
      this.off.push(
        await this.api.onIperfInterval((batch) => {
          if (batch.testId === this.activeId()) {
            this.points.update((p) => appendPoints(p, batch.points));
          }
        }),
        await this.api.onIperfState((test) => this.onState(test)),
        await this.api.onIperfServer((server) => this.server.set(server)),
        await this.api.onIperfSchedules((list) => this.schedules.set(list)),
        await this.api.onIperfSeries((run) => this.seriesRun.set(run)),
      );
      const [tests, server, profiles, schedules, series, run] = await Promise.all([
        this.api.iperfList(HISTORY_LIMIT, 0),
        this.api.iperfServerStatus(),
        this.api.iperfProfiles(),
        this.api.iperfSchedules(),
        this.api.iperfSeriesList(),
        this.api.iperfSeriesStatus(),
      ]);
      this.tests.update((now) => now.reduce(upsertTest, tests));
      this.server.set(server);
      this.profiles.set(profiles);
      this.schedules.set(schedules);
      this.series.set(series);
      this.seriesRun.set(run);
      const first = this.running() ?? this.tests()[0];
      if (first && this.activeId() === null) await this.open(first.id);
      this.error.set(null);
    } catch (e) {
      this.error.set(toAppError(e));
    } finally {
      this.loaded.set(true);
    }
  }

  private onState(test: SpeedTestSummary): void {
    const before = this.tests().find((t) => t.id === test.id);
    this.tests.update((list) => upsertTest(list, test));
    // a test started by a schedule or series is shown when nothing else is running on screen
    if (!before && test.status === 'running' && this.active()?.status !== 'running') {
      this.activeId.set(test.id);
      this.points.set([]);
    }
    if (before?.status === 'running' && test.status !== 'running' && this.activeId() === test.id) {
      void this.open(test.id);
    }
  }

  async start(config: SpeedTestConfig): Promise<AppError | null> {
    try {
      const test = await this.api.iperfStart(config);
      this.tests.update((list) => upsertTest(list, test));
      this.activeId.set(test.id);
      this.points.set([]);
      this.error.set(null);
      return null;
    } catch (e) {
      const error = toAppError(e);
      this.error.set(error);
      return error;
    }
  }

  async stop(): Promise<void> {
    const running = this.running();
    if (running) await this.call(() => this.api.iperfStop(running.id));
  }

  async open(id: number): Promise<void> {
    this.activeId.set(id);
    this.points.set([]);
    try {
      const detail = await this.api.iperfDetail(id);
      if (this.activeId() !== id) return;
      this.tests.update((list) => upsertTest(list, detail.summary));
      this.points.set(detail.intervals);
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  async remove(id: number): Promise<void> {
    await this.call(async () => {
      await this.api.iperfDelete(id);
      this.tests.update((list) => list.filter((t) => t.id !== id));
      if (this.activeId() === id) {
        this.activeId.set(null);
        this.points.set([]);
      }
    });
  }

  exportTests(ids: number[], format: 'csv' | 'json'): Promise<string | null> {
    return this.api.iperfExport(ids, format).catch((e) => {
      this.error.set(toAppError(e));
      return null;
    });
  }

  async startServer(request: ServerRequest): Promise<AppError | null> {
    try {
      this.server.set(await this.api.iperfServerStart(request));
      return null;
    } catch (e) {
      return toAppError(e);
    }
  }

  async stopServer(): Promise<void> {
    await this.call(async () => {
      await this.api.iperfServerStop();
      this.server.set(null);
    });
  }

  async saveProfile(
    name: string,
    config: SpeedTestConfig,
    id: number | null = null,
  ): Promise<AppError | null> {
    try {
      await this.api.iperfProfileSave({ id, name, config });
      this.profiles.set(await this.api.iperfProfiles());
      return null;
    } catch (e) {
      return toAppError(e);
    }
  }

  async deleteProfile(id: number): Promise<void> {
    await this.call(async () => {
      await this.api.iperfProfileDelete(id);
      this.profiles.set(await this.api.iperfProfiles());
    });
  }

  async saveSchedule(draft: ScheduleDraft): Promise<AppError | null> {
    try {
      await this.api.iperfScheduleSave(draft);
      this.schedules.set(await this.api.iperfSchedules());
      return null;
    } catch (e) {
      return toAppError(e);
    }
  }

  async toggleSchedule(id: number, enabled: boolean): Promise<void> {
    await this.call(async () => {
      const s = await this.api.iperfScheduleToggle(id, enabled);
      this.schedules.update((list) => list.map((x) => (x.id === id ? s : x)));
    });
  }

  async deleteSchedule(id: number): Promise<void> {
    await this.call(async () => {
      await this.api.iperfScheduleDelete(id);
      this.schedules.update((list) => list.filter((x) => x.id !== id));
    });
  }

  async saveSeries(draft: SeriesDraft): Promise<AppError | null> {
    try {
      await this.api.iperfSeriesSave(draft);
      this.series.set(await this.api.iperfSeriesList());
      return null;
    } catch (e) {
      return toAppError(e);
    }
  }

  async deleteSeries(id: number): Promise<void> {
    await this.call(async () => {
      await this.api.iperfSeriesDelete(id);
      this.series.update((list) => list.filter((x) => x.id !== id));
    });
  }

  async runSeries(id: number): Promise<void> {
    await this.call(async () => this.seriesRun.set(await this.api.iperfSeriesRun(id)));
  }

  stopSeries(): Promise<void> {
    return this.call(() => this.api.iperfSeriesStop());
  }

  async compare(a: number, b: number): Promise<void> {
    await this.call(async () => this.comparison.set(await this.api.iperfCompare(a, b)));
  }

  /** The tests of the (new) active project. */
  async reloadList(): Promise<void> {
    try {
      const tests = await this.api.iperfList(HISTORY_LIMIT, 0);
      this.tests.set(tests);
      if (!tests.some((t) => t.id === this.activeId())) {
        const first = this.running() ?? tests[0];
        if (first) await this.open(first.id);
      }
      this.error.set(null);
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  async loadTrends(filter: SpeedTestFilter): Promise<void> {
    await this.call(async () => {
      const [locations, history] = await Promise.all([
        this.api.iperfLocationStats(filter),
        this.api.iperfHistory(filter),
      ]);
      this.locations.set(locations);
      this.history.set(history);
    });
  }

  private async call(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
      this.error.set(null);
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }
}
