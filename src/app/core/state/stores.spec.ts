import { TestBed } from '@angular/core/testing';
import { FakeBackendApi, appEvent, process, tool } from '../../../testing/fake-backend-api';
import { BackendApi } from '../api/backend-api';
import { EventsStore } from './events.store';
import { ProcessStore, appendLines, upsertProcess } from './process.store';
import { ToolsStore } from './tools.store';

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
