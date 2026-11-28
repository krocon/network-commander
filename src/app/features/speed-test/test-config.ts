import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Play, Server, ShieldAlert, Square } from 'lucide';
import { describeError } from '../../core/errors/app-error';
import { IpVersion, Protocol } from '../../core/models/iperf.models';
import { ConfirmDialog } from '../../shared/confirm-dialog';
import { Icon } from '../../shared/icon';
import {
  MODES,
  SpeedForm,
  checkSpeedForm,
  effectiveProtocol,
  formOfConfig,
} from './speed-test-logic';
import { SpeedTestStore } from './speed-test.store';

const BINDS = [
  { value: '127.0.0.1', label: '127.0.0.1 – nur dieser Rechner' },
  { value: '::1', label: '::1 – nur dieser Rechner (IPv6)' },
  { value: '0.0.0.0', label: '0.0.0.0 – alle IPv4-Schnittstellen' },
  { value: '::', label: ':: – alle IPv6-Schnittstellen' },
];

/** Configurator of a measurement, its profiles and the local iPerf3 server. */
@Component({
  selector: 'app-test-config',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmDialog, Icon],
  template: `
    <div class="profiles" role="group" aria-label="Testprofile">
      <label>
        <span>Profil</span>
        <select (change)="loadProfile($any($event.target).value)">
          <option value="" [selected]="profileId() === null">— eigene Einstellungen —</option>
          @for (p of store.profiles(); track p.id) {
            <option [value]="p.id" [selected]="profileId() === p.id">{{ p.name }}</option>
          }
        </select>
      </label>
      <span class="grow"></span>
      <button type="button" class="outline" [disabled]="!check().config" (click)="naming.set('')">
        Als Profil speichern …
      </button>
      @if (profileId() !== null) {
        <button type="button" class="outline" (click)="deleting.set(true)">Profil löschen</button>
      }
    </div>

    <form
      class="grid"
      aria-label="Messung konfigurieren"
      (submit)="$event.preventDefault(); start()"
    >
      <fieldset class="wide modes">
        <legend>Modus</legend>
        @for (m of modes; track m.id) {
          <label class="radio" [title]="m.description">
            <input
              type="radio"
              name="mode"
              [value]="m.id"
              [checked]="form().mode === m.id"
              (change)="set({ mode: m.id })"
            />
            {{ m.label }}
          </label>
        }
        <small class="dim">{{ modeDescription() }}</small>
      </fieldset>
      <label class="two">
        <span>Server</span>
        <input
          type="text"
          class="mono"
          spellcheck="false"
          placeholder="iperf.example.net oder 192.168.1.10"
          [value]="form().serverAddress"
          (input)="set({ serverAddress: value($event) })"
        />
      </label>
      <label>
        <span>Port</span>
        <input
          type="number"
          min="1"
          max="65535"
          [value]="form().port"
          (input)="set({ port: value($event) })"
        />
      </label>
      <label>
        <span>Protokoll</span>
        <select [disabled]="fixedProtocol()" (change)="set({ protocol: $any(value($event)) })">
          @for (p of protocols; track p) {
            <option [value]="p" [selected]="protocol() === p">{{ p.toUpperCase() }}</option>
          }
        </select>
      </label>
      <label>
        <span>Dauer (s)</span>
        <input
          type="number"
          min="1"
          max="3600"
          [value]="form().durationSecs"
          (input)="set({ durationSecs: value($event) })"
        />
      </label>
      <label>
        <span>Intervall (s)</span>
        <input
          type="text"
          inputmode="decimal"
          [value]="form().intervalSecs"
          (input)="set({ intervalSecs: value($event) })"
        />
      </label>
      <label>
        <span>Parallele Streams</span>
        <input
          type="number"
          min="1"
          max="128"
          [value]="form().parallelStreams"
          (input)="set({ parallelStreams: value($event) })"
        />
      </label>
      <label>
        <span>Zielbandbreite (Mbit/s)</span>
        <input
          type="text"
          inputmode="decimal"
          placeholder="unbegrenzt (UDP: 1)"
          [value]="form().targetBandwidthMbps"
          (input)="set({ targetBandwidthMbps: value($event) })"
        />
      </label>
      @if (expanded()) {
        <label>
          <span>TCP MSS</span>
          <input
            type="number"
            min="88"
            max="9216"
            [disabled]="protocol() !== 'tcp'"
            [value]="form().tcpMss"
            (input)="set({ tcpMss: value($event) })"
          />
        </label>
        <label>
          <span>Fenstergröße (KB)</span>
          <input
            type="number"
            min="1"
            [value]="form().windowSizeKb"
            (input)="set({ windowSizeKb: value($event) })"
          />
        </label>
        <label>
          <span>DSCP / QoS (0–63)</span>
          <input
            type="number"
            min="0"
            max="63"
            [value]="form().dscp"
            (input)="set({ dscp: value($event) })"
          />
        </label>
        <label>
          <span>IP-Version</span>
          <select (change)="set({ ipVersion: $any(value($event)) })">
            @for (v of ipVersions; track v.id) {
              <option [value]="v.id" [selected]="form().ipVersion === v.id">{{ v.label }}</option>
            }
          </select>
        </label>
        <label>
          <span>Bezeichnung</span>
          <input
            type="text"
            maxlength="120"
            [value]="form().label"
            (input)="set({ label: value($event) })"
          />
        </label>
        <label>
          <span>Standort</span>
          <input
            type="text"
            maxlength="80"
            list="speed-locations"
            placeholder="z. B. Büro, Keller"
            [value]="form().location"
            (input)="set({ location: value($event) })"
          />
          <datalist id="speed-locations">
            @for (l of store.locationNames(); track l) {
              <option [value]="l"></option>
            }
          </datalist>
        </label>
      }
      <div class="wide row">
        <button
          type="button"
          class="link"
          [attr.aria-expanded]="expanded()"
          (click)="expanded.set(!expanded())"
        >
          {{
            expanded()
              ? 'Weniger Optionen'
              : 'Weitere Optionen (MSS, Fenster, DSCP, IPv4/IPv6, Standort)'
          }}
        </button>
        <span class="grow"></span>
        @if (store.running()) {
          <button type="button" class="outline" (click)="store.stop()">
            <app-icon [icon]="icons.stop" [size]="14" /> Stoppen
          </button>
        } @else {
          <button type="submit" class="primary" [disabled]="!available() || !check().config">
            <app-icon [icon]="icons.play" [size]="14" /> Messung starten
          </button>
        }
      </div>
      @for (note of check().notes; track note) {
        <p class="wide note" role="note">{{ note }}</p>
      }
      @if (touched() && check().errors.length > 0) {
        <ul class="wide errors" role="alert">
          @for (e of check().errors; track e) {
            <li>{{ e }}</li>
          }
        </ul>
      }
      @if (startError(); as e) {
        <p class="wide errors" role="alert">{{ e }}</p>
      }
    </form>

    <section class="server" aria-label="Lokaler iPerf3-Server">
      <h3><app-icon [icon]="icons.server" [size]="14" /> Lokaler Server</h3>
      @if (store.server(); as s) {
        <span class="dim"
          >läuft auf <code class="mono">{{ s.bindAddress }}:{{ s.port }}</code
          >{{ s.oneOff ? ' (endet nach einem Test)' : '' }}</span
        >
        <button type="button" class="outline" (click)="store.stopServer()">Server stoppen</button>
      } @else {
        <label>
          <span class="dim">Lauschen auf</span>
          <select (change)="bind.set($any($event.target).value)">
            @for (b of binds; track b.value) {
              <option [value]="b.value" [selected]="bind() === b.value">{{ b.label }}</option>
            }
          </select>
        </label>
        <label>
          <span class="dim">Port</span>
          <input
            type="number"
            min="1"
            max="65535"
            class="port"
            [value]="serverPort()"
            (input)="serverPort.set(value($event))"
          />
        </label>
        <label class="check">
          <input
            type="checkbox"
            [checked]="oneOff()"
            (change)="oneOff.set($any($event.target).checked)"
          />
          nach einem Test beenden
        </label>
        <button type="button" class="outline" [disabled]="!available()" (click)="startServer()">
          Server starten
        </button>
      }
      @if (serverError(); as e) {
        <p class="errors" role="alert">{{ e }}</p>
      }
    </section>

    @if (naming() !== null) {
      <app-confirm-dialog
        title="Als Testprofil speichern"
        confirmLabel="Speichern"
        (confirmed)="saveProfile()"
        (cancelled)="naming.set(null)"
      >
        <label class="field">
          <span>Name</span>
          <input
            type="text"
            maxlength="80"
            [value]="naming()"
            (input)="naming.set(value($event))"
          />
        </label>
        @if (profileError(); as e) {
          <p class="errors" role="alert">{{ e }}</p>
        }
      </app-confirm-dialog>
    }
    @if (deleting()) {
      <app-confirm-dialog
        title="Testprofil löschen?"
        confirmLabel="Löschen"
        [danger]="true"
        (confirmed)="deleteProfile()"
        (cancelled)="deleting.set(false)"
      >
        <p>
          Zeitpläne, die dieses Profil nutzen, werden ebenfalls gelöscht. Messungen bleiben
          erhalten.
        </p>
      </app-confirm-dialog>
    }
    @if (exposing()) {
      <app-confirm-dialog
        title="Server im Netzwerk öffnen?"
        confirmLabel="Öffnen"
        [danger]="true"
        (confirmed)="startServer(true)"
        (cancelled)="exposing.set(false)"
      >
        <p>
          <app-icon [icon]="icons.shield" [size]="14" />
          Auf {{ bind() }} ist der iPerf3-Server von anderen Geräten im Netz erreichbar. Das
          Betriebssystem fragt womöglich nach einer Firewall-Freigabe. Nur in vertrauenswürdigen
          Netzen und nur so lange wie nötig.
        </p>
      </app-confirm-dialog>
    }
  `,
  styles: `
    .profiles,
    .server,
    .row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .profiles {
      margin-bottom: 12px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--border);
    }
    .profiles label,
    .server label {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .grow {
      flex: 1;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px 14px;
    }
    .grid > label {
      display: grid;
      gap: 3px;
      min-width: 0;
    }
    label > span,
    legend {
      font-weight: 600;
      font-size: 12px;
    }
    .wide {
      grid-column: 1 / -1;
    }
    .two {
      grid-column: span 2;
    }
    fieldset {
      border: 0;
      margin: 0;
      padding: 0;
      display: flex;
      gap: 14px;
      align-items: center;
      flex-wrap: wrap;
    }
    .radio,
    .check {
      display: flex;
      align-items: center;
      gap: 5px;
    }
    .link {
      color: var(--accent);
      padding: 2px 0;
    }
    .row button,
    .server button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .note {
      margin: 0;
      color: var(--warn);
    }
    .errors {
      margin: 0;
      padding-left: 18px;
      color: var(--danger);
    }
    .server {
      margin-top: 12px;
      padding-top: 10px;
      border-top: 1px solid var(--border);
    }
    .server h3 {
      font-size: 12px;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .port {
      width: 90px;
    }
    .field {
      display: grid;
      gap: 3px;
    }
  `,
})
export class TestConfig {
  readonly available = input.required<boolean>();
  protected readonly store = inject(SpeedTestStore);

