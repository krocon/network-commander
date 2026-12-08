import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { ArrowLeft, Columns3, Info, Keyboard, Palette, Radar, Search, X } from 'lucide';
import { ACTION_IDS } from '../../core/actions/action-catalog';
import { ActionService } from '../../core/actions/action.service';
import { I18n } from '../../core/i18n/i18n.service';
import { LANGUAGES, LANGUAGE_NAMES, LanguageSetting, isLanguage } from '../../core/i18n/i18n-logic';
import { SettingsService } from '../../core/settings/settings.service';
import { SystemStore } from '../../core/state/system.store';
import { ThemeService } from '../../core/theme/theme.service';
import { Icon } from '../../shared/icon';
import { deviceColumns } from '../lan/lan-logic';
import { themeName } from '../themes/theme-picker-logic';
import {
  SETTINGS_SECTIONS,
  SettingsSection,
  hitsPerSection,
  matchingItems,
  moveSection,
  sectionTitle,
  settingsItems,
} from './settings-logic';

/** The section shown last; it stays when the page is left and opened again. */
const lastSection = signal<SettingsSection>('scan');

const SECTION_ICONS = {
  scan: Radar,
  columns: Columns3,
  appearance: Palette,
  shortcuts: Keyboard,
  installation: Info,
} as const;

/**
 * Settings: the sections on the left, the chosen one on the right. The search above the sections
 * shows every matching entry of all sections at once.
 */
