import {
  Activity,
  FileChartColumn,
  Gauge,
  IconNode,
  LayoutDashboard,
  MonitorDot,
  Network,
  Plug,
  Radar,
  Settings,
} from 'lucide';
import { ActionId } from '../actions/action-catalog';
import { ToolId } from '../models/models';

/** An entry of the main navigation: one feature module. */
export interface NavItem {
  readonly id: string;
  readonly label: string;
  /** Route path, without the leading slash. */
  readonly path: string;
  readonly icon: IconNode;
  readonly action: ActionId;
  /** What the module is for, one sentence. */
  readonly summary: string;
  /** The development phase of the project prompt that delivers it. */
  readonly phase: number;
  /** The module works. `false`: its page says that it is not implemented yet. */
  readonly ready: boolean;
  /** External tools the module needs. */
  readonly tools: readonly ToolId[];
  /** It needs a Zabbix server (configured in phase 5). */
  readonly zabbix?: boolean;
}

export const NAV_ITEMS: readonly NavItem[] = [
  {
    id: 'dashboard',
    label: 'Dashboard',
    path: 'dashboard',
    icon: LayoutDashboard,
    action: 'GO_1',
    summary: 'Überblick über Werkzeuge, laufende Prozesse und Ereignisse.',
    phase: 1,
    ready: true,
    tools: [],
  },
  {
    id: 'packet-analyzer',
    label: 'Packet Analyzer',
    path: 'packet-analyzer',
    icon: Activity,
    action: 'GO_2',
    summary: 'Pakete mitschneiden und Protokolle analysieren mit TShark.',
    phase: 4,
    ready: false,
    tools: ['tshark'],
  },
  {
    id: 'network-scanner',
    label: 'Network Scanner',
    path: 'network-scanner',
    icon: Radar,
    action: 'GO_3',
    summary: 'Geräte, offene Ports und Dienste finden mit Nmap.',
    phase: 2,
    ready: false,
    tools: ['nmap'],
  },
  {
    id: 'monitoring',
    label: 'Network Monitoring',
    path: 'monitoring',
    icon: MonitorDot,
    action: 'GO_4',
    summary: 'Hosts, Messwerte und Alarme eines Zabbix-Servers.',
    phase: 5,
    ready: false,
    tools: [],
    zabbix: true,
  },
  {
    id: 'speed-test',
    label: 'Speed Test',
    path: 'speed-test',
    icon: Gauge,
    action: 'GO_5',
    summary: 'Durchsatz, Jitter und Paketverlust messen mit iPerf3.',
    phase: 3,
    ready: false,
    tools: ['iperf3'],
  },
  {
    id: 'network-topology',
    label: 'Network Topology',
    path: 'network-topology',
    icon: Network,
    action: 'GO_6',
    summary: 'Geräte und belegte Verbindungen aus Nmap und Zabbix als Graph.',
    phase: 6,
    ready: false,
    tools: ['nmap'],
    zabbix: true,
  },
  {
    id: 'reports',
    label: 'Reports & History',
    path: 'reports',
    icon: FileChartColumn,
    action: 'GO_7',
    summary: 'Gespeicherte Scans, Messungen und Mitschnitte vergleichen und exportieren.',
    phase: 7,
    ready: false,
    tools: [],
  },
  {
    id: 'integrations',
    label: 'Tools & Integrations',
    path: 'integrations',
    icon: Plug,
    action: 'GO_8',
    summary: 'Externe Programme erkennen, prüfen und ihre Pfade festlegen.',
    phase: 1,
    ready: true,
    tools: [],
  },
  {
    id: 'settings',
    label: 'Settings',
    path: 'settings',
    icon: Settings,
    action: 'GO_9',
    summary: 'Farbschema, Darstellung und Angaben zur Installation.',
    phase: 1,
    ready: true,
    tools: [],
  },
];

export function navItem(id: string): NavItem | undefined {
  return NAV_ITEMS.find((item) => item.id === id);
}
