import { describe, expect, it } from 'vitest';
import { NseScript } from '../../core/models/scanner.models';
import {
  NSE_PRESETS,
  categories,
  filterScripts,
  isDangerous,
  isKnown,
  presetScripts,
  toggleScript,
} from './nse-logic';

const scripts: NseScript[] = [
  {
    name: 'http-title',
    categories: ['default', 'discovery', 'safe'],
    description: 'Shows the title of a page',
  },
  {
    name: 'http-enum',
    categories: ['discovery', 'intrusive', 'vuln'],
    description: 'Enumerates directories',
  },
  { name: 'ftp-brute', categories: ['brute', 'intrusive'], description: null },
  { name: 'smb-os-discovery', categories: ['default', 'discovery', 'safe'], description: 'SMB OS' },
];

describe('nse logic', () => {
  it('knows names and categories of the catalog', () => {
    expect(isKnown('http-title', scripts)).toBe(true);
    expect(isKnown('safe', scripts)).toBe(true);
    expect(isKnown('dns-nsid', scripts)).toBe(false);
  });

  it('uses only the preset scripts the local Nmap has', () => {
    const http = NSE_PRESETS.find((p) => p.id === 'http')!;
    expect(presetScripts(http, scripts)).toEqual(['http-enum', 'http-title']);
    const vuln = NSE_PRESETS.find((p) => p.id === 'vuln')!;
    expect(presetScripts(vuln, scripts)).toEqual(['vuln']);
  });

  it('marks scripts and categories that disturb', () => {
    expect(isDangerous('vuln', scripts)).toBe(true);
    expect(isDangerous('ftp-brute', scripts)).toBe(true);
    expect(isDangerous('http-enum', scripts)).toBe(true);
    expect(isDangerous('http-title', scripts)).toBe(false);
    expect(isDangerous('safe', scripts)).toBe(false);
  });

  it('filters by words and category', () => {
    expect(filterScripts(scripts, 'http', '').map((s) => s.name)).toEqual([
      'http-title',
      'http-enum',
    ]);
    expect(filterScripts(scripts, 'title page', '').map((s) => s.name)).toEqual(['http-title']);
    expect(filterScripts(scripts, '', 'brute').map((s) => s.name)).toEqual(['ftp-brute']);
    expect(categories(scripts)[0]).toEqual({ name: 'brute', count: 1 });
  });

  it('switches scripts on and off', () => {
    expect(toggleScript(['a'], 'b')).toEqual(['a', 'b']);
    expect(toggleScript(['a', 'b'], 'a')).toEqual(['b']);
  });
});