@Component({
  selector: 'app-settings-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, RouterLink],
  host: { class: 'page' },
  template: `
    <header>
      <a class="back" routerLink="/" [attr.aria-label]="t().settings.backToList">
        <app-icon [icon]="back" [size]="16" /> {{ t().common.back }}
      </a>
      <h1>{{ t().settings.title }}</h1>
    </header>

    <div class="body">
      <aside>
        <div class="search">
          <app-icon [icon]="searchIcon" [size]="14" />
          <input
            #searchInput
            type="text"
            spellcheck="false"
            autocomplete="off"
            [attr.aria-label]="t().settings.search"
            [placeholder]="
              t().settings.searchPlaceholder + ' (' + actions.shortcut('OPEN_SEARCH') + ')'
            "
            [value]="query()"
            (input)="query.set($any($event.target).value)"
            (keydown.escape)="clearSearch($event)"
          />
          @if (query()) {
            <button
              type="button"
              class="clear"
              [attr.aria-label]="t().settings.clearSearch"
              [title]="t().settings.clearSearch"
              (click)="clearSearch()"
            >
              <app-icon [icon]="clearIcon" [size]="12" />
            </button>
          }
        </div>
        <nav [attr.aria-label]="t().settings.sections">
          @for (section of sections; track section) {
            <button
              type="button"
              [attr.data-section]="section"
              [attr.aria-current]="current() === section ? 'true' : null"
              [disabled]="searching() && !hits().has(section)"
              (click)="choose(section)"
              (keydown.arrowdown)="step($event, 1)"
              (keydown.arrowup)="step($event, -1)"
            >
              <app-icon [icon]="icons[section]" [size]="16" />
              <span class="name">{{ title(section) }}</span>
              @if (searching() && hits().has(section)) {
                <span class="count" [attr.aria-label]="t().settings.hits(hits().get(section)!)">
                  {{ hits().get(section) }}
                </span>
              }
            </button>
          }
        </nav>
      </aside>

      <div class="content" #content>
        @if (searching() && hits().size === 0) {
          <p class="dim none">{{ t().settings.noMatch(query().trim()) }}</p>
        }

        @if (shown('scan')) {
          <section class="card" data-section="scan" [attr.aria-label]="t().settings.scan">
            <h2>{{ t().settings.scan }}</h2>
            @if (show('scanOnStart')) {
              <div class="line">
                <label>
                  <input
                    type="checkbox"
                    [checked]="settings.settings().scanOnStart"
                    (change)="settings.update({ scanOnStart: $any($event.target).checked })"
                  />
                  {{ t().settings.scanOnStart }}
                </label>
              </div>
            }
            @if (show('scanPorts')) {
              <div class="line">
                <label>
                  <input
                    type="checkbox"
                    [checked]="settings.settings().scanPorts"
                    (change)="settings.update({ scanPorts: $any($event.target).checked })"
                  />
                  {{ t().settings.scanPorts }}
                </label>
              </div>
            }
            @if (show('learned')) {
              <div class="line">
                <span>{{ t().settings.learned }}</span>
                <span class="mono learned">
                  {{ learned().length > 0 ? learned().join(', ') : t().settings.noneLearned }}
                </span>
                <button
                  type="button"
                  class="outline"
                  [disabled]="learned().length === 0"
                  (click)="settings.update({ learnedPorts: [] })"
                >
                  {{ t().settings.forget }}
                </button>
              </div>
              <p class="dim">{{ t().settings.learnedNote }}</p>
            }
            @if (show('scanNote')) {
              <p class="dim">{{ t().settings.scanNote }}</p>
            }
          </section>
        }

        @if (shown('columns')) {
          <section class="card" data-section="columns" [attr.aria-label]="t().settings.columns">
            <h2>{{ t().settings.columnsTitle }}</h2>
            @if (show('hideEmpty')) {
              <div class="line">
                <label>
                  <input
                    type="checkbox"
                    [checked]="settings.settings().hideEmptyColumns"
                    (change)="settings.update({ hideEmptyColumns: $any($event.target).checked })"
                  />
                  {{ t().settings.hideEmpty }}
                </label>
              </div>
            }
            <div class="columns">
              @for (column of columns(); track column.property) {
                @if (show('column:' + column.property)) {
                  <label>
                    <input
                      type="checkbox"
                      [checked]="!hidden().has(column.property)"
                      (change)="toggleColumn(column.property)"
                    />
                    {{ column.label }}
                  </label>
                }
              }
            </div>
          </section>
        }

        @if (shown('appearance')) {
          <section
            class="card"
            data-section="appearance"
            [attr.aria-label]="t().settings.appearance"
          >
            <h2>{{ t().settings.appearance }}</h2>
            @if (show('language')) {
              <div class="line">
                <label for="language">{{ t().settings.language }}</label>
                <select id="language" (change)="setLanguage($any($event.target).value)">
                  @for (option of languages(); track option.value) {
                    <option
                      [value]="option.value"
                      [attr.lang]="option.lang"
                      [selected]="option.value === language()"
                    >
                      {{ option.label }}
                    </option>
                  }
                </select>
              </div>
            }
            @if (show('colorScheme')) {
              <div class="line">
                <span>{{ t().settings.colorScheme }}</span>
                <strong>{{ schemeName() }}</strong>
                <span class="dim">{{
                  followsSystem() ? t().settings.followsSystem : t().settings.fixed
                }}</span>
                <button type="button" class="outline" (click)="actions.run('COLOR_SCHEME')">
                  <app-icon [icon]="palette" [size]="14" /> {{ t().settings.chooseScheme }}
                </button>
              </div>
            }
            @if (show('followSystem')) {
              <div class="line">
                <label>
                  <input
                    type="checkbox"
                    [checked]="followsSystem()"
                    (change)="setFollow($any($event.target).checked)"
                  />
                  {{ t().settings.followSystem }}
                </label>
              </div>
            }
          </section>
        }

        @if (shown('shortcuts')) {
          <section class="card" data-section="shortcuts" [attr.aria-label]="t().settings.shortcuts">
            <h2>{{ t().settings.shortcuts }}</h2>
            <dl class="keys">
              @for (id of actionIds; track id) {
                @if (show('shortcut:' + id)) {
                  <dt>{{ actions.label(id) }}</dt>
                  <dd>
                    <kbd>{{ actions.shortcut(id) }}</kbd>
                  </dd>
                }
              }
            </dl>
          </section>
        }

        @if (shown('installation')) {
          <section
            class="card"
            data-section="installation"
            [attr.aria-label]="t().settings.installation"
          >
            <h2>{{ t().settings.installation }}</h2>
            @if (system.info(); as info) {
              <dl>
                <dt>{{ t().settings.version }}</dt>
                <dd>{{ info.appVersion }}</dd>
                <dt>{{ t().settings.system }}</dt>
                <dd>{{ info.os }} ({{ info.arch }})</dd>
                <dt>{{ t().settings.settingsFile }}</dt>
                <dd class="mono">{{ info.settingsPath }}</dd>
              </dl>
              <p class="dim">{{ t().settings.stored }}</p>
            } @else {
              <p class="dim">{{ t().settings.noBackend }}</p>
            }
          </section>
        }
      </div>
    </div>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    header a.back {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      color: var(--accent);
      text-decoration: none;
    }
    .body {
      flex: 1;
      min-height: 0;
      display: flex;
      gap: 18px;
    }
    aside {
      flex: none;
      width: 220px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-height: 0;
    }
    .search {
      position: relative;
      display: flex;
      align-items: center;
    }
    .search > app-icon {
      position: absolute;
      left: 8px;
      color: var(--text-dim);
      pointer-events: none;
    }
    .search input {
      width: 100%;
      padding: 5px 26px 5px 28px;
    }
    .search .clear {
      position: absolute;
      right: 3px;
      display: inline-flex;
      padding: 3px;
      color: var(--text-dim);
    }
    nav {
      display: flex;
      flex-direction: column;
      gap: 2px;
      overflow: auto;
    }
    nav button {
      display: flex;
      align-items: center;
      gap: 9px;
      padding: 6px 10px;
      text-align: left;
      border-left: 3px solid transparent;
    }
    nav button[aria-current='true'] {
      background: var(--bg-hover);
      border-left-color: var(--accent);
      font-weight: 600;
    }
    nav .name {
      flex: 1;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    nav .count {
      font-size: 11px;
      color: var(--text-dim);
    }
    .content {
      flex: 1;
      min-width: 0;
      overflow: auto;
      padding-right: 4px;
    }
    .none {
      margin: 6px 0 0;
    }
    .card {
      margin-bottom: 14px;
      max-width: 860px;
    }
    .line {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px 12px;
      min-height: 32px;
    }
    .learned {
      flex: 1;
      overflow-wrap: anywhere;
    }
    .line button {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      margin-left: auto;
    }
    label {
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }
    .columns {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
      gap: 6px 12px;
    }
    .columns:empty {
      display: none;
    }
    dl {
      display: grid;
      grid-template-columns: minmax(120px, 220px) 1fr;
      gap: 6px 12px;
      margin: 0;
    }
    dl.keys {
      grid-template-columns: minmax(160px, 300px) 1fr;
    }
    dt {
      color: var(--text-dim);
    }
    dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    kbd {
      font: 12px var(--font-mono);
      padding: 1px 6px;
      background: var(--bg-raised);
      border: 1px solid var(--border);
      border-radius: 4px;
    }
    p {
      margin: 10px 0 0;
    }
  `,
})
export class SettingsPage {
  protected readonly settings = inject(SettingsService);
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly system = inject(SystemStore);
  protected readonly actions = inject(ActionService);
  private readonly theme = inject(ThemeService);
  private readonly searchInput = viewChild.required<ElementRef<HTMLInputElement>>('searchInput');
  private readonly content = viewChild.required<ElementRef<HTMLElement>>('content');

