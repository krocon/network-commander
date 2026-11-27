import { process } from '../../testing/fake-backend-api';
import { outputText, processRows, stateKind, stateText } from './process-logic';

describe('process logic', () => {
  it('names every state, with the exit code where there is one', () => {
    expect(stateText(process(1))).toBe('läuft');
    expect(stateText(process(1, { state: 'exited', exitCode: 2 }))).toBe('beendet (Code 2)');
    expect(stateText(process(1, { state: 'stopped' }))).toBe('gestoppt');
    expect(stateText(process(1, { state: 'failed' }))).toBe('fehlgeschlagen');
  });

  it('a clean exit is fine, another code a warning, a failure an error', () => {
    expect(stateKind(process(1))).toBe('busy');
    expect(stateKind(process(1, { state: 'exited', exitCode: 0 }))).toBe('online');
    expect(stateKind(process(1, { state: 'exited', exitCode: 1 }))).toBe('warning');
    expect(stateKind(process(1, { state: 'stopped' }))).toBe('unknown');
    expect(stateKind(process(1, { state: 'failed' }))).toBe('offline');
  });

  it('only a finished process has a duration', () => {
    const running = process(1, { startedAt: 1000, pid: null });
    const ended = process(2, { startedAt: 1000, endedAt: 4000, state: 'exited', exitCode: 0 });
    const rows = processRows([running, ended]);
    expect(rows.map((r) => r.duration)).toEqual(['–', '3 s']);
    expect(rows[0].pid).toBe('–');
    expect(rows[1].state).toBe('beendet (Code 0)');
  });

  it('joins output, marks stderr and names dropped lines', () => {
    const lines = [
      { stream: 'stdout' as const, text: 'Nmap version 7.98' },
      { stream: 'stderr' as const, text: 'warning' },
    ];
    expect(outputText(lines, 0)).toBe('Nmap version 7.98\n[stderr] warning');
    expect(outputText(lines, 4).split('\n')[0]).toBe(
      '… 4 ältere Zeilen werden nicht mehr gehalten …',
    );
    expect(outputText([], 0)).toBe('');
  });
});