  protected readonly icons = { play: Play, stop: Square, server: Server, shield: ShieldAlert };
  protected readonly modes = MODES;
  protected readonly protocols: readonly Protocol[] = ['tcp', 'udp'];
  protected readonly ipVersions: readonly { id: IpVersion; label: string }[] = [
    { id: 'auto', label: 'automatisch' },
    { id: 'ipv4', label: 'nur IPv4 (-4)' },
    { id: 'ipv6', label: 'nur IPv6 (-6)' },
  ];
  protected readonly binds = BINDS;
  protected readonly form = this.store.form;
  protected readonly expanded = signal(false);
  protected readonly touched = signal(false);
  protected readonly startError = signal<string | null>(null);
  protected readonly profileId = signal<number | null>(null);
  protected readonly naming = signal<string | null>(null);
  protected readonly profileError = signal<string | null>(null);
  protected readonly deleting = signal(false);
  protected readonly bind = signal('127.0.0.1');
  protected readonly serverPort = signal('5201');
  protected readonly oneOff = signal(false);
  protected readonly serverError = signal<string | null>(null);
  protected readonly exposing = signal(false);

  protected readonly check = computed(() => checkSpeedForm(this.form()));
  protected readonly protocol = computed(() => effectiveProtocol(this.form()));
  protected readonly fixedProtocol = computed(
    () => this.form().mode === 'tcpClient' || this.form().mode === 'udpClient',
  );
  protected readonly modeDescription = computed(
    () => MODES.find((m) => m.id === this.form().mode)?.description ?? '',
  );

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected set(change: Partial<SpeedForm>): void {
    this.touched.set(true);
    this.startError.set(null);
    this.form.update((f) => {
      const next = { ...f, ...change };
      if (change.mode === 'tcpClient') next.protocol = 'tcp';
      if (change.mode === 'udpClient') next.protocol = 'udp';
      return next;
    });
  }

