import {
  installPlan,
  installResult,
  installStatus,
  installStep,
  tool,
} from '../../../testing/fake-backend-api';
import { InstallPlan, ToolInstallStep } from '../../core/models/models';
import {
  buildConfirmSummary,
  copyText,
  installHint,
  installRunSummary,
  installStepKind,
  installStepLabel,
  installableSteps,
  manualSteps,
  postInstallNotes,
  stepFor,
  terminalCommands,
  toolKind,
  toolRows,
  toolState,
} from './integrations-logic';

/** macOS: TShark and Nmap via brew, the Wireshark GUI cask only in a terminal, iPerf3 present. */
const macPlan = installPlan([
  installStep('tshark'),
  installStep('wireshark'),
  installStep('nmap'),
  installStep('iperf3', { alreadyInstalled: true }),
]);

function winStep(id: 'tshark' | 'wireshark' | 'nmap', pkg: string): ToolInstallStep {
  return installStep(id, {
    packageId: pkg,
    displayCommand: `winget install --id ${pkg} --exact`,
    eligibility: 'elevated_prompt',
    requiresAdmin: true,
    reason: 'Windows fragt nach Administratorrechten (UAC).',
    postInstallNote: 'Für Live-Mitschnitte wird Npcap gebraucht (https://npcap.com).',
  });
}

/** Windows: TShark and Wireshark are one winget package. */
const winPlan: InstallPlan = installPlan(
  [
    winStep('tshark', 'WiresharkFoundation.Wireshark'),
    winStep('wireshark', 'WiresharkFoundation.Wireshark'),
    winStep('nmap', 'Insecure.Nmap'),
  ],
  {
    os: 'windows',
    manager: {
      id: 'winget',
      name: 'winget',
      executablePath: 'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe',
      elevationTool: null,
    },
    combinedCommand:
      'winget install --id WiresharkFoundation.Wireshark --exact\nwinget install --id Insecure.Nmap --exact',
    manualCommand: null,
  },
);

