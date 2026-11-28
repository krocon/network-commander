import { describe, expect, it } from 'vitest';
import { profile } from '../../../testing/fake-backend-api';
import { applyProfile, copyName, matchesProfile, optionsOf } from './profile-logic';
import { DEFAULT_FORM } from './scanner-logic';

describe('profile logic', () => {
  const audit = profile('builtin:audit', {
    name: 'Security Audit',
    options: {
      ...profile('x').options,
      serviceDetection: true,
      scripts: ['vuln'],
      scriptArgs: { 'http.useragent': 'nc' },
      portRange: '1-1024',
    },
  });

  it('puts a profile into the form and keeps targets and confirmation', () => {
    const form = applyProfile(
      { ...DEFAULT_FORM, targets: '10.0.0.1', authorized: true },
      audit.options,
    );
    expect(form).toMatchObject({
      targets: '10.0.0.1',
      authorized: true,
      ports: '1-1024',
      scripts: ['vuln'],
      scriptArgs: 'http.useragent=nc',
    });
    expect(matchesProfile(form, audit)).toBe(true);
    expect(matchesProfile({ ...form, ports: '80' }, audit)).toBe(false);
  });

  it('turns the form into options without needing targets', () => {
    const options = optionsOf({ ...DEFAULT_FORM, ports: '22' });
    expect(options).toMatchObject({ portRange: '22', scanType: 'tcpConnect' });
    expect(optionsOf({ ...DEFAULT_FORM, ports: '0' })).toEqual([
      'Ports: Port außerhalb 1–65535 in „0“',
    ]);
  });

  it('finds a free name for a copy', () => {
    expect(copyName('Quick Scan', [])).toBe('Quick Scan (Kopie)');
    expect(copyName('A', ['A (Kopie)', 'A (Kopie 2)'])).toBe('A (Kopie 3)');
  });
});
