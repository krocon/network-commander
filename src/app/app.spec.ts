import { NAV_ITEMS } from './core/navigation/nav-items';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, withComponentInputBinding } from '@angular/router';
import { FakeBackendApi, appEvent, tool } from '../testing/fake-backend-api';
import { App } from './app';
import { routes } from './app.routes';
import { BackendApi } from './core/api/backend-api';
import { ToolsStore } from './core/state/tools.store';
import { EditorLoader } from './shared/text-viewer';

describe('App', () => {
  let api: FakeBackendApi;
  let el: HTMLElement;

  async function create(): Promise<void> {
    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes, withComponentInputBinding()),
        { provide: BackendApi, useValue: api },
        // the editor's files are not there in a test: the viewer stays on plain text
        { provide: EditorLoader, useValue: { load: () => new Promise<void>(() => undefined) } },
      ],
    });
    const fixture = TestBed.createComponent(App);
    el = fixture.nativeElement as HTMLElement;
    document.body.append(el);
    await TestBed.inject(Router).navigateByUrl('/');
  }

  function press(key: string, code: string, init: KeyboardEventInit = {}): void {
    // ⌘ on macOS, Ctrl elsewhere – whatever this test machine is
    const mod = /mac/i.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
    document.dispatchEvent(
      new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...mod, ...init }),
    );
  }

  beforeEach(() => {
    api = new FakeBackendApi();
    // jsdom has none; the table only needs it to exist
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe = () => undefined;
      unobserve = () => undefined;
      disconnect = () => undefined;
    };
    (globalThis as unknown as { matchMedia: unknown }).matchMedia = () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    });
  });

  afterEach(() => el?.remove());

  it('shows the nine modules and marks those that are not implemented yet', async () => {
    await create();
    const links = [...el.querySelectorAll('app-sidebar nav a')];
    expect(links.map((a) => a.querySelector('.label')?.textContent)).toEqual([
      'Dashboard',
      'Packet Analyzer',
      'Network Scanner',
      'Network Monitoring',
      'Speed Test',
      'Network Topology',
      'Reports & History',
      'Tools & Integrations',
      'Settings',
    ]);
    expect(links.filter((a) => a.querySelector('.phase')).length).toBe(0);
    await vi.waitFor(() => expect(el.querySelector('app-dashboard-page')).not.toBeNull());
    await vi.waitFor(() =>
      expect(el.querySelector('a.active .label')?.textContent).toBe('Dashboard'),
    );
  });

  it('detects the tools at the start and shows how many there are', async () => {
    api.tools = [tool('nmap'), tool('iperf3', { available: false, executablePath: null })];
    await create();
    await vi.waitFor(() =>
      expect(el.querySelector('app-toolbar .tools')?.textContent).toContain('1 von 2 Werkzeugen'),
    );
    expect(api.commands).toContain('tools_detect');
    expect(TestBed.inject(ToolsStore).isAvailable('nmap')).toBe(true);
    await vi.waitFor(() => expect(el.querySelectorAll('app-dashboard-page .tile').length).toBe(3));
  });

  it('every module of the navigation has its page', async () => {
    await create();
    press('7', 'Digit7');
    await vi.waitFor(() => expect(el.querySelector('app-reports-page')).not.toBeNull());
    expect(el.querySelector('app-module-status-page')).toBeNull();
    expect(NAV_ITEMS.every((item) => item.ready)).toBe(true);
  });

  it('opens the network scanner, which asks for the authorization before a scan', async () => {
    await create();
    press('3', 'Digit3');
    await vi.waitFor(() => expect(el.querySelector('app-network-scanner-page')).not.toBeNull());
    const page = el.querySelector('app-network-scanner-page')!;
    await vi.waitFor(() => expect(api.commands).toContain('scanner_list 200 0'));
    // the host element and the list request exist before the template is drawn (next tick):
    // wait for the button itself, not only for the page (flaky on slow CI runners)
    const start = () =>
      [...page.querySelectorAll('button')].find((b) => b.textContent?.includes('Scan starten'));
    await vi.waitFor(() => expect(start()).toBeDefined());
    // disabled before and after tool detection: no target, no authorization yet
    expect(start()?.disabled).toBe(true);
    await vi.waitFor(() => expect(page.textContent).toContain('Noch kein Scan gespeichert'));
  });

  it('opens the process panel by key and remembers it', async () => {
    await create();
    await vi.waitFor(() => expect(api.commands).toContain('settings_load'));
    press('j', 'KeyJ');
    await vi.waitFor(() => expect(el.querySelector('#process-panel')).not.toBeNull());
    await vi.waitFor(() => expect(api.saved.at(-1)).toMatchObject({ processPanelOpen: true }));
    press('j', 'KeyJ');
    await vi.waitFor(() => expect(el.querySelector('#process-panel')).toBeNull());
  });

  it('collapses the sidebar by key: icons keep their names', async () => {
    await create();
    press('b', 'KeyB');
    await vi.waitFor(() =>
      expect(el.querySelector('app-sidebar')?.classList.contains('collapsed')).toBe(true),
    );
    expect(el.querySelector('app-sidebar nav a')?.getAttribute('aria-label')).toBe('Dashboard');
  });

  it('counts unread events at the bell and reads them when the panel closes', async () => {
    api.events = [appEvent(2), appEvent(1, { read: true })];
    await create();
    await vi.waitFor(() => expect(el.querySelector('.bell .count')?.textContent).toBe('1'));
    const bell = el.querySelector<HTMLButtonElement>('.bell');
    bell?.click();
    await vi.waitFor(() => expect(el.querySelectorAll('app-notification-panel li').length).toBe(2));
    expect(el.querySelectorAll('app-notification-panel li.unread').length).toBe(1);
    bell?.click();
    await vi.waitFor(() => expect(el.querySelector('app-notification-panel')).toBeNull());
    await vi.waitFor(() => expect(api.commands).toContain('events_mark_read'));
    await vi.waitFor(() => expect(el.querySelector('.bell .count')).toBeNull());
  });

  it('finds a module in the search and goes there with Enter', async () => {
    await create();
    press('k', 'KeyK');
    const input = el.querySelector<HTMLInputElement>('app-toolbar input');
    await vi.waitFor(() => expect(document.activeElement).toBe(input));
    if (!input) throw new Error('no search field');
    input.value = 'iperf';
    input.dispatchEvent(new Event('input'));
    await vi.waitFor(() =>
      expect(el.querySelector('#search-results li.active')?.textContent).toContain('Speed Test'),
    );
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vi.waitFor(() =>
      expect(el.querySelector('app-speed-test-page h1')?.textContent).toBe('Speed Test'),
    );
  });

  it('sets the path of a tool on the integrations page and shows a refusal', async () => {
    await create();
    press('8', 'Digit8');
    await vi.waitFor(() =>
      expect(el.querySelector('app-integrations-page .detail')).not.toBeNull(),
    );
    const page = el.querySelector('app-integrations-page') as HTMLElement;
    const input = page.querySelector<HTMLInputElement>('.path input');
    const form = page.querySelector<HTMLFormElement>('form.path');
    if (!input || !form) throw new Error('no path form');
    input.value = '/own/tshark';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(api.commands).toContain('tool_set_path tshark /own/tshark'));

    api.failure = { code: 'invalid_input', message: 'the file must be named tshark' };
    input.value = '/own/evil';
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() =>
      expect(page.querySelector('[role=alert]')?.textContent).toContain(
        'Eingabe nicht möglich: the file must be named tshark',
      ),
    );
  });
});
