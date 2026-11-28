import { Component, input, output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FakeBackendApi,
  installPlan,
  installResult,
  installStatus,
  installStep,
  tool,
} from '../../../testing/fake-backend-api';
import { BackendApi } from '../../core/api/backend-api';
import { SettingsService } from '../../core/settings/settings.service';
import { ProcessStore } from '../../core/state/process.store';
import { ToolsStore } from '../../core/state/tools.store';
import { DataTable } from '../../shared/data-table';
import { ZabbixServers } from '../monitoring/zabbix-servers';
import { IntegrationsPage } from './integrations.page';

/** The GuiExpert table needs a layout engine jsdom has not; the Zabbix card is not tested here. */
@Component({ selector: 'app-data-table', template: '' })
class TableStub {
  readonly rows = input<unknown[]>([]);
  readonly columns = input<unknown[]>([]);
  readonly rowClicked = output<unknown>();
}

@Component({ selector: 'app-zabbix-servers', template: '' })
class ZabbixStub {}

const missing = { available: false, executablePath: null, version: null };

describe('IntegrationsPage installer', () => {
  let api: FakeBackendApi;

  beforeEach(() => {
    TestBed.resetTestingModule();
    api = new FakeBackendApi();
    api.tools = [
      tool('tshark', missing),
      tool('wireshark', missing),
      tool('nmap', missing),
      tool('iperf3'),
    ];
    api.plan = installPlan([installStep('tshark'), installStep('wireshark'), installStep('nmap')]);
  });

  afterEach(() => vi.unstubAllGlobals());

  async function open() {
    TestBed.configureTestingModule({
      imports: [IntegrationsPage],
      providers: [{ provide: BackendApi, useValue: api }],
    });
    TestBed.overrideComponent(IntegrationsPage, {
      remove: { imports: [DataTable, ZabbixServers] },
      add: { imports: [TableStub, ZabbixStub] },
    });
    const store = TestBed.inject(ToolsStore);
    await store.init();
    await store.detect();
    const fixture = TestBed.createComponent(IntegrationsPage);
    fixture.detectChanges();
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    const render = async () => {
      // click handlers that await (copy, install) are not tracked by whenStable
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const button = (text: string) =>
      [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
    return { fixture, store, el, render, button };
  }

  it('offers „install all“ with the count of installable tools; only confirming starts', async () => {
    const { el, render, button } = await open();
    const all = button('Alle fehlenden installieren');
    expect(all?.textContent).toContain('(2)');

    all!.click();
    await render();
    const dialog = el.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain('Fehlende Werkzeuge installieren');
    expect(dialog.textContent).toContain('Homebrew (/opt/homebrew/bin/brew)');
    expect([...dialog.querySelectorAll('.packages code')].map((c) => c.textContent)).toEqual([
      'brew install wireshark',
      'brew install nmap',
    ]);
    expect(dialog.textContent).toContain('nur im Terminal möglich: Wireshark');
    expect(api.installStarts).toEqual([]);

    [...dialog.querySelectorAll('button')]
      .find((b) => b.textContent?.includes('Installieren'))!
      .click();
    await render();
    expect(api.installStarts).toEqual([{ tools: ['tshark', 'nmap'], confirmed: true }]);
    expect(el.querySelector('[role="dialog"]')).toBeNull();
    expect(button('Installation abbrechen')).toBeTruthy();
    expect(button('Alle fehlenden installieren')).toBeUndefined();
  });

  it('cancelling the dialog starts nothing', async () => {
    const { el, render, button } = await open();
    button('Alle fehlenden installieren')!.click();
    await render();
    button('Abbrechen')!.click();
    await render();
    expect(el.querySelector('[role="dialog"]')).toBeNull();
    expect(api.installStarts).toEqual([]);
  });

  it('has no install button when nothing can be installed directly', async () => {
    api.plan = installPlan([installStep('wireshark')]);
    api.tools = [tool('tshark'), tool('wireshark', missing), tool('nmap'), tool('iperf3')];
    const { el, button } = await open();
    expect(button('Alle fehlenden installieren')).toBeUndefined();
    expect(button('Wireshark installieren')).toBeUndefined();
    // the reason and the terminal command instead
    expect(el.querySelector('.detail')?.textContent).toContain('Administrator-Passwort');
    expect(el.querySelector('.terminal')?.textContent).toContain(
      'brew install --cask wireshark-app',
    );
  });

  it('shows the live run, jumps to the output in the process panel and closes the result', async () => {
    const { el, render, button } = await open();
    api.emitInstall(
      installStatus({
        runId: 1,
        state: 'running',
        currentTool: 'nmap',
        results: [
          installResult('tshark', { state: 'failed', processId: 3, message: 'Exit 1' }),
          installResult('nmap', { state: 'running', processId: 4 }),
        ],
      }),
    );
    await render();
    const run = el.querySelector('.run')!;
    expect(run.querySelector('[role="status"]')?.textContent).toContain(
      'Nmap wird installiert, 1 von 2 fertig',
    );
    expect(run.textContent).toContain('fehlgeschlagen');
    expect(run.textContent).toContain('Exit 1');

    const outputs = [...run.querySelectorAll('button')].filter((b) =>
      b.textContent?.includes('Ausgabe im Prozess-Panel'),
    );
    outputs[1].click();
    expect(TestBed.inject(SettingsService).settings().processPanelOpen).toBe(true);
    expect(TestBed.inject(ProcessStore).selectedId()).toBe(4);

    api.emitInstall(
      installStatus({
        runId: 1,
        state: 'partial_failure',
        results: [
          installResult('tshark', { state: 'failed', processId: 3 }),
          installResult('nmap', { state: 'succeeded', processId: 4 }),
        ],
        tools: [tool('tshark', missing), tool('wireshark', missing), tool('nmap'), tool('iperf3')],
      }),
    );
    await render();
    expect(el.querySelector('.run [role="status"]')?.textContent).toContain('1 von 2 installiert');
    // the table follows without a click
    expect(TestBed.inject(ToolsStore).isAvailable('nmap')).toBe(true);
    button('Schließen')!.click();
    await render();
    expect(el.querySelector('.run')).toBeNull();
  });

  it('copies a command and says so; a refusing clipboard gets an honest message', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const { el, render } = await open();
    const copy = el.querySelector<HTMLButtonElement>('.detail app-copy-button button')!;
    copy.click();
    await render();
    expect(writeText).toHaveBeenCalledWith('brew install wireshark');
    expect(el.querySelector('.detail app-copy-button [role="status"]')?.textContent).toBe(
      'Kopiert',
    );

    writeText.mockRejectedValue(new Error('denied'));
    copy.click();
    await render();
    expect(el.querySelector('.detail app-copy-button [role="status"]')?.textContent).toContain(
      'Kopieren nicht möglich',
    );
  });
});
