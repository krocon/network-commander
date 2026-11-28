import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Pencil, Plug, Plus, ShieldAlert, Trash2 } from 'lucide';
import { describeError } from '../../core/errors/app-error';
import { ZabbixServer } from '../../core/models/zabbix.models';
import { ConfirmDialog } from '../../shared/confirm-dialog';
import { formatDateTime } from '../../shared/format';
import { Icon } from '../../shared/icon';
import { StatusBadge } from '../../shared/status-badge';
import {
  EMPTY_SERVER_FORM,
  ServerForm,
  checkServerForm,
  endpointPreview,
  securityNotes,
  serverStatusKind,
  serverStatusText,
} from './monitoring-logic';
import { MonitoringStore } from './monitoring.store';

/**
 * Zabbix servers in Tools & Integrations: list, add, edit, test, remove. The token or password is
 * typed here, sent once to Rust, which stores it in the OS keychain; it is never shown again.
 */
@Component({
  selector: 'app-zabbix-servers',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmDialog, Icon, StatusBadge],
  template: `
    <div class="head">
      <h2>Zabbix API</h2>
      <span class="grow"></span>
      <button type="button" class="outline" (click)="edit(null)">
        <app-icon [icon]="icons.add" [size]="14" /> Server hinzufügen
      </button>
    </div>
    @if (store.servers().length === 0) {
      <p class="dim">
        Noch kein Zabbix-Server. Network Commander fragt Zabbix über die JSON-RPC-API ab; API-Token
        oder Passwort liegen nur im Schlüsselbund des Betriebssystems.
      </p>
    }
    <ul class="list">
      @for (s of store.servers(); track s.id) {
        <li>
          <div class="line">
            <strong>{{ s.name }}</strong>
            <app-status-badge [kind]="kind(s.lastStatus)">{{ text(s) }}</app-status-badge>
            @if (s.lastVersion) {
              <span class="dim">Zabbix {{ s.lastVersion }}</span>
            }
            <span class="grow"></span>
            <button type="button" class="outline" [disabled]="testing() === s.id" (click)="test(s)">
              <app-icon [icon]="icons.test" [size]="14" />
              {{ testing() === s.id ? 'Teste …' : 'Verbindung testen' }}
            </button>
            <button type="button" [attr.aria-label]="s.name + ' bearbeiten'" (click)="edit(s)">
              <app-icon [icon]="icons.edit" [size]="14" />
            </button>
            <button
              type="button"
              [attr.aria-label]="s.name + ' entfernen'"
              (click)="deleting.set(s)"
            >
              <app-icon [icon]="icons.trash" [size]="14" />
            </button>
          </div>
          <small class="dim mono"
            >{{ s.apiEndpoint }} ·
            {{ s.authMode === 'token' ? 'API-Token' : 'Benutzer ' + s.username
            }}{{ s.hasSecret ? ' (im Schlüsselbund)' : ' (Geheimnis fehlt)' }}</small
          >
          @if (s.lastCheckedAt) {
            <small class="dim"> · geprüft {{ time(s.lastCheckedAt) }}</small>
          }
          @if (s.lastError) {
            <p class="error" role="alert">{{ s.lastError }}</p>
          }
          @if (s.apiEndpoint.startsWith('http://') || s.allowInsecureTls) {
            <p class="warn"><app-icon [icon]="icons.shield" [size]="13" /> {{ insecureText(s) }}</p>
          }
        </li>
      }
    </ul>
    @if (form(); as f) {
      <app-confirm-dialog
        [title]="f.id ? 'Zabbix-Server bearbeiten' : 'Zabbix-Server hinzufügen'"
        confirmLabel="Speichern"
        (confirmed)="save()"
        (cancelled)="form.set(null)"
      >
        <div class="form">
          <label
            ><span>Name</span
            ><input
              type="text"
              maxlength="80"
              [value]="f.name"
              (input)="set({ name: value($event) })"
          /></label>
          <label
            ><span>URL</span
            ><input
              type="url"
              class="mono"
              spellcheck="false"
              placeholder="https://zabbix.example.com"
              [value]="f.url"
              (input)="set({ url: value($event) })"
          /></label>
          <small class="dim"
            >Endpoint: <code class="mono">{{ endpoint() ?? '–' }}</code></small
          >
          <fieldset>
            <legend>Anmeldung</legend>
            <label class="check"
              ><input
                type="radio"
                name="auth"
                [checked]="f.authMode === 'token'"
                (change)="set({ authMode: 'token' })"
              />
              API-Token</label
            >
            <label class="check"
              ><input
                type="radio"
                name="auth"
                [checked]="f.authMode === 'credentials'"
                (change)="set({ authMode: 'credentials' })"
              />
              Benutzer und Passwort</label
            >
          </fieldset>
          @if (f.authMode === 'credentials') {
            <label
              ><span>Benutzer</span
              ><input
                type="text"
                autocomplete="off"
                [value]="f.username"
                (input)="set({ username: value($event) })"
            /></label>
          }
          <label>
            <span
              >{{ f.authMode === 'token' ? 'API-Token' : 'Passwort'
              }}{{ editingHasSecret() ? ' (leer = unverändert)' : '' }}</span
            >
            <input
              type="password"
              autocomplete="new-password"
              [value]="f.secret"
              (input)="set({ secret: value($event) })"
            />
          </label>
          <label class="check"
            ><input
              type="checkbox"
              [checked]="f.allowInsecureTls"
              (change)="set({ allowInsecureTls: checked($event) })"
            />
            Zertifikat nicht prüfen (nur Labornetz)</label
          >
          <label class="check"
            ><input
              type="checkbox"
              [checked]="f.enabled"
              (change)="set({ enabled: checked($event) })"
            />
            eingeschaltet</label
          >
          @for (n of notes(); track n) {
            <p class="warn"><app-icon [icon]="icons.shield" [size]="13" /> {{ n }}</p>
          }
          @if (formErrors().length && touched()) {
            <ul class="error" role="alert">
              @for (e of formErrors(); track e) {
                <li>{{ e }}</li>
              }
            </ul>
          }
          @if (saveError(); as e) {
            <p class="error" role="alert">{{ e }}</p>
          }
        </div>
      </app-confirm-dialog>
    }
    @if (deleting(); as s) {
      <app-confirm-dialog
        title="Zabbix-Server entfernen?"
        confirmLabel="Entfernen"
        [danger]="true"
        (confirmed)="remove(s)"
        (cancelled)="deleting.set(null)"
      >
        <p>
          „{{ s.name }}“ und sein Eintrag im Schlüsselbund werden gelöscht. In Zabbix ändert sich
          nichts.
        </p>
      </app-confirm-dialog>
    }
  `,
  styles: `
    .head,
    .line {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .head h2 {
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--text-dim);
    }
    .head button,
    .line button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .grow {
      flex: 1;
    }
    .list {
      list-style: none;
      margin: 8px 0 0;
      padding: 0;
    }
    .list li {
      padding: 6px 0;
      border-bottom: 1px solid var(--border);
    }
    .form {
      display: grid;
      gap: 8px;
    }
    .form label {
      display: grid;
      gap: 3px;
    }
    .form label > span {
      font-weight: 600;
      font-size: 12px;
    }
    .check {
      display: flex !important;
      align-items: center;
      gap: 6px;
    }
    fieldset {
      border: 0;
      padding: 0;
      margin: 0;
      display: flex;
      gap: 14px;
    }
    .error {
      color: var(--danger);
      margin: 4px 0 0;
    }
    .warn {
      color: var(--warn);
      display: flex;
      gap: 6px;
      align-items: center;
      margin: 4px 0 0;
    }
  `,
})
export class ZabbixServers {
  protected readonly store = inject(MonitoringStore);
  protected readonly icons = {
    add: Plus,
    test: Plug,
    edit: Pencil,
    trash: Trash2,
    shield: ShieldAlert,
  };
  protected readonly time = formatDateTime;
  protected readonly kind = serverStatusKind;
  protected readonly text = serverStatusText;
  protected readonly form = signal<ServerForm | null>(null);
  protected readonly touched = signal(false);
  protected readonly saveError = signal<string | null>(null);
  protected readonly testing = signal<number | null>(null);
  protected readonly deleting = signal<ZabbixServer | null>(null);

