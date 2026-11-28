import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Play, ShieldAlert, Square } from 'lucide';
import { ActionService } from '../../core/actions/action.service';
import { ScanRequest } from '../../core/models/scanner.models';
import { SettingsService } from '../../core/settings/settings.service';
import { describeError } from '../../core/errors/app-error';
import { ConfirmDialog } from '../../shared/confirm-dialog';
import { NsePicker } from './nse-picker';
import { applyProfile, copyName, matchesProfile, optionsOf } from './profile-logic';
import { Icon } from '../../shared/icon';
import {
  SCAN_TYPES,
  ScanForm,
  TIMINGS,
  allConfirmed,
  checkForm,
  previewArgs,
  rememberTargets,
  scanTypeInfo,
  splitTargets,
} from './scanner-logic';
import { NetworkScannerStore } from './scanner.store';

/**
 * The scan configurator: targets, technique, ports, detection, timing, limits and exclusions, the
 * confirmation for authorized networks and – for disturbing options – a second one in a dialog.
 * The argument preview is display only; the backend builds and checks the arguments itself.
 */
@Component({
  selector: 'app-scan-config',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ConfirmDialog, NsePicker],
  template: `
    <div class="profiles" role="group" aria-label="Scan-Profile">
      <label>
        <span>Profil</span>
        <select (change)="chooseProfile($any($event.target).value)">
          <option value="" [selected]="store.profileId() === null">— eigene Einstellungen —</option>
          <optgroup label="Vordefiniert">
            @for (p of builtinProfiles(); track p.id) {
              <option [value]="p.id" [selected]="store.profileId() === p.id">{{ p.name }}</option>
            }
          </optgroup>
          @if (userProfiles().length > 0) {
            <optgroup label="Eigene">
              @for (p of userProfiles(); track p.id) {
                <option [value]="p.id" [selected]="store.profileId() === p.id">{{ p.name }}</option>
              }
            </optgroup>
          }
        </select>
      </label>
      @if (store.profile(); as p) {
        <span class="dim desc" [title]="p.description">
          {{ p.description }}{{ changed() ? ' · geändert' : '' }}
        </span>
      } @else {
        <span class="grow"></span>
      }
      <button type="button" class="outline" (click)="openSave(false)">
        Als Profil speichern …
      </button>
      @if (store.profile(); as p) {
        <button type="button" class="outline" (click)="openSave(true)">Duplizieren</button>
        @if (!p.builtin) {
          <button type="button" class="outline" [disabled]="!changed()" (click)="update(p.id)">
            Änderungen speichern
          </button>
          <button type="button" class="outline" (click)="deletingProfile.set(p.id)">Löschen</button>
        }
      }
      <button
        type="button"
        class="outline"
        [disabled]="userProfiles().length === 0"
        (click)="exportProfiles()"
      >
        Exportieren
      </button>
      <button type="button" class="outline" (click)="importProfiles()">Importieren …</button>
    </div>
    @if (profileMessages().length > 0) {
      <ul class="messages" role="status">
        @for (m of profileMessages(); track $index) {
          <li>{{ m }}</li>
        }
      </ul>
    }
    <form
      class="grid"
      (submit)="$event.preventDefault(); requestStart()"
      aria-label="Scan konfigurieren"
    >
      <label class="wide">
        <span>Ziele</span>
        <input
          type="text"
          class="mono"
          spellcheck="false"
          autocomplete="off"
          placeholder="192.168.1.0/24  10.0.0.5  nas.local  fe80::1"
          [value]="form().targets"
          (input)="set({ targets: value($event) })"
          aria-describedby="targets-help"
        />
        <small id="targets-help" class="dim"
          >IP, Netz (bis /16), Bereich (10.0.0.10-20) oder Hostname; mehrere mit Leerzeichen</small
        >
      </label>
      <label>
        <span>Scan-Typ</span>
        <select [value]="form().scanType" (change)="set({ scanType: $any(value($event)) })">
          @for (type of types; track type.id) {
            <option [value]="type.id" [selected]="type.id === form().scanType">
              {{ type.label }} ({{ type.flag }}){{ type.privileged ? ' – Root' : '' }}
            </option>
          }
        </select>
        <small class="dim">{{ typeInfo().description }}</small>
      </label>
      <label>
        <span>Ports</span>
        <input
          type="text"
          class="mono"
          spellcheck="false"
          placeholder="Standard: Top 1000"
          [disabled]="discovery()"
          [value]="form().ports"
          (input)="set({ ports: value($event) })"
        />
        <small class="dim">z. B. 22,80,443 · 1-1024 · T:80,U:53</small>
      </label>
      <label>
        <span>Timing</span>
        <select [value]="form().timing" (change)="set({ timing: $any(value($event)) })">
          @for (t of timings; track t.id) {
            <option [value]="t.id" [selected]="t.id === form().timing">{{ t.label }}</option>
          }
        </select>
      </label>
      <fieldset class="checks">
        <legend>Erkennung</legend>
        <label class="check">
          <input
            type="checkbox"
            [disabled]="discovery()"
            [checked]="form().serviceDetection && !discovery()"
            (change)="set({ serviceDetection: checked($event) })"
          />
          Dienste &amp; Versionen (-sV)
        </label>
        <label class="check">
          <input
            type="checkbox"
            [disabled]="discovery()"
            [checked]="form().osDetection && !discovery()"
            (change)="set({ osDetection: checked($event) })"
          />
          Betriebssystem (-O, Root)
        </label>
        <label class="check">
          <input
            type="checkbox"
            [checked]="form().traceroute"
            (change)="set({ traceroute: checked($event) })"
          />
          Traceroute (Root)
        </label>
      </fieldset>
      <div class="wide scripts">
        <span class="label">NSE-Skripte</span>
        @for (name of form().scripts; track name) {
          <span class="chip mono">{{ name }}</span>
        } @empty {
          <span class="dim">keine</span>
        }
        <button type="button" class="outline" (click)="pickerOpen.set(true)">
          Skripte wählen …
        </button>
      </div>
      @if (expanded()) {
        <label>
          <span>Bezeichnung</span>
          <input
            type="text"
            placeholder="optional"
            [value]="form().label"
            (input)="set({ label: value($event) })"
          />
        </label>
        <label>
          <span>Parallelisierung</span>
          <input
            type="number"
            min="1"
            max="1024"
            placeholder="automatisch"
            [value]="form().maxParallelism"
            (input)="set({ maxParallelism: value($event) })"
          />
        </label>
        <label>
          <span>Host-Timeout (s)</span>
          <input
            type="number"
            min="1"
            max="86400"
            placeholder="keins"
            [value]="form().hostTimeoutSecs"
            (input)="set({ hostTimeoutSecs: value($event) })"
          />
        </label>
        <label>
          <span>Hosts ausschließen</span>
          <input
            type="text"
            class="mono"
            spellcheck="false"
            [value]="form().excludedHosts"
            (input)="set({ excludedHosts: value($event) })"
          />
        </label>
        <label>
          <span>Ports ausschließen</span>
          <input
            type="text"
            class="mono"
            spellcheck="false"
            [disabled]="discovery()"
            [value]="form().excludedPorts"
            (input)="set({ excludedPorts: value($event) })"
          />
        </label>
        <label class="wide">
          <span>Skript-Argumente</span>
          <input
            type="text"
            class="mono"
            spellcheck="false"
            placeholder="http-title.url=/admin  http.useragent=NetworkCommander"
            [value]="form().scriptArgs"
            (input)="set({ scriptArgs: value($event) })"
          />
        </label>
      }
      <div class="wide row">
        <button
          type="button"
          class="link"
          [attr.aria-expanded]="expanded()"
          (click)="expanded.set(!expanded())"
        >
          {{ expanded() ? 'Weniger Optionen' : 'Weitere Optionen' }}
        </button>
        <label class="check authorize">
          <input
            type="checkbox"
            [checked]="form().authorized"
            (change)="set({ authorized: checked($event) })"
          />
          Ich darf diese Netzwerke scannen (eigene oder ausdrücklich freigegebene Netze)
        </label>
        <span class="grow"></span>
        @if (store.scanning()) {
          <button type="button" class="outline" (click)="store.stop()">
            <app-icon [icon]="icons.stop" [size]="14" /> Stoppen
          </button>
        } @else {
          <button
            type="submit"
            class="primary"
            [disabled]="!available() || !check().request"
            [title]="actions.hint('SCANNER_START')"
          >
            <app-icon [icon]="icons.play" [size]="14" /> Scan starten
          </button>
        }
      </div>
      @if (check().privileged) {
        <p class="wide hint" role="note">
          <app-icon [icon]="icons.shield" [size]="14" />
          Dieser Scan braucht Administrator-/Root-Rechte (Raw Sockets; unter Windows Npcap). Network
          Commander erhöht keine Rechte – ohne sie bricht Nmap ab. TCP Connect geht ohne.
        </p>
      }
      @if (touched() && check().errors.length > 0) {
        <ul class="wide errors" role="alert">
          @for (error of check().errors; track error) {
            <li>{{ error }}</li>
          }
        </ul>
      }
      @if (check().request; as request) {
        <p class="wide preview">
          <span class="dim">Argumente:</span>
          <code class="mono">nmap {{ preview(request) }}</code>
        </p>
      }
    </form>

    @if (pickerOpen()) {
      <app-nse-picker
        [selected]="form().scripts"
        (done)="pickerOpen.set(false); set({ scripts: $event })"
        (cancelled)="pickerOpen.set(false)"
      />
    }

    @if (saving(); as draft) {
      <app-confirm-dialog
        title="Als Profil speichern"
        confirmLabel="Speichern"
        (confirmed)="saveProfile()"
        (cancelled)="saving.set(null)"
      >
        <label class="field">
          <span>Name</span>
          <input
            type="text"
            maxlength="80"
            [value]="draft.name"
            (input)="saving.set({ name: value($event), description: draft.description })"
          />
        </label>
        <label class="field">
          <span>Beschreibung</span>
          <input
            type="text"
            maxlength="500"
            [value]="draft.description"
            (input)="saving.set({ name: draft.name, description: value($event) })"
          />
        </label>
        @if (saveError(); as e) {
          <p class="error" role="alert">{{ e }}</p>
        }
      </app-confirm-dialog>
    }

    @if (deletingProfile(); as id) {
      <app-confirm-dialog
        title="Profil löschen?"
        confirmLabel="Löschen"
        [danger]="true"
        (confirmed)="deletingProfile.set(null); store.deleteProfile(id)"
        (cancelled)="deletingProfile.set(null)"
      >
        <p>
          Das eigene Profil „{{ store.profile()?.name }}“ wird gelöscht. Scans bleiben erhalten.
        </p>
      </app-confirm-dialog>
    }

    @if (confirming(); as reasons) {
      <app-confirm-dialog
        title="Potenziell störenden Scan starten?"
        confirmLabel="Trotzdem starten"
        [danger]="true"
        (confirmed)="startConfirmed()"
        (cancelled)="confirming.set(null)"
      >
        <p>Diese Optionen können Netzwerk oder Geräte belasten und Sicherheitssysteme auslösen:</p>
        <ul>
          @for (reason of reasons; track reason) {
            <li>{{ reason }}</li>
          }
        </ul>
        <p class="dim">Nur in Netzen starten, für die eine ausdrückliche Freigabe besteht.</p>
      </app-confirm-dialog>
    }
  `,
  styles: `
    .profiles {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 12px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--border);
      flex-wrap: wrap;
    }
    .profiles label {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .profiles .desc {
      flex: 1;
      min-width: 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .messages {
      margin: -6px 0 10px;
      padding-left: 18px;
      color: var(--text-dim);
    }
    .scripts {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .scripts .label {
      font-weight: 600;
      font-size: 12px;
    }
    .chip {
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 0 8px;
      font-size: 12px;
    }
    .field {
      margin-bottom: 8px;
    }
    .error {
      color: var(--danger);
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 10px 14px;
      align-items: start;
    }
    label {
      display: grid;
      gap: 3px;
      min-width: 0;
    }
    label > span,
    legend {
      font-weight: 600;
      font-size: 12px;
    }
    small {
      font-size: 11px;
    }
    .wide {
      grid-column: 1 / -1;
    }
    fieldset {
      border: 0;
      padding: 0;
      margin: 0;
      display: grid;
      gap: 4px;
    }
    .check {
      display: flex;
      align-items: center;
      gap: 6px;
      font-weight: normal;
    }
    .row {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .grow {
      flex: 1;
    }
    .row button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .link {
      color: var(--accent);
      padding: 2px 0;
    }
    .hint {
      display: flex;
      align-items: center;
      gap: 6px;
      margin: 0;
      color: var(--warn);
    }
    .errors {
      margin: 0;
      padding-left: 18px;
      color: var(--danger);
    }
    .preview {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .preview code {
      user-select: all;
    }
  `,
})
export class ScanConfig {
  /** Nmap is there. */
  readonly available = input.required<boolean>();

