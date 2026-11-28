import { describe, expect, it } from 'vitest';
import { zabbixProblem } from '../../../testing/fake-backend-api';
import {
  ackError,
  filterProblems,
  problemRows,
  severityKind,
  severityLabel,
  sortProblems,
} from './monitoring-alerts-logic';

describe('monitoring alerts logic', () => {
  const a = zabbixProblem('1', { severity: 2, clock: 1000, name: 'Disk' });
  const b = zabbixProblem('2', { severity: 5, clock: 500, name: 'Link down', acknowledged: true });
  const c = zabbixProblem('3', { severity: 5, clock: 900, name: 'Power', hostName: 'UPS' });

  it('sorts by severity, then newest', () => {
    expect(sortProblems([a, b, c]).map((p) => p.eventId)).toEqual(['3', '2', '1']);
    expect(severityLabel(5)).toBe('Katastrophe');
    expect(severityKind(4)).toBe('offline');
    expect(severityKind(2)).toBe('warning');
  });

  it('filters by severity, acknowledgement and words', () => {
    expect(
      filterProblems([a, b, c], { minSeverity: 4, unacknowledgedOnly: true, text: '' }),
    ).toEqual([c]);
    expect(
      filterProblems([a, b, c], { minSeverity: 0, unacknowledgedOnly: false, text: 'ups' }),
    ).toEqual([c]);
  });

  it('writes rows with symbols and durations', () => {
    const [row] = problemRows([zabbixProblem('9', { severity: 4, clock: 0, rClock: 65_000 })], 0);
    expect(row.severity).toBe('▲ Hoch');
    expect(row.duration).toBe('1 min 05 s');
    expect(row.ack).toBe('offen');
  });

  it('checks an acknowledgement', () => {
    expect(ackError('ok', false, [a])).toBeNull();
    expect(ackError('ok', true, [a])).toBe(
      'Mindestens ein Trigger erlaubt kein manuelles Schließen',
    );
    expect(ackError('ok', true, [{ ...a, manualClose: true }])).toBeNull();
    expect(ackError('x'.repeat(3000), false, [a])).not.toBeNull();
    expect(ackError('', false, [])).toBe('Kein Problem gewählt');
  });
});
