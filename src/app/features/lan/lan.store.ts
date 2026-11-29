import { Injectable, computed, inject, signal } from '@angular/core';
import { BackendApi } from '../../core/api/backend-api';
import { describeError, toAppError } from '../../core/errors/app-error';
import { I18n } from '../../core/i18n/i18n.service';
import {
  IDLE_PORT_SCAN,
  IDLE_STATE,
  LanInterface,
  LanScanOptions,
  LanScanState,
  PortScanState,
} from '../../core/models/models';
import { learnPorts } from '../../core/settings/settings.models';
import { SettingsService } from '../../core/settings/settings.service';
import { isRunning } from './lan-logic';
import { portScanSpec } from './port-scan-logic';

/** Pause between two rounds of a live scan. */
export const LIVE_PAUSE_MS = 5000;

/**
 * The LAN scan as the frontend sees it: the state the backend sends (`lan://state`), the
 * interfaces, and the commands start, stop and clear. A live scan starts the next round
 * `LIVE_PAUSE_MS` after the last one ended, keeping the list, until it is stopped.
 */
@Injectable({ providedIn: 'root' })
export class LanStore {
  private readonly api = inject(BackendApi);
  private readonly settings = inject(SettingsService);
  private readonly i18n = inject(I18n);

  readonly state = signal<LanScanState>(IDLE_STATE);
  readonly interfaces = signal<LanInterface[]>([]);
  /** The last command that failed, in words. */
  readonly error = signal<string | null>(null);
  /** A live scan is on (also during the pause between two rounds). */
  readonly live = signal(false);
  readonly running = computed(() => isRunning(this.state().phase) || this.live());
  /** The port scan of one device (`lan://ports`). */
  readonly portScan = signal<PortScanState>(IDLE_PORT_SCAN);
  /** The last port scan that could not start, in words. */
  readonly portScanError = signal<string | null>(null);

  private started: Promise<void> | null = null;
  private nextRound: ReturnType<typeof setTimeout> | null = null;

  /** Subscribes to the backend and loads state and interfaces; once. */
  init(): Promise<void> {
    this.started ??= this.load();
    return this.started;
  }

  private async load(): Promise<void> {
    await this.api.onLanState((state) => this.accept(state));
    await this.api.onPortScan((state) => this.acceptPorts(state));
    try {
      this.accept(await this.api.lanScanState());
      this.acceptPorts(await this.api.portScanState());
      await this.loadInterfaces();
    } catch {
      // no backend: the page says so
    }
  }

  /** The interfaces again (a cable may have been plugged in). */
  async loadInterfaces(): Promise<void> {
    try {
      this.interfaces.set(await this.api.lanInterfaces());
    } catch {
      // no backend
    }
  }

  /** Takes a state unless it belongs to an earlier scan than the one shown. */
  private accept(state: LanScanState): void {
    if (state.scanId < this.state().scanId) return;
    this.state.set(state);
    if (this.live() && state.phase === 'done' && this.nextRound === null) {
      this.nextRound = setTimeout(() => {
        this.nextRound = null;
        if (this.live()) void this.scan(true);
      }, LIVE_PAUSE_MS);
    }
  }

  /** Takes a port scan state unless it belongs to an earlier port scan. */
  private acceptPorts(state: PortScanState): void {
    if (state.scanId < this.portScan().scanId) return;
    this.portScan.set(state);
    // open ports are remembered: later scans and port scans check them too
    const known = this.settings.settings().learnedPorts;
    const learned = learnPorts(known, state.open);
    if (learned !== known) this.settings.update({ learnedPorts: learned });
  }

  /** Port scan of the device `ip` with what the settings say (dialog „Port-Scan einrichten“). */
  async startPortScan(ip: string): Promise<void> {
    this.portScanError.set(null);
    try {
      await this.i18n.synced();
      this.acceptPorts(
        await this.api.portScanStart(
          ip,
          portScanSpec(this.settings.settings().portScan, this.settings.settings().learnedPorts),
        ),
      );
    } catch (e) {
      this.portScanError.set(this.describe(e));
    }
  }

  async stopPortScan(): Promise<void> {
    try {
      this.acceptPorts(await this.api.portScanStop());
    } catch (e) {
      this.portScanError.set(this.describe(e));
    }
  }

  /** What the settings say a scan covers. */
  options(keep: boolean): LanScanOptions {
    const s = this.settings.settings();
    const known = s.scanInterface && this.interfaces().some((i) => i.name === s.scanInterface);
    return {
      interface: known ? s.scanInterface : null,
      range: s.scanRange,
      ports: s.scanPorts,
      extraPorts: [...s.learnedPorts],
      keep,
    };
  }

  /** Starts a scan in the mode of the settings (once or live). */
  async start(): Promise<void> {
    this.endLive();
    if (this.settings.settings().scanMode === 'live') this.live.set(true);
    await this.scan(false);
  }

  private async scan(keep: boolean): Promise<void> {
    this.error.set(null);
    try {
      // the backend writes its hints in the language of the UI
      await this.i18n.synced();
      this.accept(await this.api.lanScanStart(this.options(keep)));
    } catch (e) {
      this.endLive();
      this.error.set(this.describe(e));
    }
  }

  async stop(): Promise<void> {
    this.endLive();
    try {
      this.accept(await this.api.lanScanStop());
    } catch (e) {
      this.error.set(this.describe(e));
    }
  }

  async clear(): Promise<void> {
    this.endLive();
    this.error.set(null);
    try {
      this.accept(await this.api.lanScanClear());
    } catch (e) {
      this.error.set(this.describe(e));
    }
  }

  private describe(e: unknown): string {
    return describeError(toAppError(e), this.i18n.t());
  }

  private endLive(): void {
    this.live.set(false);
    if (this.nextRound !== null) clearTimeout(this.nextRound);
    this.nextRound = null;
  }
}
