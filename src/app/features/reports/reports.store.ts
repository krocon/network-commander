import { Injectable, inject, signal } from '@angular/core';
import { BackendApi } from '../../core/api/backend-api';
import { AppError, toAppError } from '../../core/errors/app-error';
import {
  ChartImage,
  HistoryFilter,
  HistoryPage,
  NetworkEvolution,
  ReportSpec,
  ReportSummary,
} from '../../core/models/reports.models';
import { ProjectsStore } from '../../core/state/projects.store';

export const PAGE_SIZE = 200;

/** History, evolution and reports of the active project. */
@Injectable({ providedIn: 'root' })
export class ReportsStore {
  private readonly api = inject(BackendApi);
  private readonly projects = inject(ProjectsStore);

  readonly filter = signal<Omit<HistoryFilter, 'projectId'>>({
    kinds: [],
    fromMs: null,
    toMs: null,
    search: '',
    limit: PAGE_SIZE,
    offset: 0,
  });
  readonly page = signal<HistoryPage | null>(null);
  readonly loading = signal(false);
  readonly error = signal<AppError | null>(null);
  readonly evolution = signal<NetworkEvolution | null>(null);
  readonly reports = signal<ReportSummary[]>([]);
  readonly busy = signal(false);
  private seq = 0;

  async loadHistory(change: Partial<Omit<HistoryFilter, 'projectId'>> = {}): Promise<void> {
    this.filter.update((f) => ({ ...f, offset: 0, ...change }));
    const seq = ++this.seq;
    this.loading.set(true);
    try {
      const page = await this.api.historyList({
        ...this.filter(),
        projectId: this.projects.activeId(),
      });
      if (seq !== this.seq) return;
      this.page.set(page);
      this.error.set(null);
    } catch (e) {
      if (seq === this.seq) this.error.set(toAppError(e));
    } finally {
      if (seq === this.seq) this.loading.set(false);
    }
  }

  async loadEvolution(fromMs: number | null, toMs: number | null): Promise<void> {
    try {
      this.evolution.set(await this.api.networkEvolution(this.projects.activeId(), fromMs, toMs));
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  async loadReports(): Promise<void> {
    try {
      this.reports.set(await this.api.reportsList(this.projects.activeId()));
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  async snapshot(serverId: number): Promise<AppError | null> {
    try {
      await this.api.monitoringSnapshotCreate(this.projects.activeId(), serverId);
      await this.loadHistory();
      return null;
    } catch (e) {
      return toAppError(e);
    }
  }

  async deleteSnapshot(id: number): Promise<void> {
    try {
      await this.api.monitoringSnapshotDelete(id);
      await this.loadHistory();
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  /** Makes a report (the backend asks where to save it). `null` result = cancelled. */
  async create(
    spec: ReportSpec,
    charts: ChartImage[],
  ): Promise<{ report: ReportSummary | null; error: AppError | null }> {
    this.busy.set(true);
    try {
      const report = await this.api.reportCreate(spec, charts);
      await this.loadReports();
      return { report, error: null };
    } catch (e) {
      return { report: null, error: toAppError(e) };
    } finally {
      this.busy.set(false);
    }
  }

  spec(id: number): Promise<ReportSpec> {
    return this.api.reportSpec(id);
  }

  async remove(id: number): Promise<void> {
    try {
      await this.api.reportDelete(id);
      await this.loadReports();
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  async reveal(id: number): Promise<void> {
    try {
      await this.api.reportReveal(id);
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }
}
