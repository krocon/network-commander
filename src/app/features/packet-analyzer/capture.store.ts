import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { ProjectsStore } from '../../core/state/projects.store';
import { BackendApi } from '../../core/api/backend-api';
import { AppError, toAppError } from '../../core/errors/app-error';
import {
  CaptureExportFormat,
  CaptureInterfacesResult,
  CaptureRequest,
  CaptureStats,
  CaptureSummary,
  ExportScope,
  FilterValidation,
  PacketDetail,
  PacketSort,
  SortDir,
} from '../../core/models/capture.models';
import { SettingsService } from '../../core/settings/settings.service';
import { remember } from './display-filter-logic';
import { BLOCK, PacketWindow } from './packet-table-logic';

export function upsertCapture(
  list: readonly CaptureSummary[],
  c: CaptureSummary,
): CaptureSummary[] {
  const next = list.some((x) => x.id === c.id)
    ? list.map((x) => (x.id === c.id ? c : x))
    : [c, ...list];
  return next.sort((a, b) => b.startedAt - a.startedAt || b.id - a.id);
}

/**
 * The Packet Analyzer: interfaces, captures, the open capture with its table window (only a few
 * blocks of rows, fetched from Rust as they come into view), the display filter and the packet on
 * screen with its decoded layers.
 */
@Injectable({ providedIn: 'root' })
export class CaptureStore {
  private readonly api = inject(BackendApi);
  private readonly projects = inject(ProjectsStore);
  private readonly settings = inject(SettingsService);

  readonly interfaces = signal<CaptureInterfacesResult | null>(null);
  readonly interfacesLoading = signal(false);
  readonly captures = signal<CaptureSummary[]>([]);
  readonly activeId = signal<number | null>(null);
  readonly stats = signal<CaptureStats | null>(null);
  readonly error = signal<AppError | null>(null);
  readonly loaded = signal(false);

  /** Rows of the current view and of the capture. */
  readonly total = signal(0);
  readonly totalAll = signal(0);
  readonly indexing = signal(false);
  readonly capped = signal(false);
  readonly sort = signal<{ by: PacketSort; dir: SortDir }>({ by: 'number', dir: 'asc' });
  /** Bumped when rows arrived or the view changed: the table repaints. */
  readonly revision = signal(0);
  /** Bumped when the view changed (sort, filter, capture): the table starts over. */
  readonly viewVersion = signal(0);
  readonly window = new PacketWindow();

  readonly displayFilter = signal('');
  readonly filterBusy = signal(false);
  readonly filterError = signal<string | null>(null);
  readonly filterHistory = computed(() => this.settings.settings().captureFilterHistory);

  readonly selectedFrame = signal<number | null>(null);
  readonly detail = signal<PacketDetail | null>(null);
  readonly detailLoading = signal(false);
  readonly detailError = signal<string | null>(null);
  private detailSeq = 0;