  protected loadProfile(value: string): void {
    const profile = this.store.profiles().find((p) => String(p.id) === value) ?? null;
    this.profileId.set(profile?.id ?? null);
    if (profile) this.form.set(formOfConfig(profile.config));
  }

  async start(): Promise<void> {
    this.touched.set(true);
    const config = this.check().config;
    if (!config || !this.available() || this.store.running()) return;
    const error = await this.store.start(config);
    this.startError.set(error ? describeError(error) : null);
  }

  protected async saveProfile(): Promise<void> {
    const config = this.check().config;
    const name = (this.naming() ?? '').trim();
    if (!config || !name) {
      this.profileError.set('Name und eine gültige Konfiguration sind nötig');
      return;
    }
    const error = await this.store.saveProfile(name, config);
    if (error) this.profileError.set(describeError(error));
    else {
      this.naming.set(null);
      this.profileError.set(null);
      this.profileId.set(this.store.profiles().find((p) => p.name === name)?.id ?? null);
    }
  }

  protected async deleteProfile(): Promise<void> {
    const id = this.profileId();
    this.deleting.set(false);
    if (id === null) return;
    await this.store.deleteProfile(id);
    this.profileId.set(null);
  }

  protected async startServer(confirmed = false): Promise<void> {
    const exposed = this.bind() !== '127.0.0.1' && this.bind() !== '::1';
    if (exposed && !confirmed) {
      this.exposing.set(true);
      return;
    }
    this.exposing.set(false);
    const port = Number(this.serverPort());
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      this.serverError.set('Port zwischen 1 und 65535');
      return;
    }
    const error = await this.store.startServer({
      bindAddress: this.bind(),
      port,
      oneOff: this.oneOff(),
      exposeConfirmed: confirmed,
    });
    this.serverError.set(error ? describeError(error) : null);
  }
}
