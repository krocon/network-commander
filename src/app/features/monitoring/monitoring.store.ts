import { Injectable, computed, inject, signal } from '@angular/core';
import { BackendApi } from '../../core/api/backend-api';
import { AppError, toAppError } from '../../core/errors/app-error';
import {
  AcknowledgeRequest,
  HostMetrics,
  MetricHistoryQuery,
  MetricSeries,
  TimeRange,
  ZabbixConnectionStatus,
  ZabbixDashboardSummary,
  ZabbixDiscovery,
  ZabbixHost,
  ZabbixIntegrations,
  ZabbixProblem,
  ZabbixServer,
  ZabbixServerDraft,
} from '../../core/models/zabbix.models';
import { sortProblems } from './monitoring-alerts-logic';

/**
 * Network Monitoring: the Zabbix servers (secrets stay in the OS keychain, the frontend never
 * holds them after sending), the server on screen with its hosts, metrics, dashboard, history and
 * problems. A request for another server than the one on screen is dropped.
 */
@Injectable({ providedIn: 'root' })
export class MonitoringStore {
  private readonly api = inject(BackendApi);

  readonly servers = signal<ZabbixServer[]>([]);
  readonly serverId = signal<number | null>(null);
  readonly loaded = signal(false);
  readonly error = signal<AppError | null>(null);

  readonly hosts = signal<ZabbixHost[]>([]);
  readonly hostsLoading = signal(false);
  readonly selectedHostId = signal<string | null>(null);
  readonly metrics = signal<HostMetrics | null>(null);
  readonly discovery = signal<ZabbixDiscovery | null>(null);
  readonly dashboard = signal<ZabbixDashboardSummary | null>(null);
  readonly dashboardBusy = signal(false);
  readonly series = signal<MetricSeries[]>([]);
  readonly seriesBusy = signal(false);
  readonly problems = signal<ZabbixProblem[]>([]);
  readonly history = signal<ZabbixProblem[]>([]);
  readonly problemsBusy = signal(false);
  readonly integrations = signal<ZabbixIntegrations | null>(null);

  readonly server = computed(() => this.servers().find((s) => s.id === this.serverId()) ?? null);
  readonly selectedHost = computed(
    () => this.hosts().find((h) => h.hostId === this.selectedHostId()) ?? null,
  );
  readonly connected = computed(() =>
    this.servers().filter((s) => s.lastStatus === 'online' || s.lastStatus === 'warning'),
  );

  private started = false;

  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    await this.loadServers();
    this.loaded.set(true);
  }

  async loadServers(): Promise<void> {
    try {
      this.servers.set(await this.api.zabbixServers());
      if (this.serverId() === null || !this.server()) {
        this.serverId.set(this.servers().find((s) => s.enabled)?.id ?? null);
      }
      this.error.set(null);
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }

  choose(id: number): void {
    this.serverId.set(id);
    this.hosts.set([]);
    this.selectedHostId.set(null);
    this.metrics.set(null);
    this.discovery.set(null);
    this.dashboard.set(null);
    this.series.set([]);
    this.problems.set([]);
    this.history.set([]);
    this.integrations.set(null);
  }

  /** Saves a server; the secret is sent once and not kept here. */
  async saveServer(draft: ZabbixServerDraft, secret: string | null): Promise<AppError | null> {
    try {
      const saved = await this.api.zabbixServerSave(draft, secret || null);
      await this.loadServers();
      if (this.serverId() === null) this.serverId.set(saved.id);
      return null;
    } catch (e) {
      return toAppError(e);
    }
  }

  async deleteServer(id: number): Promise<void> {
    await this.run(async () => {
      await this.api.zabbixServerDelete(id);
      if (this.serverId() === id) this.serverId.set(null);
      await this.loadServers();
    });
  }

  async test(id: number): Promise<ZabbixConnectionStatus | null> {
    try {
      const status = await this.api.zabbixServerTest(id);
      await this.loadServers();
      return status;
    } catch (e) {
      this.error.set(toAppError(e));
      return null;
    }
  }

  /** Runs `work` for the server on screen; drops the answer when it changed meanwhile. */
  private async forServer<T>(
    work: (id: number) => Promise<T>,
    set: (v: T) => void,
    busy?: ReturnType<typeof signal<boolean>>,
  ): Promise<void> {
    const id = this.serverId();
    if (id === null) return;
    busy?.set(true);
    try {
      const v = await work(id);
      if (this.serverId() === id) {
        set(v);
        this.error.set(null);
      }
    } catch (e) {
      if (this.serverId() === id) this.error.set(toAppError(e));
    } finally {
      busy?.set(false);
    }
  }

  loadHosts(): Promise<void> {
    return this.forServer(
      (id) => this.api.zabbixHosts(id, null),
      (v) => this.hosts.set(v),
      this.hostsLoading,
    );
  }

  async selectHost(hostId: string | null): Promise<void> {
    this.selectedHostId.set(hostId);
    this.metrics.set(null);
    if (hostId === null) return;
    await this.forServer(
      (id) => this.api.zabbixHostMetrics(id, hostId),
      (v) => {
        if (this.selectedHostId() === hostId) this.metrics.set(v);
      },
    );
  }

  loadDiscovery(): Promise<void> {
    return this.forServer(
      (id) => this.api.zabbixDiscovery(id),
      (v) => this.discovery.set(v),
    );
  }

  /** One refresh at a time: a call while one runs is skipped (no overtaking). */
  async refreshDashboard(): Promise<void> {
    if (this.dashboardBusy()) return;
    await this.forServer(
      (id) => this.api.zabbixDashboard(id),
      (v) => this.dashboard.set(v),
      this.dashboardBusy,
    );
  }

  loadSeries(query: MetricHistoryQuery): Promise<void> {
    return this.forServer(
      (id) => this.api.zabbixMetricHistory(id, query),
      (v) => this.series.set(v),
      this.seriesBusy,
    );
  }

  async loadProblems(): Promise<void> {
    if (this.problemsBusy()) return;
    await this.forServer(
      (id) =>
        this.api.zabbixProblems(id, { minSeverity: null, hostId: null, unacknowledgedOnly: false }),
      (v) => this.problems.set(sortProblems(v)),
      this.problemsBusy,
    );
  }

  loadHistory(range: TimeRange): Promise<void> {
    return this.forServer(
      (id) => this.api.zabbixProblemHistory(id, range, null, null),
      (v) => this.history.set(v),
      this.problemsBusy,
    );
  }

  /** Acknowledges in Zabbix and puts the answer into the table at once. */
  async acknowledge(request: AcknowledgeRequest): Promise<AppError | null> {
    const id = this.serverId();
    if (id === null) return null;
    try {
      const updated = await this.api.zabbixAcknowledge(id, request);
      const byId = new Map(updated.map((p) => [p.eventId, p]));
      this.problems.update((list) =>
        sortProblems(
          list
            .map((p) => {
              const u = byId.get(p.eventId);
              return u
                ? { ...p, ...u, alerts: p.alerts, expression: p.expression ?? u.expression }
                : p;
            })
            .filter((p) => !(request.close && byId.has(p.eventId) && byId.get(p.eventId)?.rClock)),
        ),
      );
      return null;
    } catch (e) {
      return toAppError(e);
    }
  }

  loadIntegrations(): Promise<void> {
    return this.forServer(
      (id) => this.api.zabbixIntegrations(id),
      (v) => this.integrations.set(v),
    );
  }

  private async run(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
      this.error.set(null);
    } catch (e) {
      this.error.set(toAppError(e));
    }
  }
}