  protected readonly palette = Palette;
  protected readonly back = ArrowLeft;
  protected readonly searchIcon = Search;
  protected readonly clearIcon = X;
  protected readonly icons = SECTION_ICONS;
  protected readonly sections = SETTINGS_SECTIONS;
  protected readonly actionIds = ACTION_IDS;
  protected readonly columns = computed(() => deviceColumns(this.t()));
  protected readonly hidden = computed(() => new Set(this.settings.settings().hiddenColumns));
  protected readonly followsSystem = computed(() => this.theme.selection().mode === 'system');
  protected readonly schemeName = computed(() => {
    const active = this.theme.active();
    return active ? themeName(active, this.t()) : this.theme.activeId();
  });

  protected readonly language = computed(() => this.settings.settings().language);
  protected readonly learned = computed(() => this.settings.settings().learnedPorts);
  /** „Wie das System (English)“, Deutsch, English, Français, Español, Polski, Русский. */
  protected readonly languages = computed(() => [
    {
      value: 'system' as LanguageSetting,
      label: this.t().settings.languageSystem(LANGUAGE_NAMES[this.i18n.systemLanguage()]),
      lang: null as string | null,
    },
    ...LANGUAGES.map((code) => ({
      value: code as LanguageSetting,
      label: LANGUAGE_NAMES[code],
      lang: code as string | null,
    })),
  ]);

