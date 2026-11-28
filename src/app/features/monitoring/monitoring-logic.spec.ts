import { describe, expect, it } from 'vitest';
import { zabbixHost, zabbixServer } from '../../../testing/fake-backend-api';
import {
  EMPTY_SERVER_FORM,
  checkServerForm,
  distinct,
  endpointPreview,
  filterHosts,
  formatMetric,
  hostRows,
  securityNotes,
  serverStatusText,
  snmpBadge,
} from './monitoring-logic';

describe('monitoring logic', () => {
  it('previews the endpoint and checks the server form', () => {
    expect(endpointPreview('https://zabbix.local')).toBe('https://zabbix.local/api_jsonrpc.php');
    expect(endpointPreview('https://z.example.com/zabbix/api_jsonrpc.php')).toBe(
      'https://z.example.com/zabbix/api_jsonrpc.php',
    );
    expect(endpointPreview('https://user:pw@z.local')).toBeNull();
    expect(endpointPreview('zabbix.local')).toBeNull();
    expect(
      checkServerForm(
        { ...EMPTY_SERVER_FORM, name: 'Lab', url: 'https://z.local', secret: 't' },
        false,
      ),
    ).toEqual([]);
    expect(
      checkServerForm({ ...EMPTY_SERVER_FORM, name: 'Lab', url: 'https://z.local' }, true),
    ).toEqual([]);
    expect(checkServerForm({ ...EMPTY_SERVER_FORM, authMode: 'credentials' }, false)).toHaveLength(
      4,
    );
    expect(securityNotes({ url: 'http://z', allowInsecureTls: true })).toHaveLength(2);
    expect(serverStatusText(zabbixServer(1, { lastStatus: 'warning' }))).toBe(
      'verbunden (unsicher)',
    );
  });

  it('filters hosts and shows SNMP in words', () => {
    const sw = zabbixHost('1', {
      deviceType: 'switch',
      groups: ['Switches'],
      segment: '10.0.1.0/24',
      interfaces: [
        {
          interfaceId: '1',
          kind: 'snmp',
          ip: '10.0.1.2',
          dns: null,
          port: '161',
          main: true,
          available: 'available',
          error: null,
          snmp: {
            version: 'v3',
            communityMasked: null,
            securityName: 'mon',
            securityLevel: 'authPriv',
            authProtocol: 'SHA1',
            privProtocol: 'AES128',
            contextName: null,
          },
        },
      ],
    });
    const srv = zabbixHost('2', {
      available: 'unavailable',
      interfaces: [
        {
          interfaceId: '2',
          kind: 'agent',
          ip: '10.0.0.9',
          dns: null,
          port: '10050',
          main: true,
          available: 'unavailable',
          error: null,
          snmp: null,
        },
      ],
    });
    expect(
      filterHosts([sw, srv], { deviceType: 'switch', group: '', segment: '', availability: '' }),
    ).toEqual([sw]);
    expect(
      filterHosts([sw, srv], {
        deviceType: '',
        group: '',
        segment: '',
        availability: 'unavailable',
      }),
    ).toEqual([srv]);
    expect(snmpBadge(sw)).toBe('SNMP v3 (authPriv)');
    expect(snmpBadge(srv)).toBe('Agent');
    expect(hostRows([srv])[0].status).toBe('nicht verfügbar');
    expect(distinct(['b', null, 'a', 'b'])).toEqual(['a', 'b']);
  });

  it('writes figures with their units', () => {
    expect(formatMetric({ value: 12.5, unit: '%' })).toBe('12,5 %');
    expect(formatMetric({ value: 1.5e6, unit: 'bps' })).toBe('1,50 Mbit/s');
    expect(formatMetric({ value: 4.2, unit: 'ms' })).toBe('4,2 ms');
    expect(formatMetric({ value: 3 * 86_400 + 4 * 3600, unit: 's' })).toBe('3 d 4 h');
    expect(formatMetric({ value: 44, unit: '°C' })).toBe('44,0 °C');
    expect(formatMetric({ value: null, unit: '%' })).toBe('–');
  });
});
