import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';
import { ProjectsStore } from '../../core/state/projects.store';
import { BackendApi } from '../../core/api/backend-api';
import { AppError, toAppError } from '../../core/errors/app-error';
import {
  NseCatalog,
  ProfileDraft,
  ScanDiff,
  ScanHost,
  ScanProfile,
  ScanRequest,
  ScanSummary,
} from '../../core/models/scanner.models';
import {
  DEFAULT_FORM,
  DEFAULT_HOST_FILTER,
  HostFilter,
  ScanForm,
  filterHosts,
} from './scanner-logic';

/** Scans listed in the history at once. */
export const HISTORY_LIMIT = 200;

/** Wait after an update of a running scan before its hosts are fetched (updates come in bursts). */
export const LIVE_RELOAD_MS = 300;

/** Whether an update of a running scan reports other hosts than before. */
export function liveHostsChanged(before: ScanSummary | undefined, scan: ScanSummary): boolean {
  return (
    scan.status === 'running' &&
    (before?.onlineCount !== scan.onlineCount || before?.openPortCount !== scan.openPortCount)
  );
}

/** The address a host keeps between its live report and the stored result. */
function hostKey(host: ScanHost): string | null {
  return host.ip ?? host.ipv6 ?? host.mac;
}

/** `scan` put into `list` (newest first). */
export function upsertScan(list: readonly ScanSummary[], scan: ScanSummary): ScanSummary[] {
  const next = list.some((s) => s.id === scan.id)
    ? list.map((s) => (s.id === scan.id ? scan : s))
    : [scan, ...list];
  return next.sort((a, b) => b.startedAt - a.startedAt || b.id - a.id);
}

/**
 * The Network Scanner: the scan history, the open scan with its hosts, the chosen host and the
 * filters. Hosts are only held for the open scan; everything else stays in SQLite.
 */
@Injectable({ providedIn: 'root' })
export class NetworkScannerStore {
  private readonly api = inject(BackendApi);
  private readonly projects = inject(ProjectsStore);

  /** The configurator, kept while the user goes to other pages. */
  readonly form = signal<ScanForm>(DEFAULT_FORM);
  readonly scans = signal<ScanSummary[]>([]);
  readonly activeScanId = signal<number | null>(null);
  readonly hosts = signal<ScanHost[]>([]);
  readonly selectedHostId = signal<number | null>(null);
  readonly filter = signal<HostFilter>(DEFAULT_HOST_FILTER);
  readonly error = signal<AppError | null>(null);
  readonly loaded = signal(false);
  /** Raw XML of the open scan, once asked for. */
  readonly rawXml = signal<string | null>(null);
  readonly profiles = signal<ScanProfile[]>([]);
  /** The profile chosen in the configurator; `null` = own settings. */
  readonly profileId = signal<string | null>(null);
  readonly catalog = signal<NseCatalog | null>(null);
  readonly catalogLoading = signal(false);
  readonly diff = signal<ScanDiff | null>(null);
  readonly diffLoading = signal(false);

  readonly profile = computed(() => this.profiles().find((p) => p.id === this.profileId()) ?? null);
  readonly activeScan = computed(
    () => this.scans().find((s) => s.id === this.activeScanId()) ?? null,
  );
  readonly runningScan = computed(() => this.scans().find((s) => s.status === 'running') ?? null);
  readonly scanning = computed(() => this.runningScan() !== null);
  readonly selectedHost = computed(
    () => this.hosts().find((h) => h.id === this.selectedHostId()) ?? null,
  );
  readonly onlineHosts = computed(() => this.hosts().filter((h) => h.status === 'up'));
  readonly filteredHosts = computed(() => filterHosts(this.hosts(), this.filter()));
  readonly openPortCount = computed(() =>
    this.hosts().reduce((sum, h) => sum + h.openPortCount, 0),
  );
  /** The newest finished scan (dashboard figures). */
  readonly lastFinished = computed(() => this.scans().find((s) => s.status === 'finished') ?? null);