  protected readonly store = inject(NetworkScannerStore);
  protected readonly actions = inject(ActionService);
  private readonly settings = inject(SettingsService);

  protected readonly icons = { play: Play, stop: Square, shield: ShieldAlert };
  protected readonly types = SCAN_TYPES;
  protected readonly timings = TIMINGS;
  protected readonly form = this.store.form;
  protected readonly expanded = signal(false);
  protected readonly touched = signal(false);
  /** The reasons shown in the confirmation dialog. */
  protected readonly confirming = signal<readonly string[] | null>(null);
  protected readonly pickerOpen = signal(false);
  protected readonly saving = signal<{ name: string; description: string } | null>(null);
  protected readonly saveError = signal<string | null>(null);
  protected readonly deletingProfile = signal<string | null>(null);
  protected readonly profileMessages = signal<string[]>([]);
  protected readonly builtinProfiles = computed(() =>
    this.store.profiles().filter((p) => p.builtin),
  );
  protected readonly userProfiles = computed(() => this.store.profiles().filter((p) => !p.builtin));
  /** The form differs from the chosen profile. */
  protected readonly changed = computed(() => {
    const p = this.store.profile();
    return !!p && !matchesProfile(this.form(), p);
  });

  protected chooseProfile(id: string): void {
    this.profileMessages.set([]);
    const profile = this.store.profiles().find((p) => p.id === id) ?? null;
    this.store.profileId.set(profile?.id ?? null);
    if (profile) {
      this.form.update((f) => applyProfile(f, profile.options));
      this.touched.set(true);
    }
  }

