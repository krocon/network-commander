import { TestBed } from '@angular/core/testing';
import {
  FakeBackendApi,
  appEvent,
  installPlan,
  installResult,
  installStatus,
  installStep,
  process,
  tool,
} from '../../../testing/fake-backend-api';
import { BackendApi } from '../api/backend-api';
import { EventsStore } from './events.store';
import { ProcessStore, appendLines, upsertProcess } from './process.store';
import { ToolsStore, newerInstallStatus } from './tools.store';

/** Lets the promise chains started by an event run. */
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('stores', () => {
  let api: FakeBackendApi;

  beforeEach(() => {
    api = new FakeBackendApi();
    TestBed.configureTestingModule({ providers: [{ provide: BackendApi, useValue: api }] });
  });

  describe('ToolsStore', () => {
    it('knows nothing before the first detection, then what was found', async () => {
      api.tools = [tool('nmap'), tool('iperf3', { available: false, executablePath: null })];
      const store = TestBed.inject(ToolsStore);
      expect(store.detected()).toBe(false);
      expect(store.isAvailable('nmap')).toBe(false);
      await store.detect();
      expect(store.detected()).toBe(true);
      expect(store.availableCount()).toBe(1);
      expect(store.isAvailable('nmap')).toBe(true);
      expect(store.isAvailable('iperf3')).toBe(false);
      expect(store.tool('tshark')).toBeUndefined();
    });

    it('keeps the last result when a detection fails', async () => {
      const store = TestBed.inject(ToolsStore);
      await store.detect();
      api.failure = { code: 'storage', message: 'locked' };
      await store.detect();
      expect(store.error()?.code).toBe('storage');
      expect(store.tools()).toHaveLength(4);
      expect(store.busy()).toBe(false);
      await store.detect();
      expect(store.error()).toBeNull();
    });

    it('sets a path, replaces that tool and reports a refusal', async () => {
      const store = TestBed.inject(ToolsStore);
      await store.detect();
      expect(await store.setPath('nmap', '/own/nmap')).toBeNull();
      expect(store.tool('nmap')?.customPath).toBe('/own/nmap');
      api.failure = { code: 'invalid_input', message: 'the file must be named nmap' };
      expect((await store.setPath('nmap', '/own/evil'))?.code).toBe('invalid_input');
      expect(store.tool('nmap')?.customPath).toBe('/own/nmap');
    });
  });

  describe('ToolsStore installer', () => {
    const missingNmap = () => [
      tool('tshark'),
      tool('wireshark'),
      tool('nmap', { available: false, executablePath: null, version: null }),
      tool('iperf3'),
    ];

    it('loads the plan after a detection only when something is missing', async () => {
      const store = TestBed.inject(ToolsStore);
      await store.detect();
      expect(api.commands).not.toContain('tools_install_plan');
      expect(store.installPlan()).toBeNull();

      api.tools = missingNmap();
      api.plan = installPlan([installStep('nmap')]);
      await store.detect();
      expect(api.commands).toContain('tools_install_plan');
      expect(store.installPlan()?.steps.map((s) => s.tool)).toEqual(['nmap']);
    });

    it('reloads the plan after a path was set', async () => {
      api.tools = missingNmap();
      const store = TestBed.inject(ToolsStore);
      await store.detect();
      api.commands.length = 0;
      await store.setPath('tshark', '/own/tshark');
      expect(api.commands).toEqual(['tool_set_path tshark /own/tshark', 'tools_install_plan']);
    });

    it('shows no error for the plan without a backend, but does for other failures', async () => {
      const store = TestBed.inject(ToolsStore);
      api.failure = { code: 'backend_unavailable', message: 'no tauri' };
      await store.loadInstallPlan();
      expect([store.installPlan(), store.planError()]).toEqual([null, null]);
      api.failure = { code: 'storage', message: 'locked' };
      await store.loadInstallPlan();
      expect(store.planError()?.code).toBe('storage');
    });

    it('starts only confirmed and reports a refusal', async () => {
      const store = TestBed.inject(ToolsStore);
      expect(await store.installTools(['nmap', 'tshark'])).toBe(true);
      expect(api.installStarts).toEqual([{ tools: ['nmap', 'tshark'], confirmed: true }]);
      expect(store.installing()).toBe(true);
      expect(store.installStatus()?.currentTool).toBe('nmap');

      api.failure = { code: 'invalid_input', message: 'an installation is already running' };
      expect(await store.installTools(['nmap'])).toBe(false);
      expect(store.installError()?.code).toBe('invalid_input');
    });

    it('follows tools://install and refreshes tools and plan once at the end', async () => {
      api.tools = missingNmap();
      api.plan = installPlan([installStep('nmap')]);
      const store = TestBed.inject(ToolsStore);
      await store.init();
      await store.detect();
      await store.installTools(['nmap']);
      api.commands.length = 0;

      api.emitInstall(
        installStatus({
          runId: 1,
          state: 'running',
          currentTool: 'nmap',
          results: [installResult('nmap', { state: 'running', processId: 7 })],
        }),
      );
      expect(store.shownRun()?.results[0].processId).toBe(7);
      expect(api.commands).toEqual([]);

      api.plan = installPlan([]);
      const done = installStatus({
        runId: 1,
        state: 'completed',
        results: [installResult('nmap', { state: 'succeeded', processId: 7, exitCode: 0 })],
        tools: [tool('tshark'), tool('wireshark'), tool('nmap'), tool('iperf3')],
      });
      api.emitInstall(done);
      api.emitInstall(done);
      await settle();
      expect(store.installing()).toBe(false);
      expect(store.isAvailable('nmap')).toBe(true);
      // the backend detected after the run: no second detection, and nothing is missing any more
      expect(api.commands).toEqual([]);
      expect(store.installPlan()).toBeNull();

      store.dismissInstall();
      expect(store.shownRun()).toBeNull();
      expect(store.installStatus()?.state).toBe('completed');
    });

    it('detects itself when the end of a run carries no tools', async () => {
      const store = TestBed.inject(ToolsStore);
      await store.init();
      api.emitInstall(installStatus({ runId: 3, state: 'failed', results: [] }));
      await settle();
      expect(api.commands).toContain('tools_detect');
    });

    it('picks up a run that is already going on, and cancels it', async () => {
      api.install = installStatus({
        runId: 2,
        state: 'running',
        currentTool: 'tshark',
        results: [installResult('tshark', { state: 'running', processId: 4 })],
      });
      const store = TestBed.inject(ToolsStore);
      await store.init();
      expect(store.installing()).toBe(true);
      await store.stopInstall();
      expect(api.commands).toContain('tools_install_stop');
      expect(store.installStatus()?.cancelPending).toBe(true);
    });

    it('never lets an older or a running status replace a finished one of the same run', () => {
      const running = installStatus({ runId: 2, state: 'running' });
      const done = installStatus({ runId: 2, state: 'cancelled' });
      expect(newerInstallStatus(null, running)).toBe(true);
      expect(newerInstallStatus(running, done)).toBe(true);
      expect(newerInstallStatus(done, running)).toBe(false);
      expect(newerInstallStatus(done, installStatus({ runId: 1, state: 'completed' }))).toBe(false);
      expect(newerInstallStatus(done, installStatus({ runId: 3, state: 'running' }))).toBe(true);
    });
  });

  describe('ProcessStore', () => {
    it('upsertProcess replaces by id and keeps the newest first', () => {
      const list = upsertProcess([process(1)], process(2));
      expect(list.map((p) => p.id)).toEqual([2, 1]);
      const ended = upsertProcess(list, process(1, { state: 'exited', exitCode: 0 }));
      expect(ended.map((p) => p.state)).toEqual(['running', 'exited']);
    });

    it('appendLines cuts at the front', () => {
      const line = (text: string) => ({ stream: 'stdout' as const, text });
      expect(appendLines([line('a'), line('b')], [line('c')], 2).map((l) => l.text)).toEqual([
        'b',
        'c',
      ]);
    });

    it('lists processes and follows their states', async () => {
      api.processes = [process(1)];
      const store = TestBed.inject(ProcessStore);
      await store.init();
      expect(store.running()).toHaveLength(1);
      api.emitState(process(2));
      api.emitState(process(1, { state: 'exited', exitCode: 0 }));
      expect(store.processes().map((p) => [p.id, p.state])).toEqual([
        [2, 'running'],
        [1, 'exited'],
      ]);
      expect(store.running().map((p) => p.id)).toEqual([2]);
    });

    it('holds output only for the selected process', async () => {
      api.processes = [process(1), process(2)];
      api.outputs.set(1, { id: 1, lines: [{ stream: 'stdout', text: 'old' }], dropped: 3 });
      const store = TestBed.inject(ProcessStore);
      await store.init();
      api.emitOutput({ id: 1, lines: [{ stream: 'stdout', text: 'unseen' }] });
      expect(store.output()).toEqual([]);

      await store.select(1);
      expect(store.output().map((l) => l.text)).toEqual(['old']);
      expect(store.dropped()).toBe(3);
      api.emitOutput({ id: 1, lines: [{ stream: 'stderr', text: 'new' }] });
      api.emitOutput({ id: 2, lines: [{ stream: 'stdout', text: 'other' }] });
      expect(store.output().map((l) => l.text)).toEqual(['old', 'new']);
    });

    it('restart follows the new process, clearing drops the selection of a finished one', async () => {
      api.processes = [process(1, { state: 'exited', exitCode: 0 })];
      const store = TestBed.inject(ProcessStore);
      await store.init();
      await store.select(1);
      await store.restart(1);
      expect(store.selectedId()).toBe(101);
      expect(store.processes().map((p) => p.id)).toEqual([101, 1]);

      await store.select(1);
      await store.clearFinished();
      expect(store.selectedId()).toBeNull();
      expect(api.commands).toContain('process_clear_finished');
    });
  });

  describe('EventsStore', () => {
    it('lists events, adds new ones in front and counts the unread', async () => {
      api.events = [appEvent(2), appEvent(1, { read: true })];
      const store = TestBed.inject(EventsStore);
      await store.init();
      expect(store.unread()).toBe(1);
      api.emitEvent(appEvent(3));
      api.emitEvent(appEvent(3));
      expect(store.events().map((e) => e.id)).toEqual([3, 2, 1]);
      expect(store.unread()).toBe(2);

      await store.markAllRead();
      expect(store.unread()).toBe(0);
      expect(api.commands.filter((c) => c === 'events_mark_read')).toHaveLength(1);
      await store.markAllRead();
      expect(api.commands.filter((c) => c === 'events_mark_read')).toHaveLength(1);
    });
  });
});
