import {
  InstallPlan,
  InstallStatus,
  InstallStepState,
  ToolId,
  ToolInstallStep,
  ToolStatus,
} from '../../core/models/models';
import { StatusKind } from '../../shared/status-badge';

/**
 * What a tool is for and where it comes from. The install commands are only the fallback without a
 * backend (`pnpm start`); with one, `tools_install_plan` says what this system uses.
 */
export interface ToolFacts {
  readonly purpose: string;
  /** The official source, shown as text. */
  readonly homepage: string;
  /** How it is usually installed, per operating system (`std::env::consts::OS`); fallback only. */
  readonly install: Readonly<Record<string, string>>;
  readonly note?: string;
}

export const TOOL_FACTS: Readonly<Record<ToolId, ToolFacts>> = {
  tshark: {
    purpose: 'Pakete mitschneiden und dekodieren (Packet Analyzer)',
    homepage: 'https://www.wireshark.org/download.html',
    install: {
      macos: 'brew install wireshark',
      linux: 'sudo apt install tshark',
      windows: 'winget install WiresharkFoundation.Wireshark',
    },
    note: 'TShark gehört zu Wireshark. Für Live-Mitschnitte braucht das Betriebssystem zusätzliche Capture-Rechte (macOS: ChmodBPF, Linux: Gruppe wireshark, Windows: Npcap).',
  },
  wireshark: {
    purpose: 'Mitschnitte in der Wireshark-Oberfläche öffnen',
    homepage: 'https://www.wireshark.org/download.html',
    install: {
      macos: 'brew install --cask wireshark-app',
      linux: 'sudo apt install wireshark',
      windows: 'winget install WiresharkFoundation.Wireshark',
    },
    note: 'Wird zur Erkennung nicht gestartet; die Version kommt vom TShark im selben Ordner.',
  },
  nmap: {
    purpose: 'Geräte, Ports und Dienste erkennen (Network Scanner)',
    homepage: 'https://nmap.org/download.html',
    install: {
      macos: 'brew install nmap',
      linux: 'sudo apt install nmap',
      windows: 'winget install Insecure.Nmap',
    },
  },
  iperf3: {
    purpose: 'Durchsatz, Jitter und Paketverlust messen (Speed Test)',
    homepage: 'https://iperf.fr/iperf-download.php',
    install: {
      macos: 'brew install iperf3',
      linux: 'sudo apt install iperf3',
      windows: 'winget install ar51an.iPerf3',
    },
  },
};

/** A tool as the table shows it: text only. */
export interface ToolRow {
  readonly id: ToolId;
  readonly name: string;
  readonly purpose: string;
  readonly state: string;
  readonly version: string;
  readonly path: string;
  readonly source: string;
}

export function toolKind(tool: ToolStatus): StatusKind {
  if (tool.available) return 'online';
  return tool.error ? 'warning' : 'offline';
}

export function toolState(tool: ToolStatus): string {
  if (tool.available) return 'verfügbar';
  if (tool.error) return 'Fehler';
  return 'nicht gefunden';
}

export function toolRows(tools: readonly ToolStatus[]): ToolRow[] {
  return tools.map((tool) => ({
    id: tool.id,
    name: tool.name,
    purpose: TOOL_FACTS[tool.id].purpose,
    state: toolState(tool),
    version: tool.version ?? '–',
    path: tool.executablePath ?? tool.customPath ?? '–',
    source: tool.customPath ? 'festgelegt' : 'automatisch',
  }));
}

/** The install command for an operating system; `null` when none is known for it. */
export function installHint(tool: ToolId, os: string | undefined): string | null {
  return (os && TOOL_FACTS[tool].install[os]) || null;
}

export const TOOL_NAMES: Readonly<Record<ToolId, string>> = {
  tshark: 'TShark',
  wireshark: 'Wireshark',
  nmap: 'Nmap',
  iperf3: 'iPerf3',
};

// --- installer (prompt 015) ---

/** The step of a tool in the plan; `null` when the plan does not list it (installed, no backend). */
export function stepFor(plan: InstallPlan | null, tool: ToolId): ToolInstallStep | null {
  return plan?.steps.find((s) => s.tool === tool) ?? null;
}

/** Missing tools the app can install itself (`direct` or `elevated_prompt`). */
export function installableSteps(plan: InstallPlan | null): ToolInstallStep[] {
  return (plan?.steps ?? []).filter(
    (s) => !s.alreadyInstalled && s.eligibility !== 'manual_terminal',
  );
}

/** Missing tools that need a terminal or a download. */
export function manualSteps(plan: InstallPlan | null): ToolInstallStep[] {
  return (plan?.steps ?? []).filter(
    (s) => !s.alreadyInstalled && s.eligibility === 'manual_terminal',
  );
}

/** One package the installer runs: tools that share it are installed in one go. */
export interface InstallPackage {
  readonly packageId: string;
  readonly command: string;
  readonly tools: readonly ToolId[];
  readonly toolNames: string;
  readonly requiresAdmin: boolean;
  /** Said when several tools share the package. */
  readonly sharedNote: string | null;
}

export interface ConfirmSummary {
  /** The tools to send to `tools_install_start`. */
  readonly ids: readonly ToolId[];
  readonly packages: readonly InstallPackage[];
  /** Requested, but only possible in a terminal; not started. */
  readonly skippedManual: readonly ToolInstallStep[];
  /** The system will ask for admin rights (UAC, Polkit). */
  readonly requiresAdmin: boolean;
  /** e.g. „Homebrew (/opt/homebrew/bin/brew)“, with the elevation tool on Linux. */
  readonly managerLabel: string;
  /** Capture rights and the like, left to do afterwards. */
  readonly notes: readonly string[];
}

