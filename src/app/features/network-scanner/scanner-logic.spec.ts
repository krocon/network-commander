import { describe, expect, it } from 'vitest';
import { scanHost } from '../../../testing/fake-backend-api';
import {
  DEFAULT_FORM,
  ScanForm,
  allConfirmed,
  categoryCounts,
  checkForm,
  deviceTypeLabel,
  filterHosts,
  formOf,
  hostRows,
  isPrivilegeError,
  parseTarget,
  portError,
  reasonText,
  portRows,
  previewArgs,
  rememberTargets,
  splitTargets,
} from './scanner-logic';

const form = (change: Partial<ScanForm>): ScanForm => ({
  ...DEFAULT_FORM,
  targets: '192.168.1.0/24',
  authorized: true,
  ...change,
});

describe('targets', () => {
  it('accepts addresses, networks, ranges, IPv6 and names', () => {
    expect(parseTarget('192.168.1.0/24')).toEqual({
      text: '192.168.1.0/24',
      family: 'v4',
      addresses: 256,
    });
    expect(parseTarget('10.0.0.10-20')).toMatchObject({ addresses: 11 });
    expect(parseTarget('fe80::1%en0')).toMatchObject({ family: 'v6', addresses: 1 });
    expect(parseTarget('2001:db8::/120')).toMatchObject({ addresses: 256 });
    expect(parseTarget('nas.fritz.box')).toMatchObject({ family: 'name' });
  });

  it('refuses options, commands and too large networks', () => {
    for (const bad of [
      '-oN',
      '--script=x',
      '127.0.0.1;id',
      '$(id)',
      '10.0.0.0/8',
      '10.0.0.0/33',
      '300.1.1.1',
      '1.2.3',
      'fe80::/64',
      '10.0.0.20-10',
      'host-',
      'a..b',
    ]) {
      expect(typeof parseTarget(bad), bad).toBe('string');
    }
  });

  it('splits a field on blanks, commas and lines', () => {
    expect(splitTargets(' 10.0.0.1, 10.0.0.2\nnas ')).toEqual(['10.0.0.1', '10.0.0.2', 'nas']);
  });
});

describe('ports', () => {
  it('checks port lists like the backend', () => {
    for (const good of ['80', '22,80,443', '1-1024', 'T:80,U:53'])
      expect(portError(good)).toBeNull();
    for (const bad of ['0', '65536', '80-', '100-10', 'X:1', '80;id', '80 443']) {
      expect(portError(bad), bad).not.toBeNull();
    }
  });
});

describe('the form', () => {
  it('builds a request and its argument preview', () => {
    const check = checkForm(
      form({ ports: '22,80', maxParallelism: '10', excludedHosts: '192.168.1.1' }),
    );
    expect(check.errors).toEqual([]);
    expect(check.addresses).toBe(256);
    expect(check.intrusive).toEqual([]);
    expect(check.privileged).toBe(false);
    expect(previewArgs(check.request!)).toEqual([
      '-sT',
      '-p',
      '22,80',
      '-sV',
      '-T3',
      '--max-parallelism',
      '10',
      '--exclude',
      '192.168.1.1',
      '-v',
      '--stats-every',
      '2s',
      '--noninteractive',
      '-oX',
      '-',
      '192.168.1.0/24',
    ]);
  });

  it('needs the authorization and refuses what is wrong', () => {
    expect(checkForm(form({ authorized: false })).request).toBeNull();
    const check = checkForm(
      form({ targets: '10.0.0.1 fe80::1', ports: '0', hostTimeoutSecs: 'x' }),
    );
    expect(check.request).toBeNull();
    expect(check.errors.length).toBe(3);
    expect(checkForm(form({ scanType: 'discovery' })).errors).toHaveLength(1);
    expect(checkForm(form({ scanType: 'discovery', serviceDetection: false })).errors).toEqual([]);
  });

  it('names intrusive options and privileged scan types', () => {
    const check = checkForm(
      form({ targets: '10.0.0.0/21', scanType: 'udp', timing: 'T4', osDetection: true }),
    );
    expect(check.intrusive).toHaveLength(4);
    expect(check.privileged).toBe(true);
    expect(checkForm(form({ scanType: 'tcpSyn' })).privileged).toBe(true);
    expect(checkForm(form({ scanType: 'tcpSyn' })).intrusive).toEqual([]);
    expect(checkForm(form({ scripts: ['vuln'] })).intrusive).toHaveLength(1);
  });

  it('adds -6 for IPv6 and goes back to a form', () => {
    const request = checkForm(form({ targets: 'fe80::1' })).request!;
    expect(previewArgs(request).slice(0, 2)).toEqual(['-sT', '-6']);
    expect(formOf(request)).toMatchObject({ targets: 'fe80::1', authorized: false });
  });

  it('remembers confirmed targets', () => {
    expect(allConfirmed(['a'], ['a', 'b'])).toBe(true);
    expect(allConfirmed(['a', 'c'], ['a', 'b'])).toBe(false);
    expect(allConfirmed([], ['a'])).toBe(false);
    expect(rememberTargets(['b', 'a'], ['a', 'c'])).toEqual(['a', 'c', 'b']);
  });

  it('recognises missing rights', () => {
    expect(isPrivilegeError('Dieser Scan-Typ braucht Administrator-/Root-Rechte')).toBe(true);
    expect(isPrivilegeError('Failed to resolve')).toBe(false);
    expect(isPrivilegeError(null)).toBe(false);
  });
});

