import { ToolId, ToolStatus } from '../../core/models/models';
import { StatusKind } from '../../shared/status-badge';

/** What a tool is for and where it comes from. Nothing here is downloaded or installed by the app. */
export interface ToolFacts {
  readonly purpose: string;
  /** The official source, shown as text. */
  readonly homepage: string;
  /** How it is usually installed, per operating system (`std::env::consts::OS`). */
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
      macos: 'brew install --cask wireshark',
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