  protected readonly selected = lastSection;
  protected readonly query = signal('');
  protected readonly searching = computed(() => this.query().trim() !== '');

  private readonly items = computed(() => {
    const info = this.system.info();
    return settingsItems(this.t(), {
      columns: this.columns(),
      shortcuts: this.actionIds.map((id) => ({
        id,
        label: this.actions.label(id),
        key: this.actions.shortcut(id),
      })),
      learned: this.learned(),
      languages: this.languages().map((l) => l.label),
      schemeName: this.schemeName(),
      installation: info ? [info.appVersion, info.os, info.arch, info.settingsPath] : [],
    });
  });
  private readonly matches = computed(() => matchingItems(this.items(), this.query()));
  protected readonly hits = computed(() => {
    const matches = this.matches();
    return matches ? hitsPerSection(this.items(), matches) : new Map<SettingsSection, number>();
  });
  /** Highlighted in the navigation: the chosen section, while searching the first with hits. */
  protected readonly current = computed(() => {
    const selected = this.selected();
    if (!this.searching() || this.hits().has(selected)) return selected;
    return this.sections.find((s) => this.hits().has(s)) ?? selected;
  });

  constructor() {
    const off = this.actions.register({
      OPEN_SEARCH: () => {
        const input = this.searchInput().nativeElement;
        input.focus();
        input.select();
      },
    });
    inject(DestroyRef).onDestroy(off);
  }

  protected title(section: SettingsSection): string {
    return sectionTitle(section, this.t());
  }

  /** The card of a section is on the page: the chosen one, while searching every one with hits. */
  protected shown(section: SettingsSection): boolean {
    return this.searching() ? this.hits().has(section) : this.selected() === section;
  }

  /** An entry is on the page: always without search, otherwise when it matches. */
  protected show(id: string): boolean {
    const matches = this.matches();
    return matches === null || matches.has(id);
  }

  protected choose(section: SettingsSection): void {
    this.selected.set(section);
    if (this.searching()) {
      this.content()
        .nativeElement.querySelector(`section[data-section="${section}"]`)
        ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    } else {
      this.content().nativeElement.scrollTop = 0;
    }
  }

  /** Arrow keys in the navigation: the next or previous section, with the focus. */
  protected step(event: Event, by: number): void {
    event.preventDefault();
    const usable = this.sections.filter((s) => !this.searching() || this.hits().has(s));
    const next = moveSection(usable, this.current(), by);
    this.choose(next);
    const nav = (event.target as HTMLElement).closest('nav');
    nav?.querySelector<HTMLElement>(`button[data-section="${next}"]`)?.focus();
  }

  protected clearSearch(event?: Event): void {
    if (event && this.query() === '') return;
    event?.preventDefault();
    event?.stopPropagation();
    this.query.set('');
    this.searchInput().nativeElement.focus();
  }

  protected setLanguage(value: string): void {
    const language: LanguageSetting = isLanguage(value) ? value : 'system';
    this.settings.update({ language });
  }

  protected setFollow(follow: boolean): void {
    if (follow) this.theme.followSystem();
    else this.theme.select(this.theme.activeId());
  }

  /** Shows or hides a column; the last visible one stays. */
  protected toggleColumn(property: string): void {
    const hidden = new Set(this.hidden());
    if (hidden.has(property)) hidden.delete(property);
    else if (this.columns().length - hidden.size > 1) hidden.add(property);
    this.settings.update({ hiddenColumns: [...hidden] });
  }
}