describe('results', () => {
  const web = scanHost(1, {
    hostname: 'fritz.box',
    openPortCount: 2,
    deviceType: 'router',
    osName: 'Linux 5',
    osAccuracy: 98,
    ports: [
      {
        port: 443,
        protocol: 'tcp',
        state: 'open',
        reason: null,
        serviceName: 'https',
        product: 'AVM',
        version: null,
        extraInfo: null,
        tunnel: 'ssl',
        category: 'web',
        cpe: [],
        scripts: [],
      },
      {
        port: 22,
        protocol: 'tcp',
        state: 'open',
        reason: null,
        serviceName: 'ssh',
        product: null,
        version: null,
        extraInfo: null,
        tunnel: null,
        category: 'ssh',
        cpe: [],
        scripts: [],
      },
      {
        port: 23,
        protocol: 'tcp',
        state: 'closed',
        reason: null,
        serviceName: 'telnet',
        product: null,
        version: null,
        extraInfo: null,
        tunnel: null,
        category: 'other',
        cpe: [],
        scripts: [],
      },
    ],
  });
  const quiet = scanHost(2);

  it('makes rows with services and device types', () => {
    const [row] = hostRows([web]);
    expect(row.services).toBe('443/https+tls, 22/ssh');
    expect(row.os).toBe('Linux 5 (98 %)');
    expect(row.device).toBe('Router');
    expect(row.status).toBe('online');
    expect(deviceTypeLabel('WAP')).toBe('Access Point');
    expect(deviceTypeLabel('toaster')).toBe('toaster');
  });

  it('names the reason of hosts that only the ARP table showed', () => {
    expect(reasonText('arp-cache')).toContain('ARP-Tabelle');
    expect(reasonText('syn-ack')).toBe('syn-ack');
    expect(reasonText(null)).toBe('–');
  });

  it('filters by status, category and open ports', () => {
    expect(filterHosts([web, quiet], { status: 'all', category: 'ssh', openOnly: false })).toEqual([
      web,
    ]);
    expect(
      filterHosts([web, quiet], { status: 'all', category: 'other', openOnly: false }),
    ).toEqual([]);
    expect(filterHosts([web, quiet], { status: 'up', category: 'all', openOnly: true })).toEqual([
      web,
    ]);
    expect(categoryCounts([web, quiet])).toMatchObject({ web: 1, ssh: 1, other: 0 });
  });

  it('describes ports', () => {
    expect(portRows(web.ports)[0]).toMatchObject({
      port: '443/tcp',
      tls: 'TLS',
      category: 'Web',
      product: 'AVM',
    });
  });
});
