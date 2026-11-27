import { tool } from '../../../testing/fake-backend-api';
import { installHint, toolKind, toolRows, toolState } from './integrations-logic';

describe('integrations logic', () => {
  it('tells available, missing and broken tools apart', () => {
    const found = tool('nmap');
    const missing = tool('nmap', { available: false, executablePath: null, version: null });
    const broken = { ...missing, customPath: '/own/nmap', error: 'file not found' };
    expect([toolState(found), toolKind(found)]).toEqual(['verfügbar', 'online']);
    expect([toolState(missing), toolKind(missing)]).toEqual(['nicht gefunden', 'offline']);
    expect([toolState(broken), toolKind(broken)]).toEqual(['Fehler', 'warning']);
  });

  it('makes text rows: the path that is used, else the configured one', () => {
    const rows = toolRows([
      tool('iperf3', {
        version: '3.17.1',
        customPath: '/own/iperf3',
        executablePath: '/own/iperf3',
      }),
      tool('tshark', { available: false, executablePath: null, version: null }),
      tool('nmap', {
        available: false,
        executablePath: null,
        version: null,
        customPath: '/gone/nmap',
        error: 'file not found',
      }),
    ]);
    expect(rows.map((r) => [r.version, r.path, r.source])).toEqual([
      ['3.17.1', '/own/iperf3', 'festgelegt'],
      ['–', '–', 'automatisch'],
      ['–', '/gone/nmap', 'festgelegt'],
    ]);
    expect(rows[0].purpose).toContain('Speed Test');
  });

  it('knows an install command per system, none for an unknown one', () => {
    expect(installHint('nmap', 'macos')).toBe('brew install nmap');
    expect(installHint('nmap', 'linux')).toBe('sudo apt install nmap');
    expect(installHint('nmap', 'freebsd')).toBeNull();
    expect(installHint('nmap', undefined)).toBeNull();
  });
});