  protected readonly editingHasSecret = computed(() => {
    const id = this.form()?.id;
    return !!id && !!this.store.servers().find((s) => s.id === id)?.hasSecret;
  });
  protected readonly endpoint = computed(() => endpointPreview(this.form()?.url ?? ''));
  protected readonly notes = computed(() => (this.form() ? securityNotes(this.form()!) : []));
  protected readonly formErrors = computed(() =>
    this.form() ? checkServerForm(this.form()!, this.editingHasSecret()) : [],
  );

  constructor() {
    void this.store.init();
  }

  protected value(e: Event): string {
    return (e.target as HTMLInputElement).value;
  }

  protected checked(e: Event): boolean {
    return (e.target as HTMLInputElement).checked;
  }

  protected set(change: Partial<ServerForm>): void {
    this.form.update((f) => (f ? { ...f, ...change } : f));
  }

  protected edit(s: ZabbixServer | null): void {
    this.touched.set(false);
    this.saveError.set(null);
    this.form.set(
      s
        ? {
            id: s.id,
            name: s.name,
            url: s.url,
            authMode: s.authMode,
            username: s.username ?? '',
            secret: '',
            allowInsecureTls: s.allowInsecureTls,
            enabled: s.enabled,
          }
        : EMPTY_SERVER_FORM,
    );
  }

  protected insecureText(s: ZabbixServer): string {
    return securityNotes({ url: s.apiEndpoint, allowInsecureTls: s.allowInsecureTls }).join(' ');
  }

  protected async save(): Promise<void> {
    const f = this.form();
    this.touched.set(true);
    if (!f || this.formErrors().length) return;
    const error = await this.store.saveServer(
      {
        id: f.id,
        name: f.name.trim(),
        url: f.url.trim(),
        authMode: f.authMode,
        username: f.authMode === 'credentials' ? f.username.trim() : null,
        allowInsecureTls: f.allowInsecureTls,
        enabled: f.enabled,
      },
      f.secret || null,
    );
    if (error) {
      this.saveError.set(describeError(error));
      return;
    }
    // the secret leaves the frontend's state at once
    this.form.set(null);
    const saved = this.store.servers().find((s) => s.name === f.name.trim());
    if (saved) void this.test(saved);
  }

  protected async test(s: ZabbixServer): Promise<void> {
    this.testing.set(s.id);
    await this.store.test(s.id);
    this.testing.set(null);
  }

  protected async remove(s: ZabbixServer): Promise<void> {
    this.deleting.set(null);
    await this.store.deleteServer(s.id);
  }
}
