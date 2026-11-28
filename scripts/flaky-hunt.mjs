#!/usr/bin/env node
// Runs the test suites several times in a row and reports every failure (races show up under
// load). No shell: programs and arguments are passed as lists.
//
//   node scripts/flaky-hunt.mjs --runs 10            Rust and frontend tests
//   node scripts/flaky-hunt.mjs --runs 10 --rust     Rust only
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const runsAt = args.indexOf('--runs');
const runs = runsAt >= 0 ? Number(args[runsAt + 1]) : 10;
if (!Number.isInteger(runs) || runs < 1 || runs > 500) {
  console.error('--runs braucht eine Zahl von 1 bis 500');
  process.exit(2);
}
const onlyRust = args.includes('--rust');
const onlyWeb = args.includes('--web');

const suites = [];
if (!onlyWeb) {
  suites.push({
    name: 'rust',
    program: 'cargo',
    args: ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--', '--test-threads=8'],
    failed: (out) => [...out.matchAll(/^test (\S+) \.\.\. FAILED$/gm)].map((m) => m[1]),
    // the panic messages of the failed tests, so a race on CI can be read from the log
    details: (out) => {
      const from = out.indexOf('\nfailures:\n');
      if (from < 0) return null;
      const to = out.indexOf('\ntest result:', from);
      return out
        .slice(from + 1, to < 0 ? undefined : to)
        .split('\n')
        .slice(0, 80)
        .join('\n');
    },
  });
}
if (!onlyRust) {
  suites.push({
    name: 'web',
    program: process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
    args: ['test'],
    failed: (out) => [...out.matchAll(/^\s*(?:×|✗|FAIL)\s+(.+)$/gm)].map((m) => m[1].trim()),
  });
}

const failures = new Map();
let failedRuns = 0;
for (let run = 1; run <= runs; run++) {
  for (const suite of suites) {
    const started = Date.now();
    const result = spawnSync(suite.program, suite.args, {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, CI: '1' },
    });
    const out = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    const ok = result.status === 0;
    const names = ok ? [] : suite.failed(out);
    if (!ok) failedRuns++;
    for (const n of names)
      failures.set(`${suite.name}: ${n}`, (failures.get(`${suite.name}: ${n}`) ?? 0) + 1);
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`run ${run}/${runs} ${suite.name}: ${ok ? 'ok' : 'FAILED'} (${secs} s)`);
    const details = ok ? null : suite.details?.(out);
    if (details) console.log(details);
    else if (!ok && names.length === 0) console.log(out.split('\n').slice(-30).join('\n'));
  }
}

console.log('');
if (failures.size === 0 && failedRuns === 0) {
  console.log(`0 Fehlschläge in ${runs} Läufen.`);
} else {
  console.log(`${failedRuns} fehlgeschlagene Läufe:`);
  for (const [name, n] of [...failures].sort((a, b) => b[1] - a[1])) console.log(`  ${n}× ${name}`);
  process.exit(1);
}