  readonly active = computed(() => this.captures().find((c) => c.id === this.activeId()) ?? null);
  readonly running = computed(() => this.captures().find((c) => c.running) ?? null);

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
        await this.api.onCaptureStats((s) => {
          if (s.captureId === this.activeId()) this.stats.set(s);
        }),
        await this.api.onCapturePackets((p) => {
          if (p.captureId !== this.activeId()) return;
          this.totalAll.set(p.totalAll);
          if (!this.displayFilter()) this.total.set(p.totalAll);
          // the newest rows may lie in a block that was fetched half full
          if (this.sort().by === 'number' && this.sort().dir === 'asc') {
            this.window.dropBlock(Math.floor(Math.max(0, p.totalAll - 1) / BLOCK));
          }
          this.revision.update((v) => v + 1);
        }),
        await this.api.onCaptureState((c) => {
          this.captures.update((list) => upsertCapture(list, c));
          if (c.id === this.activeId() && !c.running) void this.refresh();
        }),
      );
      this.captures.set(await this.api.captureList());
      const first = this.running() ?? this.captures()[0];
      if (first && this.activeId() === null) await this.open(first.id);
      this.error.set(null);
    } catch (e) {
      this.error.set(toAppError(e));
    } finally {
      this.loaded.set(true);
    }
  }

  async loadInterfaces(): Promise<void> {
    this.interfacesLoading.set(true);
    try {
      this.interfaces.set(await this.api.captureInterfaces());
    } catch (e) {
      this.error.set(toAppError(e));
    } finally {
      this.interfacesLoading.set(false);
    }
  }

  async start(request: CaptureRequest): Promise<AppError | null> {
    try {
      const c = await this.api.captureStart(request);
      this.captures.update((list) => upsertCapture(list, c));
      await this.open(c.id);
      return null;
    } catch (e) {
      const error = toAppError(e);
      this.error.set(error);
      return error;
    }
  }

  async stop(): Promise<void> {
    const r = this.running();
    if (r) await this.call(() => this.api.captureStop(r.id));
  }

  async openFile(): Promise<void> {
    await this.call(async () => {
      const c = await this.api.captureOpenFile();
      if (!c) return;
      this.captures.update((list) => upsertCapture(list, c));
      await this.open(c.id);
    });
  }

  /** Shows a capture: an empty view, then the first rows. */
  async open(id: number): Promise<void> {
    this.activeId.set(id);
    this.stats.set(null);
    this.displayFilter.set('');
    this.filterError.set(null);
    this.selectedFrame.set(null);
    this.detail.set(null);
    this.sort.set({ by: 'number', dir: 'asc' });
    await this.refresh();
  }

  /** The captures of the (new) active project. */
  async reloadList(): Promise<void> {
    try {
      const list = await this.api.captureList();
      this.captures.set(list);
      if (!list.some((c) => c.id === this.activeId())) {
        const first = this.running() ?? list[0];
        if (first) await this.open(first.id);
      }
      this.error.set(null);
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  /** Starts the view over (new sort, filter or rows). */
  async refresh(): Promise<void> {
    this.window.clear();
    this.viewVersion.update((v) => v + 1);
    await this.fetchBlock(0);
  }

  /** Fetches one block of the view; the table asks for those it shows. */
  async fetchBlock(block: number): Promise<void> {
    const id = this.activeId();
    if (id === null) return;
    const version = this.viewVersion();
    const { by, dir } = this.sort();
    try {
      const page = await this.api.capturePackets(id, block * BLOCK, BLOCK, by, dir);
      if (this.activeId() !== id || this.viewVersion() !== version) return;
      this.window.put(block, page.rows);
      this.total.set(page.total);
      this.totalAll.set(page.totalAll);
      this.indexing.set(page.indexing);
      this.capped.set(page.capped);
      this.revision.update((v) => v + 1);
    } catch (e) {
      this.window.forget(block);
      this.error.set(toAppError(e));
    }
  }

  async setSort(by: PacketSort, dir: SortDir): Promise<void> {
    this.sort.set({ by, dir });
    await this.refresh();
  }

  validateFilter(expression: string): Promise<FilterValidation> {
    return this.api.captureValidateFilter(expression).catch((e) => ({
      valid: false,
      error: toAppError(e).message,
    }));
  }

  suggestFields(prefix: string) {
    return this.api.captureFilterFields(prefix, 30).catch(() => []);
  }

  /** Applies a display filter to the open capture (empty = all packets). */
  async applyFilter(expression: string): Promise<boolean> {
    const id = this.activeId();
    if (id === null) return false;
    this.filterBusy.set(true);
    try {
      await this.api.captureApplyFilter(id, expression);
      this.displayFilter.set(expression.trim());
      this.filterError.set(null);
      if (expression.trim()) {
        this.settings.update({ captureFilterHistory: remember(this.filterHistory(), expression) });
      }
      await this.refresh();
      return true;
    } catch (e) {
      this.filterError.set(toAppError(e).message);
      return false;
    } finally {
      this.filterBusy.set(false);
    }
  }

  /** Decodes a packet; an answer for a packet chosen earlier is dropped. */
  async selectPacket(frame: number | null): Promise<void> {
    const id = this.activeId();
    this.selectedFrame.set(frame);
    const seq = ++this.detailSeq;
    if (frame === null || id === null) {
      this.detail.set(null);
      return;
    }
    this.detailLoading.set(true);
    this.detailError.set(null);
    try {
      const d = await this.api.capturePacketDetail(id, frame);
      if (seq === this.detailSeq) this.detail.set(d);
    } catch (e) {
      if (seq === this.detailSeq) {
        this.detail.set(null);
        this.detailError.set(toAppError(e).message);
      }
    } finally {
      if (seq === this.detailSeq) this.detailLoading.set(false);
    }
  }

  async annotate(frame: number, marked: boolean, comment: string | null): Promise<void> {
    const id = this.activeId();
    if (id === null) return;
    await this.call(async () => {
      await this.api.captureAnnotate(id, frame, marked, comment);
      this.window.update(frame, { marked, comment });
      this.detail.update((d) => (d && d.frameNumber === frame ? { ...d, marked, comment } : d));
      this.revision.update((v) => v + 1);
    });
  }

  exportPackets(
    format: CaptureExportFormat,
    scope: ExportScope,
    frames: number[],
  ): Promise<string | null> {
    const id = this.activeId();
    if (id === null) return Promise.resolve(null);
    return this.api.captureExport(id, format, scope, frames).catch((e) => {
      this.error.set(toAppError(e));
      return null;
    });
  }

  saveAs(): Promise<string | null> {
    const id = this.activeId();
    if (id === null) return Promise.resolve(null);
    return this.api.captureSaveAs(id).catch((e) => {
      this.error.set(toAppError(e));
      return null;
    });
  }

  async remove(id: number, deleteFile: boolean): Promise<void> {
    await this.call(async () => {
      await this.api.captureDelete(id, deleteFile);
      this.captures.update((list) => list.filter((c) => c.id !== id));
      if (this.activeId() === id) {
        this.activeId.set(null);
        this.window.clear();
        this.total.set(0);
        this.totalAll.set(0);
        this.viewVersion.update((v) => v + 1);
        const next = this.captures()[0];
        if (next) await this.open(next.id);
      }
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
