/** Pure logic of scan profiles: a profile into the form, the form into a profile. */
import { ProfileOptions, ScanProfile } from '../../core/models/scanner.models';
import { ScanForm, checkForm, parseScriptArgs, scriptArgsText } from './scanner-logic';

/** The form with the options of a profile; targets, label and confirmation stay. */
export function applyProfile(form: ScanForm, options: ProfileOptions): ScanForm {
  return {
    ...form,
    scanType: options.scanType,
    ports: options.portRange ?? '',
    serviceDetection: options.serviceDetection,
    osDetection: options.osDetection,
    timing: options.timing,
    maxParallelism: options.maxParallelism?.toString() ?? '',
    hostTimeoutSecs: options.hostTimeoutSecs?.toString() ?? '',
    excludedPorts: options.excludedPorts ?? '',
    scripts: [...options.scripts],
    scriptArgs: scriptArgsText(options.scriptArgs),
    traceroute: options.traceroute,
  };
}

/** The options of the form, or what keeps it from being a profile (targets do not matter). */
export function optionsOf(form: ScanForm): ProfileOptions | string[] {
  const check = checkForm({ ...form, targets: '127.0.0.1', authorized: true, excludedHosts: '' });
  if (!check.request) return [...check.errors];
  const r = check.request;
  return {
    scanType: r.scanType,
    portRange: r.portRange,
    serviceDetection: r.serviceDetection,
    osDetection: r.osDetection,
    timing: r.timing,
    maxParallelism: r.maxParallelism,
    hostTimeoutSecs: r.hostTimeoutSecs,
    excludedPorts: r.excludedPorts,
    scripts: r.scripts,
    scriptArgs: parseScriptArgs(form.scriptArgs).args,
    traceroute: r.traceroute,
  };
}

/** Whether the form holds exactly the options of the profile. */
export function matchesProfile(form: ScanForm, profile: ScanProfile): boolean {
  const options = optionsOf(form);
  return (
    !Array.isArray(options) &&
    JSON.stringify(options) === JSON.stringify(normalized(profile.options))
  );
}

function normalized(o: ProfileOptions): ProfileOptions {
  return {
    ...o,
    serviceDetection: o.scanType !== 'discovery' && o.serviceDetection,
    osDetection: o.scanType !== 'discovery' && o.osDetection,
  };
}

/** A free name for a copy: `Name (Kopie)`, `Name (Kopie 2)` … */
export function copyName(name: string, taken: readonly string[]): string {
  const base = `${name} (Kopie)`;
  if (!taken.includes(base)) return base;
  for (let i = 2; ; i++) {
    const next = `${name} (Kopie ${i})`;
    if (!taken.includes(next)) return next;
  }
}