  protected openSave(copy: boolean): void {
    const p = this.store.profile();
    const names = this.store.profiles().map((x) => x.name);
    this.saveError.set(null);
    this.saving.set({
      name: copy && p ? copyName(p.name, names) : '',
      description: copy && p ? p.description : '',
    });
  }

  protected async saveProfile(): Promise<void> {
    const draft = this.saving();
    if (!draft) return;
    const options = optionsOf(this.form());
    if (Array.isArray(options)) {
      this.saveError.set(options.join(' · '));
      return;
    }
    const error = await this.store.saveProfile({ id: null, ...draft, options });
    if (error) this.saveError.set(describeError(error));
    else this.saving.set(null);
  }

  protected async update(id: string): Promise<void> {
    const p = this.store.profile();
    const options = optionsOf(this.form());
    if (!p || Array.isArray(options)) {
      this.profileMessages.set(Array.isArray(options) ? options : []);
      return;
    }
    const error = await this.store.saveProfile({
      id,
      name: p.name,
      description: p.description,
      options,
    });
    this.profileMessages.set(error ? [describeError(error)] : ['Profil gespeichert']);
  }

  protected async exportProfiles(): Promise<void> {
    const p = this.store.profile();
    const ids = p && !p.builtin ? [p.id] : this.userProfiles().map((x) => x.id);
    const path = await this.store.exportProfiles(ids);
    if (path) this.profileMessages.set([`${ids.length} Profil(e) gespeichert: ${path}`]);
  }