  private started = false;
  private readonly off: (() => void)[] = [];
  private liveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.off.forEach((f) => f());
      if (this.liveTimer !== null) clearTimeout(this.liveTimer);
    });
  }

  /** Loads the history and follows running scans. Safe to call more than once. */
  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.projects.onChange(() => void this.reloadList());
    try {
      this.off.push(await this.api.onScannerUpdated((scan) => this.onUpdate(scan)));
      void this.loadProfiles();
      const listed = await this.api.listScans(HISTORY_LIMIT, 0);
      this.scans.update((now) => now.reduce(upsertScan, listed));
      this.error.set(null);
      const first = this.runningScan() ?? this.scans()[0];
      if (first && this.activeScanId() === null) await this.open(first.id);
    } catch (e) {
      this.error.set(toAppError(e));
    } finally {
      this.loaded.set(true);
    }
  }

  /** The scans of the (new) active project. */
  async reloadList(): Promise<void> {
    try {
      const listed = await this.api.listScans(HISTORY_LIMIT, 0);
      this.scans.set(listed);
      if (!listed.some((s) => s.id === this.activeScanId())) {
        this.activeScanId.set(null);
        this.hosts.set([]);
        this.selectedHostId.set(null);
        this.diff.set(null);
        if (listed[0]) await this.open(listed[0].id);
      }
      this.error.set(null);
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  private onUpdate(scan: ScanSummary): void {
    const before = this.scans().find((s) => s.id === scan.id);
    this.scans.update((list) => upsertScan(list, scan));
    const ended = before?.status === 'running' && scan.status !== 'running';
    if (ended && this.activeScanId() === scan.id) void this.open(scan.id);
    else if (this.activeScanId() === scan.id && liveHostsChanged(before, scan)) {
      this.reloadLiveSoon(scan.id);
    }
  }

  /** Fetches the hosts a running scan found so far, once per burst of updates. */
  private reloadLiveSoon(id: number): void {
    if (this.liveTimer !== null) return;
    this.liveTimer = setTimeout(() => {
      this.liveTimer = null;
      if (this.activeScanId() === id && this.activeScan()?.status === 'running') {
        void this.open(id);
      }
    }, LIVE_RELOAD_MS);
  }

  /** Starts a scan and opens it. Resolves with the error, if any. */
  async start(request: ScanRequest): Promise<AppError | null> {
    try {
      const scan = await this.api.startScan(request);
      this.scans.update((list) => upsertScan(list, scan));
      this.activeScanId.set(scan.id);
      this.hosts.set([]);
      this.selectedHostId.set(null);
      this.rawXml.set(null);
      this.error.set(null);
      return null;
    } catch (e) {
      const error = toAppError(e);
      this.error.set(error);
      return error;
    }
  }

  async stop(): Promise<void> {
    const running = this.runningScan();
    if (!running) return;
    try {
      await this.api.stopScan(running.id);
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  /** Shows a scan of the history with its hosts. */
  async open(id: number): Promise<void> {
    const same = this.activeScanId() === id;
    this.activeScanId.set(id);
    if (!same) this.rawXml.set(null);
    try {
      const detail = await this.api.scanDetail(id);
      if (this.activeScanId() !== id) return;
      const latest = this.scans().find((s) => s.id === id);
      // an event may have told more than this answer (the scan ended meanwhile)
      if (!latest || latest.status === detail.summary.status) {
        this.scans.update((list) => upsertScan(list, detail.summary));
      }
      // the chosen host stays chosen when the live report becomes the stored result
      const chosen = same ? this.selectedHost() : null;
      const key = chosen ? hostKey(chosen) : null;
      this.hosts.set(detail.hosts);
      const kept =
        detail.hosts.find((h) => h.id === this.selectedHostId()) ??
        (key ? detail.hosts.find((h) => hostKey(h) === key) : undefined);
      this.selectedHostId.set(kept?.id ?? null);
      this.error.set(null);
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  async loadRawXml(): Promise<void> {
    const id = this.activeScanId();
    if (id === null) return;
    try {
      const xml = await this.api.scanRawXml(id);
      if (this.activeScanId() === id) this.rawXml.set(xml);
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  async remove(id: number): Promise<void> {
    try {
      await this.api.deleteScan(id);
      this.scans.update((list) => list.filter((s) => s.id !== id));
      if (this.activeScanId() === id) {
        this.activeScanId.set(null);
        this.hosts.set([]);
        this.selectedHostId.set(null);
        this.rawXml.set(null);
        const next = this.scans()[0];
        if (next) await this.open(next.id);
      }
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  async loadProfiles(): Promise<void> {
    try {
      this.profiles.set(await this.api.listProfiles());
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  /** Saves a profile and chooses it; resolves with the error, if any. */
  async saveProfile(draft: ProfileDraft): Promise<AppError | null> {
    try {
      const saved = await this.api.saveProfile(draft);
      await this.loadProfiles();
      this.profileId.set(saved.id);
      return null;
    } catch (e) {
      return toAppError(e);
    }
  }

  async deleteProfile(id: string): Promise<void> {
    try {
      await this.api.deleteProfile(id);
      if (this.profileId() === id) this.profileId.set(null);
      await this.loadProfiles();
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  /** Writes profiles to a file the user picks; resolves with its path. */
  async exportProfiles(ids: string[]): Promise<string | null> {
    try {
      return await this.api.exportProfiles(ids);
    } catch (e) {
      this.error.set(toAppError(e));
      return null;
    }
  }

  /** Reads profiles from a file the user picks; resolves with what to tell. */
  async importProfiles(): Promise<string[] | null> {
    try {
      const result = await this.api.importProfiles();
      if (!result) return null;
      await this.loadProfiles();
      return [`${result.imported.length} Profile importiert`, ...result.warnings];
    } catch (e) {
      this.error.set(toAppError(e));
      return null;
    }
  }

  /** The NSE scripts of the local Nmap (once). */
  async loadCatalog(): Promise<void> {
    if (this.catalog()?.scripts.length || this.catalogLoading()) return;
    this.catalogLoading.set(true);
    try {
      this.catalog.set(await this.api.nseCatalog());
    } catch (e) {
      this.error.set(toAppError(e));
    } finally {
      this.catalogLoading.set(false);
    }
  }

  nseSource(name: string): Promise<string> {
    return this.api.nseSource(name);
  }

  async compare(a: number, b: number): Promise<void> {
    this.diffLoading.set(true);
    try {
      this.diff.set(await this.api.compareScans(a, b));
      this.error.set(null);
    } catch (e) {
      this.diff.set(null);
      this.error.set(toAppError(e));
    } finally {
      this.diffLoading.set(false);
    }
  }

  selectHost(id: number | null): void {
    this.selectedHostId.set(id);
  }

  setFilter(change: Partial<HostFilter>): void {
    this.filter.update((f) => ({ ...f, ...change }));
  }
}
