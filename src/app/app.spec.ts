import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { FakeBackendApi, device, scanState } from '../testing/fake-backend-api';
import { App } from './app';
import { routes } from './app.routes';
import { BackendApi } from './core/api/backend-api';
import { SettingsService } from './core/settings/settings.service';
import { COLUMN_PROPERTIES } from './features/lan/lan-logic';

describe('App', () => {
  let api: FakeBackendApi;
  let el: HTMLElement;

  async function create(): Promise<void> {
    TestBed.configureTestingModule({
      providers: [provideRouter(routes), { provide: BackendApi, useValue: api }],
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

  function button(label: string): HTMLButtonElement | undefined {
    return [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes(label),
    );
  }

  const devices = [
    device('192.168.178.1', {
      mac: 'DC:39:6F:4C:F5:4C',
      hostname: 'fritz.box',
      vendor: 'AVM GmbH',
      isGateway: true,
      pingMs: 2,
    }),
    device('192.168.178.4', {
      mac: '98:FA:9B:34:A2:B3',
      hostname: 'proxmox.fritz.box',
      dnsName: 'proxmox.fritz.box',
      vendor: 'LCFC(Hefei) Electronics',
    }),
    device('192.168.178.46', { hostname: 'Tower.fritz.box', netbiosName: 'TOWER' }),
  ];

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
    // jsdom has no modal dialogs
    const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
    proto['showModal'] = function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    proto['close'] = function (this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    };
  });

  afterEach(() => el?.remove());

  it('scans on its own at the start and shows the devices as they arrive', async () => {
    await create();
    await vi.waitFor(() => expect(api.commands).toContain('lan_scan_start null'));
    await vi.waitFor(() => expect(el.querySelector('[role=progressbar]')).not.toBeNull());
    expect(button('Anhalten')).toBeDefined();

    api.emitLanState(scanState(devices.slice(0, 1), { phase: 'resolving', progress: 0.7 }));
    await vi.waitFor(() =>
      expect(el.querySelector('.statusbar')?.textContent).toContain('Geräte: 1'),
    );
    expect(el.querySelector('.statusbar')?.textContent).toContain('Frage Namen ab');

    api.emitLanState(scanState(devices));
    await vi.waitFor(() =>
      expect(el.querySelector('.statusbar')?.textContent).toContain('Geräte: 3'),
    );
    expect(el.querySelector('.title')?.textContent).toContain(
      'Scan von 192.168.178.1 bis 192.168.178.254',
    );
    expect(el.querySelector('[role=progressbar]')).toBeNull();
    // the first device is chosen and shown on the right
    await vi.waitFor(() =>
      expect(el.querySelector('app-device-detail h2')?.textContent).toContain('fritz.box'),
    );
    expect(el.querySelector('app-device-detail')?.textContent).toContain('AVM GmbH');
    expect(el.querySelector('app-device-detail')?.textContent).toContain('Router');
  });

  it('does not scan at the start when the settings say so, but on the button', async () => {
    api.settings = { scanOnStart: false };
    await create();
    await vi.waitFor(() => expect(TestBed.inject(SettingsService).loaded()).toBe(true));
    await vi.waitFor(() => expect(api.commands).toContain('lan_interfaces'));
    await vi.waitFor(() =>
      expect(el.querySelector('.title')?.textContent).toContain('Noch kein Scan'),
    );
    expect(api.commands).not.toContain('lan_scan_start null');
    button('Scannen')?.click();
    await vi.waitFor(() => expect(api.commands).toContain('lan_scan_start null'));
  });

  it('scans the interface chosen in the settings, by key', async () => {
    api.settings = { scanOnStart: false, scanInterface: 'en7' };
    await create();
    await vi.waitFor(() => expect(api.commands).toContain('lan_interfaces'));
    press('r', 'KeyR');
    await vi.waitFor(() => expect(api.commands).toContain('lan_scan_start en7'));
  });

  it('ignores late updates of an earlier scan', async () => {
    api.settings = { scanOnStart: false };
    api.state = scanState(devices, { scanId: 5 });
    await create();
    await vi.waitFor(() =>
      expect(el.querySelector('.statusbar')?.textContent).toContain('Geräte: 3'),
    );
    api.emitLanState(scanState([], { scanId: 4 }));
    await new Promise((r) => setTimeout(r, 20));
    expect(el.querySelector('.statusbar')?.textContent).toContain('Geräte: 3');
  });

  it('searches names that are not in a column', async () => {
    api.settings = { scanOnStart: false };
    api.state = scanState(devices);
    await create();
    const input = await vi.waitFor(() => {
      const i = el.querySelector<HTMLInputElement>('input[type=search]');
      if (!i) throw new Error('no search field');
      return i;
    });
    press('f', 'KeyF');
    await vi.waitFor(() => expect(document.activeElement).toBe(input));
    input.value = 'tower';
    input.dispatchEvent(new Event('input'));
    await vi.waitFor(() =>
      expect(el.querySelector('.statusbar')?.textContent).toContain('Geräte: 1 von 3'),
    );
  });

  it('names a device and keeps the name in the settings', async () => {
    api.settings = { scanOnStart: false };
    api.state = scanState(devices);
    await create();
    await vi.waitFor(() =>
      expect(el.querySelector('app-device-detail h2')?.textContent).toContain('fritz.box'),
    );
    press('e', 'KeyE');
    const dialog = await vi.waitFor(() => {
      const d = el.querySelector('app-label-dialog dialog');
      if (!d) throw new Error('no dialog');
      return d;
    });
    const name = dialog.querySelector<HTMLInputElement>('input')!;
    const comment = dialog.querySelector<HTMLTextAreaElement>('textarea')!;
    name.value = '  Router Keller ';
    comment.value = 'zweiter Stock';
    dialog.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(el.querySelector('app-label-dialog')).toBeNull());
    await vi.waitFor(() =>
      expect(api.saved.at(-1)).toMatchObject({
        deviceLabels: { 'DC:39:6F:4C:F5:4C': { name: 'Router Keller', comment: 'zweiter Stock' } },
      }),
    );
    await vi.waitFor(() =>
      expect(el.querySelector('app-device-detail h2')?.textContent).toContain('Router Keller'),
    );
    expect(el.querySelector('app-device-detail .comment')?.textContent).toContain('zweiter Stock');
  });

  it('shows the hints of the scan and an error of the backend', async () => {
    api.settings = { scanOnStart: false };
    api.state = scanState(devices, { hints: ['macOS gibt die ARP-Tabelle nicht frei'] });
    await create();
    await vi.waitFor(() =>
      expect(el.querySelector('.notices')?.textContent).toContain('ARP-Tabelle nicht frei'),
    );
    api.failure = { code: 'network_error', message: 'keine Schnittstelle' };
    button('Scannen')?.click();
    await vi.waitFor(() =>
      expect(el.querySelector('.notices [role=alert]')?.textContent).toContain(
        'Netzwerk nicht nutzbar: keine Schnittstelle',
      ),
    );
  });

  it('says where the scan is not supported and offers no button', async () => {
    api.info = { ...api.info, os: 'windows', scanSupported: false };
    await create();
    await vi.waitFor(() =>
      expect(el.querySelector('.notices')?.textContent).toContain('nur unter macOS'),
    );
    expect(button('Scannen')?.disabled).toBe(true);
    expect(api.commands).not.toContain('lan_scan_start null');
  });

  it('exports the visible devices as CSV', async () => {
    api.settings = { scanOnStart: false };
    api.state = scanState(devices);
    await create();
    await vi.waitFor(() =>
      expect(el.querySelector('.statusbar')?.textContent).toContain('Geräte: 3'),
    );
    press('E', 'KeyE', { shiftKey: true });
    await vi.waitFor(() => expect(api.savedFiles).toHaveLength(1));
    const lines = api.savedFiles[0].content.trim().split('\r\n');
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain('192.168.178.1');
    expect(api.savedFiles[0].name).toMatch(/^Geraete-\d{12}\.csv$/);
  });

  it('copies the chosen rows with ⌘C, their addresses with ⇧⌘C and from the native menu', async () => {
    api.settings = { scanOnStart: false };
    api.state = scanState(devices);
    await create();
    await vi.waitFor(() =>
      expect(el.querySelector('app-device-detail h2')?.textContent).toContain('fritz.box'),
    );
    press('c', 'KeyC');
    await vi.waitFor(() => expect(api.copied).toHaveLength(1));
    expect(api.copied[0].split('\t')).toContain('192.168.178.1');
    expect(api.copied[0]).toContain('fritz.box');
    expect(api.copied[0]).not.toContain('\n');
    await vi.waitFor(() =>
      expect(el.querySelector('.statusbar')?.textContent).toContain('1 Zeile kopiert'),
    );

    press('C', 'KeyC', { shiftKey: true });
    await vi.waitFor(() => expect(api.copied).toHaveLength(2));
    expect(api.copied[1]).toBe('192.168.178.1');

    api.emitMenuAction('COPY_IPS');
    api.emitMenuAction('NOT_AN_ACTION');
    await vi.waitFor(() => expect(api.copied).toHaveLength(3));

    // in a text field ⌘C copies its text, not the rows
    const search = el.querySelector<HTMLInputElement>('input[type=search]')!;
    search.focus();
    const key = new KeyboardEvent('keydown', {
      key: 'c',
      code: 'KeyC',
      bubbles: true,
      cancelable: true,
      ...(/mac/i.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true }),
    });
    search.dispatchEvent(key);
    // the action runs at once when it runs: nothing to wait for
    expect(key.defaultPrevented).toBe(false);
    expect(api.copied).toHaveLength(3);
  });

  it('opens the settings and changes what is scanned at the start', async () => {
    api.settings = { scanOnStart: false };
    await create();
    press(',', 'Comma');
    await vi.waitFor(() => expect(el.querySelector('app-settings-page')).not.toBeNull());
    const auto = await vi.waitFor(() => {
      const box = el.querySelector<HTMLInputElement>('app-settings-page input[type=checkbox]');
      if (!box) throw new Error('no checkbox');
      return box;
    });
    expect(auto.checked).toBe(false);
    auto.click();
    await vi.waitFor(() => expect(api.saved.at(-1)).toMatchObject({ scanOnStart: true }));
    const ports = [
      ...el.querySelectorAll<HTMLInputElement>('app-settings-page input[type=checkbox]'),
    ][1];
    ports.click();
    await vi.waitFor(() => expect(api.saved.at(-1)).toMatchObject({ scanPorts: false }));
  });

  it('chooses interface and part of the network in the setup dialog and scans there', async () => {
    api.settings = { scanOnStart: false };
    await create();
    await vi.waitFor(() => expect(api.commands).toContain('lan_interfaces'));
    const setup = await vi.waitFor(() => {
      const b = button('Bereich');
      if (!b) throw new Error('no button');
      return b;
    });
    setup.click();
    const dialog = await vi.waitFor(() => {
      const d = el.querySelector('app-scan-setup-dialog dialog');
      if (!d) throw new Error('no dialog');
      return d as HTMLElement;
    });
    await vi.waitFor(() => expect(dialog.textContent).toContain('12:E4:26:6C:7B:A9'));
    expect(dialog.textContent).toContain('255.255.255.0');
    expect(dialog.textContent).toContain('192.168.178.1');
    const [from, to] = [...dialog.querySelectorAll<HTMLInputElement>('.range input')];
    expect(from.value).toBe('192.168.178.1');
    expect(to.value).toBe('192.168.178.254');

    // another interface: its network, a wrong range is refused, a right one scanned and saved
    const select = dialog.querySelector<HTMLSelectElement>('select')!;
    select.value = 'en7';
    select.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(from.value).toBe('10.0.0.1'));
    to.value = '10.0.1.9';
    to.dispatchEvent(new Event('input'));
    await vi.waitFor(() =>
      expect(dialog.querySelector('[role=alert]')?.textContent).toContain('im Netz von en7'),
    );
    to.value = '10.0.0.50';
    to.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(dialog.querySelector('[role=alert]')).toBeNull());
    [...dialog.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Speichern'))
      ?.click();
    await vi.waitFor(() =>
      expect(api.saved.at(-1)).toMatchObject({
        savedRanges: [{ first: '10.0.0.1', last: '10.0.0.50' }],
      }),
    );
    dialog.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(api.starts).toHaveLength(1));
    expect(api.starts[0]).toEqual({
      interface: 'en7',
      range: { first: '10.0.0.1', last: '10.0.0.50' },
      ports: true,
      extraPorts: [],
      keep: false,
    });
    await vi.waitFor(() => expect(el.querySelector('app-scan-setup-dialog')).toBeNull());
    expect(api.saved.at(-1)).toMatchObject({
      scanInterface: 'en7',
      scanRange: { first: '10.0.0.1', last: '10.0.0.50' },
    });
  });

  it('switches to the live scan in the menu of the start button', async () => {
    api.settings = { scanOnStart: false };
    await create();
    const menuButton = await vi.waitFor(() => {
      const b = el.querySelector<HTMLButtonElement>('button[aria-haspopup=menu]');
      if (!b) throw new Error('no menu');
      return b;
    });
    menuButton.click();
    const live = await vi.waitFor(() => {
      const item = [...el.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]')].find((b) =>
        b.textContent?.includes('Live-Scan'),
      );
      if (!item) throw new Error('no item');
      return item;
    });
    expect(live.getAttribute('aria-checked')).toBe('false');
    live.click();
    await vi.waitFor(() => expect(api.saved.at(-1)).toMatchObject({ scanMode: 'live' }));
    await vi.waitFor(() => expect(button('Live-Scan')).toBeDefined());
    button('Live-Scan')?.click();
    await vi.waitFor(() => expect(api.commands).toContain('lan_scan_start null'));
    await vi.waitFor(() => expect(el.querySelector('.title .live')).not.toBeNull());
    expect(button('Live anhalten')).toBeDefined();
  });

  it('port-scans the chosen device from the menu in the details and shows the progress', async () => {
    api.settings = { scanOnStart: false };
    api.state = scanState(devices);
    await create();
    const menuButton = await vi.waitFor(() => {
      const b = el.querySelector<HTMLButtonElement>('button[aria-label="Port-Scan-Menü"]');
      if (!b) throw new Error('no menu');
      return b;
    });
    menuButton.click();
    const setup = await vi.waitFor(() => {
      const item = [...el.querySelectorAll<HTMLButtonElement>('[role=menuitem]')].find((b) =>
        b.textContent?.includes('Port-Scan einrichten'),
      );
      if (!item) throw new Error('no item');
      return item;
    });
    setup.click();
    const submit = () =>
      el.querySelector<HTMLButtonElement>('app-port-scan-dialog button[type=submit]');

    const list = await vi.waitFor(() => {
      const input = el.querySelector<HTMLInputElement>('input[aria-label="Eigene Ports"]');
      if (!input) throw new Error('no dialog');
      return input;
    });
    list.value = '22, 90-80';
    list.dispatchEvent(new Event('input'));
    await vi.waitFor(() =>
      expect(el.querySelector('dialog [role=alert]')?.textContent).toContain('Anfang nach Ende'),
    );
    expect(submit()?.disabled).toBe(true);
    list.value = '22, 8006';
    list.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(submit()?.disabled).toBe(false));
    submit()?.click();

    await vi.waitFor(() =>
      expect(api.portScans).toEqual([
        { ip: '192.168.178.1', spec: { kind: 'list', list: '22, 8006' } },
      ]),
    );
    expect(api.saved.at(-1)).toMatchObject({ portScan: { kind: 'list', list: '22, 8006' } });
    await vi.waitFor(() => expect(button('Port-Scan anhalten')).toBeDefined());

    api.emitPortScan({ ...api.portScan, done: 1, total: 2, open: [22] });
    await vi.waitFor(() =>
      expect(el.querySelector('.ports [role=status]')?.textContent).toContain(
        '1 von 2 Ports · offen: 22',
      ),
    );
    api.emitPortScan({ ...api.portScan, done: 2, running: false, label: '22, 8006' });
    await vi.waitFor(() =>
      expect(el.querySelector('.ports [role=status]')?.textContent).toContain(
        'Fertig: 22, 8006 · offen: 22',
      ),
    );

    // ⌘T scans again with the stored setting
    press('t', 'KeyT');
    await vi.waitFor(() => expect(api.portScans).toHaveLength(2));
  });

  it('speaks the language of the system, and the one chosen in the settings', async () => {
    api.settings = { scanOnStart: false };
    api.info = { ...api.info, locale: 'en-US' };
    api.state = scanState(devices);
    await create();
    await vi.waitFor(() =>
      expect(el.querySelector('.statusbar')?.textContent).toContain('Devices: 3'),
    );
    expect(document.documentElement.lang).toBe('en');
    expect(el.querySelector('.toolbar')?.textContent).toContain('Range');
    expect(el.textContent).toContain('IPv4 Address');
    await vi.waitFor(() => expect(api.languages).toEqual(['en']));

    await TestBed.inject(Router).navigateByUrl('/settings');
    // the language sits in „Appearance“; the search finds it from any section
    const search = await vi.waitFor(() => {
      const s = el.querySelector<HTMLInputElement>('aside .search input');
      if (!s) throw new Error('no search');
      return s;
    });
    search.value = 'langu';
    search.dispatchEvent(new Event('input'));
    await vi.waitFor(() =>
      expect(el.querySelector('nav button[aria-current="true"]')?.textContent).toContain(
        'Appearance',
      ),
    );
    expect(el.querySelectorAll('.content section')).toHaveLength(1);
    const select = await vi.waitFor(() => {
      const s = el.querySelector<HTMLSelectElement>('#language');
      if (!s || s.options.length < 7) throw new Error('no select');
      return s;
    });
    expect(select.options[0].textContent?.trim()).toBe('As the system (English)');
    select.value = 'de';
    select.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(el.querySelector('h1')?.textContent).toBe('Einstellungen'));
    expect(api.saved.at(-1)).toMatchObject({ language: 'de' });
    await vi.waitFor(() => expect(api.languages).toEqual(['en', 'de']));
    expect(document.documentElement.lang).toBe('de');

    // Clear the English search term and open the Appearance section so #language stays mounted
    search.value = '';
    search.dispatchEvent(new Event('input'));
    const appearanceBtn = await vi.waitFor(() => {
      const btn = el.querySelector<HTMLButtonElement>('nav button[data-section="appearance"]');
      if (!btn || btn.disabled) throw new Error('appearance button disabled');
      return btn;
    });
    appearanceBtn.click();
    const liveSelect = await vi.waitFor(() => {
      const s = el.querySelector<HTMLSelectElement>('#language');
      if (!s) throw new Error('no select');
      return s;
    });
    liveSelect.value = 'fr';
    liveSelect.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(el.querySelector('h1')?.textContent).toBe('Paramètres'));
    expect(api.saved.at(-1)).toMatchObject({ language: 'fr' });
    await vi.waitFor(() => expect(api.languages).toEqual(['en', 'de', 'fr']));
    expect(document.documentElement.lang).toBe('fr');

    liveSelect.value = 'ru';
    liveSelect.dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(el.querySelector('h1')?.textContent).toBe('Настройки'));
    expect(api.saved.at(-1)).toMatchObject({ language: 'ru' });
    await vi.waitFor(() => expect(api.languages).toEqual(['en', 'de', 'fr', 'ru']));
    expect(document.documentElement.lang).toBe('ru');
  });

  it('leaves out columns that are empty for every device, unless the settings say otherwise', async () => {
    api.settings = { scanOnStart: false };
    api.state = scanState(devices);
    await create();
    const header = async () => {
      press('e', 'KeyE', { shiftKey: true });
      await vi.waitFor(() => expect(api.savedFiles.length).toBeGreaterThan(0));
      return api.savedFiles.pop()!.content.split('\r\n')[0];
    };
    await vi.waitFor(() => expect(el.querySelector('.statusbar')?.textContent).toContain('3'));
    expect(await header()).toBe(
      'IPv4-Adresse,MAC-Adresse,Hostname,Ping,Hersteller,DNS-Name,SMB-Name,Geändert',
    );

    // the first open port brings the column
    api.emitLanState(
      scanState([{ ...devices[0], openPorts: [53, 80] }, ...devices.slice(1)], { scanId: 2 }),
    );
    await vi.waitFor(async () => expect(await header()).toContain('TCP-Ports'));

    TestBed.inject(SettingsService).update({ hideEmptyColumns: false });
    await vi.waitFor(async () => expect(await header()).toContain('IPv6 lokal'));
  });

  it('writes only the changed cells of the same devices, with the time of the change', async () => {
    // jsdom lays out no width: one column, one row
    const hidden = COLUMN_PROPERTIES.filter((p) => p !== 'ports');
    api.settings = { scanOnStart: false, hiddenColumns: hidden };
    api.state = scanState([devices[0]]);
    await create();
    await vi.waitFor(() =>
      expect(el.querySelector('app-device-table')?.textContent).toContain('TCP-Ports'),
    );
    expect(el.querySelector('.cell-updated')).toBeNull();
    api.emitLanState(scanState([{ ...devices[0], openPorts: [53, 80, 443] }], { scanId: 2 }));
    await vi.waitFor(() =>
      expect(el.querySelector('.cell-updated')?.textContent).toBe('53, 80, 443'),
    );
    expect(el.querySelectorAll('.cell-updated').length).toBe(1);
  });

  it('opens the colour scheme picker from the toolbar', async () => {
    api.settings = { scanOnStart: false };
    await create();
    const scheme = await vi.waitFor(() => {
      const b = button('Farbschema');
      if (!b) throw new Error('no button');
      return b;
    });
    scheme.click();
    await vi.waitFor(() => expect(el.querySelector('app-theme-picker')).not.toBeNull());
  });
});