/** Linux without pkexec: everything only as a sudo command. */
const linuxNoPkexec: InstallPlan = installPlan(
  (['tshark', 'nmap'] as const).map((id) =>
    installStep(id, {
      packageId: id,
      displayCommand: `sudo apt-get install -y ${id}`,
      eligibility: 'manual_terminal',
      requiresAdmin: true,
      reason: 'pkexec wurde nicht gefunden: den Befehl im Terminal ausführen.',
    }),
  ),
  {
    os: 'linux',
    manager: { id: 'apt', name: 'APT', executablePath: '/usr/bin/apt-get', elevationTool: null },
    combinedCommand: 'sudo apt-get install -y tshark nmap',
    manualCommand: 'sudo apt-get install -y tshark nmap',
  },
);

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

  it('knows the Homebrew cask of the Wireshark GUI as fallback without a backend', () => {
    expect(installHint('wireshark', 'macos')).toBe('brew install --cask wireshark-app');
  });

  describe('installer', () => {
    it('splits missing tools into installable and manual ones', () => {
      expect(installableSteps(macPlan).map((s) => s.tool)).toEqual(['tshark', 'nmap']);
      expect(manualSteps(macPlan).map((s) => s.tool)).toEqual(['wireshark']);
      expect(installableSteps(winPlan).map((s) => s.tool)).toEqual(['tshark', 'wireshark', 'nmap']);
      expect(manualSteps(winPlan)).toEqual([]);
      expect(installableSteps(linuxNoPkexec)).toEqual([]);
      expect(manualSteps(linuxNoPkexec).map((s) => s.tool)).toEqual(['tshark', 'nmap']);
      expect(installableSteps(null)).toEqual([]);
      expect(stepFor(macPlan, 'nmap')?.packageId).toBe('nmap');
      expect(stepFor(null, 'nmap')).toBeNull();
    });

    it('summarises „install all“ on macOS: packages, the skipped cask, no admin prompt', () => {
      const summary = buildConfirmSummary(macPlan, ['tshark', 'wireshark', 'nmap', 'iperf3']);
      expect(summary.ids).toEqual(['tshark', 'nmap']);
      expect(summary.packages.map((p) => p.command)).toEqual([
        'brew install wireshark',
        'brew install nmap',
      ]);
      expect(summary.skippedManual.map((s) => s.tool)).toEqual(['wireshark']);
      expect(summary.requiresAdmin).toBe(false);
      expect(summary.managerLabel).toBe('Homebrew (/opt/homebrew/bin/brew)');
      expect(summary.notes).toEqual(['brew install --cask wireshark-chmodbpf']);
    });

    it('runs a shared Windows package once and says so; UAC is flagged', () => {
      const summary = buildConfirmSummary(winPlan, ['tshark', 'wireshark', 'nmap']);
      expect(summary.ids).toEqual(['tshark', 'wireshark', 'nmap']);
      expect(summary.packages.map((p) => [p.packageId, p.tools, p.sharedNote])).toEqual([
        [
          'WiresharkFoundation.Wireshark',
          ['tshark', 'wireshark'],
          'Ein Paket für TShark und Wireshark',
        ],
        ['Insecure.Nmap', ['nmap'], null],
      ]);
      expect(summary.requiresAdmin).toBe(true);
      expect(summary.notes).toHaveLength(1);
    });

    it('names pkexec next to the Linux package manager and only asks for what was requested', () => {
      const plan = installPlan(
        [installStep('nmap', { eligibility: 'elevated_prompt', requiresAdmin: true })],
        {
          os: 'linux',
          manager: {
            id: 'apt',
            name: 'APT',
            executablePath: '/usr/bin/apt-get',
            elevationTool: '/usr/bin/pkexec',
          },
        },
      );
      const summary = buildConfirmSummary(plan, ['nmap']);
      expect(summary.managerLabel).toBe('APT (/usr/bin/apt-get) über /usr/bin/pkexec');
      expect(summary.requiresAdmin).toBe(true);
      expect(buildConfirmSummary(macPlan, ['nmap']).ids).toEqual(['nmap']);
      expect(buildConfirmSummary(linuxNoPkexec, ['nmap']).ids).toEqual([]);
    });

    it('labels every step state in words and as a status kind', () => {
      expect(
        (['pending', 'running', 'succeeded', 'failed', 'skipped'] as const).map((s) => [
          installStepLabel(s),
          installStepKind(s),
        ]),
      ).toEqual([
        ['wartet', 'unknown'],
        ['wird installiert …', 'busy'],
        ['installiert', 'online'],
        ['fehlgeschlagen', 'offline'],
        ['übersprungen', 'warning'],
      ]);
    });

    it('sums up a run', () => {
      const ok = installResult('nmap', { state: 'succeeded' });
      const ok2 = installResult('iperf3', { state: 'succeeded' });
      const bad = installResult('tshark', { state: 'failed' });
      expect(installRunSummary(installStatus())).toBe('Noch keine Installation');
      expect(
        installRunSummary(
          installStatus({
            state: 'running',
            currentTool: 'tshark',
            results: [ok, installResult('tshark', { state: 'running' })],
          }),
        ),
      ).toBe('TShark wird installiert, 1 von 2 fertig');
      expect(
        installRunSummary(installStatus({ state: 'running', cancelPending: true, results: [ok] })),
      ).toContain('Abbruch angefordert');
      expect(installRunSummary(installStatus({ state: 'completed', results: [ok] }))).toBe(
        'Nmap installiert',
      );
      expect(installRunSummary(installStatus({ state: 'completed', results: [ok, ok2, ok] }))).toBe(
        'Alle 3 Werkzeuge installiert',
      );
      expect(
        installRunSummary(installStatus({ state: 'partial_failure', results: [ok, ok2, bad] })),
      ).toBe('2 von 3 installiert');
      expect(installRunSummary(installStatus({ state: 'failed', results: [bad] }))).toBe(
        'Installation fehlgeschlagen',
      );
      expect(installRunSummary(installStatus({ state: 'failed', results: [bad, bad] }))).toBe(
        'Keins der 2 Werkzeuge installiert',
      );
      expect(
        installRunSummary(
          installStatus({
            state: 'cancelled',
            results: [ok, installResult('tshark', { state: 'skipped' })],
          }),
        ),
      ).toBe('Installation abgebrochen (1 von 2 installiert)');
      expect(installRunSummary(installStatus({ state: 'cancelled', results: [bad] }))).toBe(
        'Installation abgebrochen',
      );
    });

    it('collects the notes of installed tools once', () => {
      const status = installStatus({
        state: 'partial_failure',
        results: [
          installResult('tshark', { state: 'succeeded' }),
          installResult('wireshark', { state: 'succeeded' }),
          installResult('nmap', { state: 'failed' }),
        ],
      });
      expect(postInstallNotes(macPlan, status)).toEqual(['brew install --cask wireshark-chmodbpf']);
      expect(postInstallNotes(null, status)).toEqual([]);
      expect(postInstallNotes(macPlan, null)).toEqual([]);
    });

    it('offers terminal commands: manual ones, everything at once, or the download pages', () => {
      expect(terminalCommands(macPlan).map((c) => [c.key, c.label])).toEqual([
        ['manual', 'Nur im Terminal: Wireshark'],
        ['combined', 'Alle fehlenden Werkzeuge im Terminal'],
      ]);
      // the same command twice is shown once
      expect(terminalCommands(linuxNoPkexec).map((c) => c.key)).toEqual(['manual']);
      expect(terminalCommands(winPlan).map((c) => c.command)).toEqual([winPlan.combinedCommand]);
      const none = installPlan(
        [installStep('nmap', { displayCommand: 'Download: https://nmap.org/download.html' })],
        { manager: null, combinedCommand: null, manualCommand: null, fallbackHint: 'kein brew' },
      );
      expect(terminalCommands(none)).toEqual([
        { key: 'nmap', label: 'Nmap', command: 'Download: https://nmap.org/download.html' },
      ]);
      expect(terminalCommands(null)).toEqual([]);
    });

    it('copies text and reports a missing or refusing clipboard instead of throwing', async () => {
      const written: string[] = [];
      const clipboard = { writeText: (t: string) => Promise.resolve(void written.push(t)) };
      expect(await copyText('brew install nmap', clipboard)).toBe('copied');
      expect(written).toEqual(['brew install nmap']);
      expect(await copyText('x', { writeText: () => Promise.reject(new Error('denied')) })).toBe(
        'failed',
      );
      expect(await copyText('x', undefined)).toBe('failed');
    });
  });
});