/** What the confirmation dialog shows for installing `requested`. */
export function buildConfirmSummary(
  plan: InstallPlan,
  requested: readonly ToolId[],
): ConfirmSummary {
  const wanted = plan.steps.filter((s) => requested.includes(s.tool) && !s.alreadyInstalled);
  const executable = wanted.filter((s) => s.eligibility !== 'manual_terminal');
  const byPackage = new Map<string, ToolInstallStep[]>();
  for (const step of executable) {
    byPackage.set(step.packageId, [...(byPackage.get(step.packageId) ?? []), step]);
  }
  const packages = [...byPackage.values()].map((steps): InstallPackage => {
    const names = steps.map((s) => s.toolName).join(' und ');
    return {
      packageId: steps[0].packageId,
      command: steps[0].displayCommand,
      tools: steps.map((s) => s.tool),
      toolNames: names,
      requiresAdmin: steps.some((s) => s.requiresAdmin),
      sharedNote: steps.length > 1 ? `Ein Paket für ${names}` : null,
    };
  });
  const manager = plan.manager;
  const managerLabel = manager
    ? `${manager.name} (${manager.executablePath})` +
      (manager.elevationTool ? ` über ${manager.elevationTool}` : '')
    : 'kein Paketmanager';
  return {
    ids: executable.map((s) => s.tool),
    packages,
    skippedManual: wanted.filter((s) => s.eligibility === 'manual_terminal'),
    requiresAdmin: packages.some((p) => p.requiresAdmin),
    managerLabel,
    notes: unique(executable.map((s) => s.postInstallNote)),
  };
}

const STEP_LABELS: Readonly<Record<InstallStepState, string>> = {
  pending: 'wartet',
  running: 'wird installiert …',
  succeeded: 'installiert',
  failed: 'fehlgeschlagen',
  skipped: 'übersprungen',
};

const STEP_KINDS: Readonly<Record<InstallStepState, StatusKind>> = {
  pending: 'unknown',
  running: 'busy',
  succeeded: 'online',
  failed: 'offline',
  skipped: 'warning',
};

export function installStepLabel(state: InstallStepState): string {
  return STEP_LABELS[state];
}

export function installStepKind(state: InstallStepState): StatusKind {
  return STEP_KINDS[state];
}

/** One line about a run. */
export function installRunSummary(status: InstallStatus): string {
  const total = status.results.length;
  const ok = status.results.filter((r) => r.state === 'succeeded').length;
  const of = `${ok} von ${total} installiert`;
  switch (status.state) {
    case 'idle':
      return 'Noch keine Installation';
    case 'running': {
      if (status.cancelPending) {
        return 'Abbruch angefordert – der laufende Schritt hat Administratorrechte und endet von selbst; danach startet nichts mehr.';
      }
      const done = status.results.filter((r) => r.state !== 'pending' && r.state !== 'running');
      const current = status.currentTool
        ? `${TOOL_NAMES[status.currentTool]} wird installiert, `
        : '';
      return `${current}${done.length} von ${total} fertig`;
    }
    case 'completed':
      return total === 1
        ? `${toolList(status)} installiert`
        : `Alle ${total} Werkzeuge installiert`;
    case 'partial_failure':
      return of;
    case 'failed':
      return total === 1
        ? 'Installation fehlgeschlagen'
        : `Keins der ${total} Werkzeuge installiert`;
    case 'cancelled':
      return ok ? `Installation abgebrochen (${of})` : 'Installation abgebrochen';
  }
}

/** What is left to do by hand for the tools the run installed (deduplicated, run order). */
export function postInstallNotes(plan: InstallPlan | null, status: InstallStatus | null): string[] {
  if (!status) return [];
  const installed = new Set(
    status.results.filter((r) => r.state === 'succeeded').map((r) => r.tool),
  );
  const fromPlan = new Map((plan?.steps ?? []).map((s) => [s.tool, s.postInstallNote]));
  return unique([...installed].map((tool) => fromPlan.get(tool)));
}

/** A command to copy (into a terminal). */
export interface CopyCommand {
  readonly key: string;
  readonly label: string;
  readonly command: string;
}

/**
 * The terminal fallback: without a package manager the download page per tool; with one the
 * commands that only work in a terminal, and everything missing in one go.
 */
export function terminalCommands(plan: InstallPlan | null): CopyCommand[] {
  if (!plan) return [];
  const missing = plan.steps.filter((s) => !s.alreadyInstalled);
  if (!plan.manager) {
    return missing.map((s) => ({ key: s.tool, label: s.toolName, command: s.displayCommand }));
  }
  const list: CopyCommand[] = [];
  if (plan.manualCommand) {
    const names = manualSteps(plan)
      .map((s) => s.toolName)
      .join(', ');
    list.push({ key: 'manual', label: `Nur im Terminal: ${names}`, command: plan.manualCommand });
  }
  if (plan.combinedCommand && plan.combinedCommand !== plan.manualCommand) {
    list.push({
      key: 'combined',
      label: 'Alle fehlenden Werkzeuge im Terminal',
      command: plan.combinedCommand,
    });
  }
  return list;
}

export type CopyResult = 'copied' | 'failed';

/** Copies text; never rejects (the clipboard API may be missing or refuse in a webview). */
export async function copyText(
  text: string,
  clipboard: Pick<Clipboard, 'writeText'> | undefined = globalThis.navigator?.clipboard,
): Promise<CopyResult> {
  try {
    if (!clipboard) return 'failed';
    await clipboard.writeText(text);
    return 'copied';
  } catch {
    return 'failed';
  }
}

function toolList(status: InstallStatus): string {
  return status.results.map((r) => TOOL_NAMES[r.tool]).join(', ');
}

function unique(values: readonly (string | null | undefined)[]): string[] {
  return [...new Set(values.filter((v): v is string => !!v))];
}
