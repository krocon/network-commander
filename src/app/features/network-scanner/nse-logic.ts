/** Pure logic of the NSE script picker: presets, filters and which scripts disturb. */
import { NseScript } from '../../core/models/scanner.models';

/** Categories whose scripts may disturb the target; the backend asks for a confirmation. */
export const DANGEROUS_CATEGORIES = [
  'intrusive',
  'vuln',
  'exploit',
  'dos',
  'brute',
  'malware',
  'fuzzer',
];

export interface NsePreset {
  readonly id: string;
  readonly label: string;
  /** Script names or categories; only those the local Nmap has are used. */
  readonly scripts: readonly string[];
}

export const NSE_PRESETS: readonly NsePreset[] = [
  {
    id: 'dns',
    label: 'DNS',
    scripts: ['dns-nsid', 'dns-recursion', 'dns-service-discovery', 'dns-srv-enum'],
  },
  {
    id: 'http',
    label: 'HTTP',
    scripts: ['http-enum', 'http-headers', 'http-title', 'http-methods'],
  },
  { id: 'smb', label: 'SMB', scripts: ['smb-os-discovery', 'smb2-security-mode', 'smb-protocols'] },
  { id: 'snmp', label: 'SNMP', scripts: ['snmp-info', 'snmp-sysdescr'] },
  {
    id: 'misconfig',
    label: 'Fehlkonfigurationen',
    scripts: ['ftp-anon', 'http-open-proxy', 'smtp-open-relay', 'ssh2-enum-algos', 'ssl-cert'],
  },
  { id: 'vuln', label: 'Schwachstellen (vuln)', scripts: ['vuln'] },
];

/** A name of the catalog or one of its categories. */
export function isKnown(name: string, scripts: readonly NseScript[]): boolean {
  return scripts.some((s) => s.name === name || s.categories.includes(name));
}

/** The scripts of a preset the local Nmap has. */
export function presetScripts(preset: NsePreset, scripts: readonly NseScript[]): string[] {
  return preset.scripts.filter((n) => isKnown(n, scripts));
}

export function isDangerous(name: string, scripts: readonly NseScript[]): boolean {
  if (DANGEROUS_CATEGORIES.includes(name)) return true;
  const script = scripts.find((s) => s.name === name);
  return !!script && script.categories.some((c) => DANGEROUS_CATEGORIES.includes(c));
}

/** All categories, sorted, with how many scripts each has. */
export function categories(scripts: readonly NseScript[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const s of scripts) for (const c of s.categories) counts.set(c, (counts.get(c) ?? 0) + 1);
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Scripts whose name or description holds every word, in a category (`''` = any). */
export function filterScripts(
  scripts: readonly NseScript[],
  query: string,
  category: string,
): NseScript[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return scripts.filter(
    (s) =>
      (!category || s.categories.includes(category)) &&
      words.every((w) => s.name.includes(w) || (s.description ?? '').toLowerCase().includes(w)),
  );
}

/** `selected` with `name` switched on or off. */
export function toggleScript(selected: readonly string[], name: string): string[] {
  return selected.includes(name) ? selected.filter((n) => n !== name) : [...selected, name];
}