  protected async importProfiles(): Promise<void> {
    const messages = await this.store.importProfiles();
    if (messages) this.profileMessages.set(messages);
  }

  protected readonly check = computed(() => checkForm(this.form()));
  protected readonly typeInfo = computed(() => scanTypeInfo(this.form().scanType));
  protected readonly discovery = computed(() => this.form().scanType === 'discovery');

  protected value(event: Event): string {
    return (event.target as HTMLInputElement).value;
  }

  protected checked(event: Event): boolean {
    return (event.target as HTMLInputElement).checked;
  }

  protected set(change: Partial<ScanForm>): void {
    this.touched.set(true);
    this.form.update((f) => {
      const next = { ...f, ...change };
      // new targets need the confirmation again, known ones keep it
      if (change.targets !== undefined) {
        const targets = splitTargets(change.targets);
        next.authorized = allConfirmed(targets, this.settings.settings().scannerConfirmedTargets);
      }
      if (change.scanType === 'discovery') {
        next.serviceDetection = false;
        next.osDetection = false;
        next.ports = '';
        next.excludedPorts = '';
      }
      return next;
    });
  }

  protected preview(request: ScanRequest): string {
    return previewArgs(request).join(' ');
  }

  /** The start button, the shortcut and the dashboard come here. */
  requestStart(): void {
    this.touched.set(true);
    const check = this.check();
    if (!check.request || !this.available() || this.store.scanning()) return;
    if (check.intrusive.length > 0) this.confirming.set(check.intrusive);
    else void this.start(check.request);
  }

  protected startConfirmed(): void {
    const request = this.check().request;
    this.confirming.set(null);
    if (request) void this.start({ ...request, intrusiveConfirmed: true });
  }

  private async start(request: ScanRequest): Promise<void> {
    const error = await this.store.start(request);
    if (!error) {
      this.settings.update({
        scannerConfirmedTargets: rememberTargets(
          this.settings.settings().scannerConfirmedTargets,
          request.targets,
        ),
      });
      this.touched.set(false);
    }
  }
}
