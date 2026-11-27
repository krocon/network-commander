import { emit } from '@tauri-apps/api/event';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { call } from './call';
import { subscribe } from './events';

describe('backend access', () => {
  afterEach(() => clearMocks());

  describe('without a backend', () => {
    it('call() rejects with backend_unavailable', async () => {
      await expect(call('system_info')).rejects.toEqual({
        code: 'backend_unavailable',
        message: 'desktop backend is not available',
      });
    });

    it('subscribe() resolves and never delivers', async () => {
      const off = await subscribe('process://state', () => {
        throw new Error('must not be called');
      });
      expect(() => off()).not.toThrow();
    });
  });

  describe('with the mocked Tauri IPC', () => {
    // `isTauri()` reads this flag; the real app gets it from the Tauri runtime
    const runtime = globalThis as { isTauri?: boolean };
    beforeEach(() => (runtime.isTauri = true));
    afterEach(() => delete runtime.isTauri);

    it('call() passes command and arguments and returns the answer', async () => {
      const seen: unknown[] = [];
      mockIPC((cmd, args) => {
        seen.push([cmd, args]);
        return { ok: true };
      });
      await expect(call('tool_set_path', { tool: 'nmap', path: null })).resolves.toEqual({
        ok: true,
      });
      expect(seen).toEqual([['tool_set_path', { tool: 'nmap', path: null }]]);
    });

    it('call() turns a rejection of the backend into an AppError', async () => {
      mockIPC(() => {
        throw { code: 'not_found', message: 'file not found', path: '/x/nmap' };
      });
      await expect(call('tool_set_path')).rejects.toEqual({
        code: 'not_found',
        message: 'file not found',
        path: '/x/nmap',
      });
    });

    it('call() turns an unexpected rejection into "unknown"', async () => {
      mockIPC(() => {
        throw 'command x not found';
      });
      await expect(call('x')).rejects.toEqual({ code: 'unknown', message: 'command x not found' });
    });

    it('subscribe() delivers payloads until it is ended', async () => {
      mockIPC(() => undefined, { shouldMockEvents: true });
      const seen: number[] = [];
      const off = await subscribe<number>('process://state', (n) => seen.push(n));
      await emit('process://state', 1);
      await emit('process://state', 2);
      off();
      await emit('process://state', 3);
      expect(seen).toEqual([1, 2]);
    });
  });
});
