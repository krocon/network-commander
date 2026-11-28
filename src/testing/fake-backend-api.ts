import { BackendApi } from '../app/core/api/backend-api';
import { AppError } from '../app/core/errors/app-error';
import {
  AppEvent,
  InstallPlan,
  InstallStatus,
  InstallToolResult,
  OutputSnapshot,
  ProcessInfo,
  ProcessOutput,
  SystemInfo,
  ToolId,
  ToolInstallStep,
  ToolStatus,
} from '../app/core/models/models';
import {
  CaptureExportFormat,
  CaptureInterfacesResult,
  CaptureRequest,
  CaptureStats,
  CaptureSummary,
  ConversationRow,
  EndpointRow,
  ExpertEntry,
  ExportScope,
  FilterFieldSuggestion,
  HierarchyNode,
  IoPoint,
  LengthBucket,
  PacketDetail,
  PacketRow,
  PacketSort,
  PacketsAdded,
  SortDir,
  StatsLayer,
  TcpConversationStats,
  TcpStreamContent,
  TcpStreamGraphData,
  TrafficSummary,
} from '../app/core/models/capture.models';
import {
  IntervalBatch,
  LocationStats,
  PerformancePoint,
  ScheduleDraft,
  SeriesDraft,
  SeriesRun,
  ServerInfo,
  ServerRequest,
  SpeedTestComparison,
  SpeedTestConfig,
  SpeedTestDetail,
  SpeedTestFilter,
  SpeedTestProfile,
  SpeedTestProfileDraft,
  SpeedTestSchedule,
  SpeedTestSeries,
  SpeedTestSummary,
} from '../app/core/models/iperf.models';
import {
  AcknowledgeRequest,
  HostMetrics,
  MetricHistoryQuery,
  MetricSeries,
  ProblemFilter,
  TimeRange,
  ZabbixDashboardSummary,
  ZabbixDiscovery,
  ZabbixHost,
  ZabbixIntegrations,
  ZabbixProblem,
  ZabbixServer,
  ZabbixServerDraft,
} from '../app/core/models/zabbix.models';
import {
  ManualEdgeDraft,
  NodeOverride,
  SavedPosition,
  TopologyEdge,
  TopologyGraph,
  TopologyNode,
  TopologyQuery,
} from '../app/core/models/topology.models';
import {
  DashboardSnapshot,
  GlobalSearchHit,
  Project,
  ProjectDraft,
} from '../app/core/models/project.models';
import {
  ChartImage,
  HistoryFilter,
  HistoryPage,
  MonitoringSnapshotSummary,
  NetworkEvolution,
  ReportSpec,
  ReportSummary,
} from '../app/core/models/reports.models';
import {
  NseCatalog,
  ProfileDraft,
  ProfileImport,
  ScanDetail,
  ScanDiff,
  ScanHost,
  ScanProfile,
  ScanRequest,
  ScanSummary,
} from '../app/core/models/scanner.models';

export function tool(id: ToolId, change: Partial<ToolStatus> = {}): ToolStatus {
  return {
    id,
    name: { tshark: 'TShark', wireshark: 'Wireshark', nmap: 'Nmap', iperf3: 'iPerf3' }[id],
    available: true,
    executablePath: `/opt/homebrew/bin/${id}`,
    customPath: null,
    version: '1.2.3',
    error: null,
    checkedAt: 1_700_000_000_000,
    ...change,
  };
}

const TOOL_NAMES: Record<ToolId, string> = {
  tshark: 'TShark',
  wireshark: 'Wireshark',
  nmap: 'Nmap',
  iperf3: 'iPerf3',
};

/** A step of a macOS (Homebrew) plan; the GUI cask of Wireshark is manual there. */
export function installStep(id: ToolId, change: Partial<ToolInstallStep> = {}): ToolInstallStep {
  const cask = id === 'wireshark';
  const pkg = { tshark: 'wireshark', wireshark: 'wireshark-app', nmap: 'nmap', iperf3: 'iperf3' }[
    id
  ];
  return {
    tool: id,
    toolName: TOOL_NAMES[id],
    packageId: pkg,
    displayCommand: cask ? `brew install --cask ${pkg}` : `brew install ${pkg}`,
    eligibility: cask ? 'manual_terminal' : 'direct',
    requiresAdmin: cask,
    alreadyInstalled: false,
    reason: cask ? 'Der Wireshark-Installer fragt nach dem Administrator-Passwort.' : null,
    postInstallNote:
      id === 'tshark' || id === 'wireshark' ? 'brew install --cask wireshark-chmodbpf' : null,
    ...change,
  };
}

export function installPlan(
  steps: ToolInstallStep[],
  change: Partial<InstallPlan> = {},
): InstallPlan {
  return {
    os: 'macos',
    manager: {
      id: 'homebrew',
      name: 'Homebrew',
      executablePath: '/opt/homebrew/bin/brew',
      elevationTool: null,
    },
    steps,
    combinedCommand: steps.length ? steps.map((s) => s.displayCommand).join(' && ') : null,
    manualCommand:
      steps
        .filter((s) => s.eligibility === 'manual_terminal')
        .map((s) => s.displayCommand)
        .join(' && ') || null,
    fallbackHint: null,
    ...change,
  };
}

export function installResult(
  id: ToolId,
  change: Partial<InstallToolResult> = {},
): InstallToolResult {
  return {
    tool: id,
    packageId: installStep(id).packageId,
    state: 'pending',
    processId: null,
    exitCode: null,
    message: null,
    ...change,
  };
}

export function installStatus(change: Partial<InstallStatus> = {}): InstallStatus {
  return {
    runId: 0,
    state: 'idle',
    currentTool: null,
    results: [],
    startedAt: null,
    endedAt: null,
    cancelPending: false,
    tools: [],
    ...change,
  };
}

export function process(id: number, change: Partial<ProcessInfo> = {}): ProcessInfo {
  return {
    id,
    tool: 'nmap',
    label: 'Nmap: Version ermitteln',
    commandLine: '/opt/homebrew/bin/nmap --version',
    pid: 4000 + id,
    state: 'running',
    exitCode: null,
    startedAt: 1_700_000_000_000 + id,
    endedAt: null,
    error: null,
    progress: null,
    ...change,
  };
}

export function appEvent(id: number, change: Partial<AppEvent> = {}): AppEvent {
  return {
    id,
    kind: 'tool_detected',
    severity: 'success',
    title: `Ereignis ${id}`,
    detail: null,
    source: 'nmap',
    createdAt: 1_700_000_000_000 + id,
    read: false,
    ...change,
  };
}

export function scanRequest(change: Partial<ScanRequest> = {}): ScanRequest {
  return {
    label: null,
    targets: ['192.168.1.0/24'],
    scanType: 'tcpConnect',
    portRange: null,
    serviceDetection: false,
    osDetection: false,
    timing: 'T3',
    maxParallelism: null,
    hostTimeoutSecs: null,
    excludedHosts: [],
    excludedPorts: null,
    scripts: [],
    scriptArgs: {},
    traceroute: false,
    authorizedConfirmed: true,
    intrusiveConfirmed: false,
    ...change,
  };
}

export function scanSummary(id: number, change: Partial<ScanSummary> = {}): ScanSummary {
  return {
    id,
    label: `Scan ${id}`,
    targets: ['192.168.1.0/24'],
    request: scanRequest(),
    status: 'finished',
    startedAt: 1_700_000_000_000 + id * 1000,
    finishedAt: 1_700_000_000_000 + id * 1000 + 500,
    hostCount: 256,
    onlineCount: 2,
    openPortCount: 3,
    nmapVersion: '7.98',
    commandLine: '/opt/homebrew/bin/nmap -sT 192.168.1.0/24',
    error: null,
    processId: null,
    progress: null,
    hasRawXml: true,
    projectId: null,
    ...change,
  };
}

export function scanHost(id: number, change: Partial<ScanHost> = {}): ScanHost {
  return {
    id,
    ip: `192.168.1.${id}`,
    ipv6: null,
    hostname: null,
    status: 'up',
    reason: 'syn-ack',
    mac: null,
    vendor: null,
    osName: null,
    osVersion: null,
    osAccuracy: null,
    deviceType: null,
    segment: '192.168.1.0/24',
    openPortCount: 0,
    lastSeen: 1_700_000_000_000,
    ports: [],
    osMatches: [],
    scripts: [],
    trace: [],
    ...change,
  };
}

export function profile(id: string, change: Partial<ScanProfile> = {}): ScanProfile {
  return {
    id,
    name: id,
    description: '',
    builtin: id.startsWith('builtin:'),
    options: {
      scanType: 'tcpConnect',
      portRange: null,
      serviceDetection: true,
      osDetection: false,
      timing: 'T3',
      maxParallelism: null,
      hostTimeoutSecs: null,
      excludedPorts: null,
      scripts: [],
      scriptArgs: {},
      traceroute: false,
    },
    createdAt: 0,
    updatedAt: 0,
    ...change,
  };
}

export function speedConfig(change: Partial<SpeedTestConfig> = {}): SpeedTestConfig {
  return {
    mode: 'tcpClient',
    serverAddress: '127.0.0.1',
    port: 5201,
    protocol: 'tcp',
    ipVersion: 'auto',
    durationSecs: 10,
    intervalSecs: 1,
    parallelStreams: 1,
    targetBandwidthMbps: null,
    tcpMss: null,
    windowSizeKb: null,
    dscp: null,
    label: null,
    location: null,
    ...change,
  };
}

export function speedTest(id: number, change: Partial<SpeedTestSummary> = {}): SpeedTestSummary {
  return {
    id,
    label: `Test ${id}`,
    location: null,
    config: speedConfig(),
    status: 'finished',
    startedAt: 1_700_000_000_000 + id * 1000,
    finishedAt: 1_700_000_000_000 + id * 1000 + 10_000,
    results: {
      downloadBps: null,
      uploadBps: 900e6,
      avgBps: 900e6,
      maxBps: 950e6,
      minBps: 850e6,
      jitterMs: null,
      packetLossPct: null,
      retransmits: 2,
      transferBytes: 1_125_000_000,
      durationSecs: 10,
    },
    error: null,
    processId: null,
    iperfVersion: '3.19',
    scheduleId: null,
    seriesRunId: null,
    projectId: null,
    ...change,
  };
}

export function captureSummary(id: number, change: Partial<CaptureSummary> = {}): CaptureSummary {
  return {
    id,
    name: `Mitschnitt ${id}`,
    filePath: `/data/captures/capture-${id}.pcapng`,
    interfaceName: 'en0',
    captureFilter: null,
    startedAt: 1_700_000_000_000 + id * 1000,
    finishedAt: 1_700_000_000_000 + id * 1000 + 5000,
    packetCount: 3,
    byteCount: 300,
    fileSizeBytes: 1024,
    isLive: true,
    running: false,
    notes: null,
    error: null,
    dropped: null,
    processId: null,
    ownedFile: true,
    projectId: null,
    ...change,
  };
}

export function packetRow(n: number, change: Partial<PacketRow> = {}): PacketRow {
  return {
    number: n,
    timeRel: n / 10,
    timeEpoch: 1_700_000_000 + n / 10,
    source: '192.168.1.20',
    destination: '93.184.216.34',
    protocol: 'TCP',
    length: 60 + n,
    info: `packet ${n}`,
    tcpFlags: '',
    srcPort: 50000,
    dstPort: 443,
    tcpStream: 0,
    marked: false,
    comment: null,
    ...change,
  };
}

export function zabbixServer(id: number, change: Partial<ZabbixServer> = {}): ZabbixServer {
  return {
    id,
    name: `Zabbix ${id}`,
    url: 'https://zabbix.local',
    apiEndpoint: 'https://zabbix.local/api_jsonrpc.php',
    authMode: 'token',
    username: null,
    allowInsecureTls: false,
    enabled: true,
    hasSecret: true,
    lastStatus: 'online',
    lastVersion: '7.0.5',
    lastCheckedAt: 1_700_000_000_000,
    lastError: null,
    createdAt: 0,
    updatedAt: 0,
    ...change,
  };
}

export function project(id: number, name: string, change: Partial<Project> = {}): Project {
  return {
    id,
    name,
    description: null,
    colorToken: null,
    createdAt: 0,
    updatedAt: 0,
    scanCount: 0,
    speedTestCount: 0,
    captureCount: 0,
    zabbixServerIds: [],
    isDefault: false,
    ...change,
  };
}

export function dashboardSnapshot(
  projectId: number,
  change: Partial<DashboardSnapshot> = {},
): DashboardSnapshot {
  return {
    projectId,
    kpis: {
      totalDevices: null,
      onlineDevices: null,
      offlineDevices: null,
      openPorts: null,
      activeAlerts: null,
      currentBandwidthBps: null,
      averageLatencyMs: null,
      lastScanAt: null,
      sources: [],
    },
    networkTraffic: [],
    bandwidthHistory: [],
    deviceAvailability: [],
    protocolDistribution: [],
    openPortsDistribution: [],
    networkHealth: { score: null, parts: [] },
    performanceHistory: [],
    recentAnalyses: [],
    zabbixNote: null,
    generatedAt: 0,
    ...change,
  };
}

export function topologyNode(key: string, change: Partial<TopologyNode> = {}): TopologyNode {
  return {
    key,
    label: key.replace(/^(ip|mac):/, ''),
    deviceType: 'server',
    deviceTypeSource: 'nmap',
    status: 'online',
    segment: '10.0.0.0/24',
    hostGroups: [],
    sources: ['nmap'],
    ip: key.startsWith('ip:') ? key.slice(3) : null,
    ipv6: null,
    hostname: null,
    mac: null,
    vendor: null,
    os: null,
    openPorts: [],
    services: [],
    monitoringStatus: null,
    problemSeverity: null,
    zabbixServerId: null,
    zabbixHostId: null,
    scanId: 1,
    scanHostId: 1,
    lastScan: 1_700_000_000_000,
    position: null,
    overridden: { customLabel: null, deviceType: null, groupName: null },
    notes: [],
    ...change,
  };
}

export function topologyGraph(nodes: TopologyNode[], edges: TopologyEdge[] = []): TopologyGraph {
  return {
    nodes,
    edges,
    stats: {
      nodeCount: nodes.length,
      edgeCount: edges.length,
      unconnectedCount: nodes.length,
      mergedCount: 0,
      byEvidence: { traceroute: 0, zabbix: 0, manual: 0 },
      hiddenManual: 0,
      tracedHosts: 0,
    },
    scan: { id: 1, label: 'LAN', finishedAt: 1_700_000_000_000 },
    zabbix: null,
  };
}

export function zabbixHost(id: string, change: Partial<ZabbixHost> = {}): ZabbixHost {
  return {
    hostId: id,
    host: `host-${id}`,
    name: `Host ${id}`,
    monitored: true,
    available: 'available',
    ip: '10.0.0.1',
    dns: null,
    deviceType: 'server',
    groups: ['Servers'],
    templates: ['Linux by Zabbix agent'],
    interfaces: [],
    segment: '10.0.0.0/24',
    snmpVersion: null,
    mac: null,
    ...change,
  };
}

export function zabbixProblem(id: string, change: Partial<ZabbixProblem> = {}): ZabbixProblem {
  return {
    eventId: id,
    triggerId: '1',
    hostId: '10084',
    hostName: 'Core Switch',
    name: `Problem ${id}`,
    severity: 3,
    clock: 1_700_000_000_000,
    rClock: null,
    acknowledged: false,
    acknowledges: [],
    alerts: [],
    expression: null,
    manualClose: false,
    opdata: null,
    ...change,
  };
}

/** The backend of the tests: answers from its fields, records what it is asked, sends events on demand. */
export class FakeBackendApi extends BackendApi {
  available = true;
  commands: string[] = [];
  /** Set to make the next command reject. */
  failure: AppError | null = null;

  tools: ToolStatus[] = [tool('tshark'), tool('wireshark'), tool('nmap'), tool('iperf3')];
  processes: ProcessInfo[] = [];
  outputs = new Map<number, OutputSnapshot>();
  events: AppEvent[] = [];
  settings: unknown = null;
  saved: object[] = [];
  picked: string | null = null;
  info: SystemInfo = {
    appVersion: '0.1.0',
    os: 'macos',
    arch: 'aarch64',
    dataDir: '/data',
    databasePath: '/data/network-commander.sqlite',
  };

  scans: ScanSummary[] = [];
  details = new Map<number, ScanDetail>();
  rawXml = new Map<number, string>();
  savedFiles: { name: string; content: string }[] = [];
  profiles: ScanProfile[] = [profile('builtin:quick', { name: 'Quick Scan' })];
  catalog: NseCatalog = { scriptsDir: '/nmap/scripts', scripts: [] };
  sources = new Map<string, string>();
  diff: ScanDiff | null = null;
  speedTests: SpeedTestSummary[] = [];
  speedDetails = new Map<number, SpeedTestDetail>();
  speedProfiles: SpeedTestProfile[] = [];
  schedules: SpeedTestSchedule[] = [];
  seriesList: SpeedTestSeries[] = [];
  serverInfo: ServerInfo | null = null;
  seriesRunning: SeriesRun | null = null;
  comparison: SpeedTestComparison | null = null;
  locations: LocationStats[] = [];
  history: PerformancePoint[] = [];
  captureIfaces: CaptureInterfacesResult = {
    interfaces: [{ index: 1, name: 'en0', description: 'Wi-Fi', kind: 'wifi' }],
    permission: { status: 'ok', message: 'ok', hint: null },
    tsharkVersion: '4.4.2',
    error: null,
  };
  captures: CaptureSummary[] = [];
  packetRows: PacketRow[] = [];
  filterFrames: number[] | null = null;
  packetDetails = new Map<number, PacketDetail>();
  filterFieldList: FilterFieldSuggestion[] = [];
  validFilters = new Set<string>(['', 'tcp', 'dns', 'ip.addr == 10.0.0.1']);
  tcpStreams: TcpConversationStats[] = [];
  followed: TcpStreamContent | null = null;
  tcpGraph: TcpStreamGraphData | null = null;
  hierarchy: HierarchyNode[] = [];
  endpointRows: EndpointRow[] = [];
  conversationRows: ConversationRow[] = [];
  ioPoints: IoPoint[] = [];
  lengths: LengthBucket[] = [];
  expert: ExpertEntry[] = [];
  traffic: TrafficSummary | null = null;
  zServers: ZabbixServer[] = [];
  zSecrets = new Map<number, string>();
  zHosts: ZabbixHost[] = [];
  zMetrics: HostMetrics | null = null;
  zDiscovery: ZabbixDiscovery | null = null;
  zDashboard: ZabbixDashboardSummary | null = null;
  zSeries: MetricSeries[] = [];
  zProblems: ZabbixProblem[] = [];
  zHistory: ZabbixProblem[] = [];
  zIntegrations: ZabbixIntegrations = { mediaTypes: [], actions: [], permissionNote: null };
  topology: TopologyGraph = topologyGraph([]);
  projects: Project[] = [project(1, 'Standard', { isDefault: true })];
  activeProject = 1;
  snapshot: DashboardSnapshot = dashboardSnapshot(1);
  searchHits: GlobalSearchHit[] = [];
  historyPage: HistoryPage = { items: [], total: 0, counts: [] };
  historyFilters: HistoryFilter[] = [];
  evolution: NetworkEvolution = {
    points: [],
    changes: [],
    devicesAdded: 0,
    devicesRemoved: 0,
    portsOpened: 0,
    portsClosed: 0,
    servicesChanged: 0,
  };
  reports: ReportSummary[] = [];
  created: { spec: ReportSpec; charts: ChartImage[] }[] = [];
  /** `true`: the save dialog is cancelled. */
  cancelDialog = false;
  searches: string[] = [];
  topologyQueries: TopologyQuery[] = [];
  savedPositions: SavedPosition[] = [];
  overrides: { nodeKey: string; value: NodeOverride }[] = [];
  private nextEdge = 1;
  imports: ProfileImport | null = null;
  started: ScanRequest[] = [];

  /** The plan `getToolInstallPlan` answers with (filtered by the requested tools). */
  plan: InstallPlan = installPlan([]);
  install: InstallStatus = installStatus();
  /** Calls of `startToolInstall`. */
  installStarts: { tools: ToolId[]; confirmed: boolean }[] = [];

  private stateHandlers = new Set<(info: ProcessInfo) => void>();
  private installHandlers = new Set<(status: InstallStatus) => void>();
  private scanHandlers = new Set<(scan: ScanSummary) => void>();
  private intervalHandlers = new Set<(batch: IntervalBatch) => void>();
  private iperfHandlers = new Set<(test: SpeedTestSummary) => void>();
  private serverHandlers = new Set<(server: ServerInfo | null) => void>();
  private scheduleHandlers = new Set<(list: SpeedTestSchedule[]) => void>();
  private seriesHandlers = new Set<(run: SeriesRun) => void>();
  private captureStatsHandlers = new Set<(stats: CaptureStats) => void>();
  private capturePacketHandlers = new Set<(added: PacketsAdded) => void>();
  private captureStateHandlers = new Set<(capture: CaptureSummary) => void>();
  private outputHandlers = new Set<(output: ProcessOutput) => void>();
  private eventHandlers = new Set<(event: AppEvent) => void>();

  private answer<T>(command: string, value: () => T): Promise<T> {
    this.commands.push(command);
    if (this.failure) {
      const failure = this.failure;
      this.failure = null;
      return Promise.reject(failure);
    }
    return Promise.resolve(value());
  }

  systemInfo = () => this.answer('system_info', () => this.info);
  setWindowChrome = (color: string, dark: boolean | null) =>
    this.answer(`chrome ${color} ${dark}`, () => undefined);

  detectTools = () => this.answer('tools_detect', () => this.tools);
  setToolPath = (id: ToolId, path: string | null) =>
    this.answer(`tool_set_path ${id} ${path}`, () => {
      const next = tool(id, { customPath: path, executablePath: path ?? `/usr/bin/${id}` });
      this.tools = this.tools.map((t) => (t.id === id ? next : t));
      return next;
    });
  pickToolPath = () => this.answer('tool_pick_path', () => this.picked);
  getToolInstallPlan = (tools?: ToolId[]) =>
    this.answer('tools_install_plan', () =>
      tools
        ? { ...this.plan, steps: this.plan.steps.filter((s) => tools.includes(s.tool)) }
        : this.plan,
    );
  startToolInstall = (tools: ToolId[], confirmed: boolean) =>
    this.answer('tools_install_start', () => {
      this.installStarts.push({ tools, confirmed });
      this.install = installStatus({
        runId: this.install.runId + 1,
        state: 'running',
        currentTool: tools[0] ?? null,
        results: tools.map((t, i) =>
          installResult(t, {
            state: i === 0 ? 'running' : 'pending',
            processId: i === 0 ? 7 : null,
          }),
        ),
        startedAt: 1_700_000_000_000,
      });
      return this.install;
    });
  stopToolInstall = () =>
    this.answer('tools_install_stop', () => {
      if (this.install.state === 'running') {
        this.install = { ...this.install, cancelPending: true };
      }
      return this.install;
    });
  getToolInstallStatus = () => this.answer('tools_install_status', () => this.install);

  listProcesses = () => this.answer('process_list', () => this.processes);
  stopProcess = (id: number) => this.answer(`process_stop ${id}`, () => undefined);
  restartProcess = (id: number) =>
    this.answer(`process_restart ${id}`, () => process(id + 100, { state: 'running' }));
  processOutput = (id: number) =>
    this.answer(
      `process_output ${id}`,
      () => this.outputs.get(id) ?? { id, lines: [], dropped: 0 },
    );
  clearFinishedProcesses = () =>
    this.answer('process_clear_finished', () => {
      this.processes = this.processes.filter((p) => p.state === 'running');
      return this.processes;
    });

  loadSettings = () => this.answer('settings_load', () => this.settings);
  saveSettings = (settings: object) =>
    this.answer('settings_save', () => {
      this.saved.push(settings);
    });

  listEvents = (limit: number) => this.answer(`events_list ${limit}`, () => this.events);
  markEventsRead = () => this.answer('events_mark_read', () => this.events.length);

  saveTextFile = (name: string, content: string) =>
    this.answer(`file_save_text ${name}`, () => {
      this.savedFiles.push({ name, content });
      return `/tmp/${name}`;
    });

  startScan = (request: ScanRequest) =>
    this.answer('scanner_start', () => {
      this.started.push(request);
      const scan = scanSummary(this.scans.length + 100, {
        status: 'running',
        request,
        targets: request.targets,
        processId: 7,
        finishedAt: null,
      });
      this.scans = [scan, ...this.scans];
      return scan;
    });
  stopScan = (scanId: number) => this.answer(`scanner_stop ${scanId}`, () => undefined);
  listScans = (limit: number, offset: number) =>
    this.answer(`scanner_list ${limit} ${offset}`, () => this.scans.slice(offset, offset + limit));
  scanDetail = (scanId: number) =>
    this.answer(`scanner_detail ${scanId}`, () => {
      const detail = this.details.get(scanId);
      if (detail) return detail;
      const summary = this.scans.find((s) => s.id === scanId) ?? scanSummary(scanId);
      return { summary, hosts: [] };
    });
  scanRawXml = (scanId: number) =>
    this.answer(`scanner_raw_xml ${scanId}`, () => this.rawXml.get(scanId) ?? '');
  deleteScan = (scanId: number) =>
    this.answer(`scanner_delete ${scanId}`, () => {
      this.scans = this.scans.filter((s) => s.id !== scanId);
    });

  listProfiles = () => this.answer('scanner_profiles_list', () => this.profiles);
  saveProfile = (draft: ProfileDraft) =>
    this.answer('scanner_profile_save', () => {
      const saved = profile(draft.id ?? `user:${this.profiles.length + 1}`, {
        name: draft.name,
        description: draft.description,
        options: draft.options,
      });
      this.profiles = [...this.profiles.filter((p) => p.id !== saved.id), saved];
      return saved;
    });
  deleteProfile = (id: string) =>
    this.answer(`scanner_profile_delete ${id}`, () => {
      this.profiles = this.profiles.filter((p) => p.id !== id);
    });
  exportProfiles = (ids: string[]) =>
    this.answer(`scanner_profile_export ${ids.join(',')}`, () => '/tmp/profiles.json');
  importProfiles = () => this.answer('scanner_profile_import', () => this.imports);
  nseCatalog = () => this.answer('scanner_nse_list', () => this.catalog);
  nseSource = (name: string) =>
    this.answer(`scanner_nse_source ${name}`, () => this.sources.get(name) ?? '');
  compareScans = (a: number, b: number) =>
    this.answer(`scanner_compare ${a} ${b}`, () => {
      if (!this.diff) throw new Error('no diff');
      return this.diff;
    });

  iperfStart = (config: SpeedTestConfig) =>
    this.answer('iperf_start', () => {
      const test = speedTest(this.speedTests.length + 100, {
        status: 'running',
        config,
        processId: 9,
        finishedAt: null,
      });
      this.speedTests = [test, ...this.speedTests];
      return test;
    });
  iperfStop = (id: number) => this.answer(`iperf_stop ${id}`, () => undefined);
  iperfList = (limit: number, offset: number) =>
    this.answer(`iperf_list ${limit} ${offset}`, () =>
      this.speedTests.slice(offset, offset + limit),
    );
  iperfDetail = (id: number) =>
    this.answer(`iperf_detail ${id}`, () => {
      const known = this.speedDetails.get(id);
      if (known) return known;
      return { summary: this.speedTests.find((t) => t.id === id) ?? speedTest(id), intervals: [] };
    });
  iperfDelete = (id: number) =>
    this.answer(`iperf_delete ${id}`, () => {
      this.speedTests = this.speedTests.filter((t) => t.id !== id);
    });
  iperfExport = (ids: number[], format: 'csv' | 'json') =>
    this.answer(`iperf_export ${ids.join(',')} ${format}`, () => `/tmp/tests.${format}`);
  iperfServerStart = (request: ServerRequest) =>
    this.answer('iperf_server_start', () => {
      this.serverInfo = {
        processId: 3,
        bindAddress: request.bindAddress,
        port: request.port,
        oneOff: request.oneOff,
        startedAt: 1,
      };
      return this.serverInfo;
    });
  iperfServerStop = () =>
    this.answer('iperf_server_stop', () => {
      this.serverInfo = null;
    });
  iperfServerStatus = () => this.answer('iperf_server_status', () => this.serverInfo);
  iperfProfiles = () => this.answer('iperf_profiles_list', () => this.speedProfiles);
  iperfProfileSave = (draft: SpeedTestProfileDraft) =>
    this.answer('iperf_profile_save', () => {
      const saved: SpeedTestProfile = {
        id: draft.id ?? this.speedProfiles.length + 1,
        name: draft.name,
        config: draft.config,
        createdAt: 0,
        updatedAt: 0,
      };
      this.speedProfiles = [...this.speedProfiles.filter((p) => p.id !== saved.id), saved];
      return saved;
    });
  iperfProfileDelete = (id: number) =>
    this.answer(`iperf_profile_delete ${id}`, () => {
      this.speedProfiles = this.speedProfiles.filter((p) => p.id !== id);
    });
  iperfSchedules = () => this.answer('iperf_schedules_list', () => this.schedules);
  iperfScheduleSave = (draft: ScheduleDraft) =>
    this.answer('iperf_schedule_save', () => {
      const saved: SpeedTestSchedule = {
        id: draft.id ?? this.schedules.length + 1,
        name: draft.name,
        profileId: draft.profileId,
        location: draft.location,
        intervalMins: draft.intervalMins,
        enabled: draft.enabled,
        nextRunAt: 1_700_000_600_000,
        lastRunAt: null,
        lastTestId: null,
        createdAt: 0,
      };
      this.schedules = [...this.schedules.filter((s) => s.id !== saved.id), saved];
      return saved;
    });
  iperfScheduleToggle = (id: number, enabled: boolean) =>
    this.answer(`iperf_schedule_toggle ${id} ${enabled}`, () => {
      this.schedules = this.schedules.map((s) => (s.id === id ? { ...s, enabled } : s));
      return this.schedules.find((s) => s.id === id)!;
    });
  iperfScheduleDelete = (id: number) =>
    this.answer(`iperf_schedule_delete ${id}`, () => {
      this.schedules = this.schedules.filter((s) => s.id !== id);
    });
  iperfSeriesList = () => this.answer('iperf_series_list', () => this.seriesList);
  iperfSeriesSave = (draft: SeriesDraft) =>
    this.answer('iperf_series_save', () => {
      const saved: SpeedTestSeries = {
        id: draft.id ?? this.seriesList.length + 1,
        name: draft.name,
        pauseSecs: draft.pauseSecs,
        items: draft.items,
        createdAt: 0,
      };
      this.seriesList = [...this.seriesList.filter((s) => s.id !== saved.id), saved];
      return saved;
    });
  iperfSeriesDelete = (id: number) =>
    this.answer(`iperf_series_delete ${id}`, () => {
      this.seriesList = this.seriesList.filter((s) => s.id !== id);
    });
  iperfSeriesRun = (id: number) =>
    this.answer(`iperf_series_run ${id}`, () => {
      const series = this.seriesList.find((s) => s.id === id);
      this.seriesRunning = {
        runId: `series-${id}`,
        seriesId: id,
        name: series?.name ?? '',
        step: 0,
        total: series?.items.length ?? 0,
        status: 'running',
        testIds: [],
        message: null,
      };
      return this.seriesRunning;
    });
  iperfSeriesStop = () => this.answer('iperf_series_stop', () => undefined);
  iperfSeriesStatus = () => this.answer('iperf_series_status', () => this.seriesRunning);
  iperfCompare = (a: number, b: number) =>
    this.answer(`iperf_compare ${a} ${b}`, () => {
      if (!this.comparison) throw new Error('no comparison');
      return this.comparison;
    });
  iperfLocationStats = (filter: SpeedTestFilter) =>
    this.answer(`iperf_location_stats ${JSON.stringify(filter)}`, () => this.locations);
  iperfHistory = (filter: SpeedTestFilter) =>
    this.answer(`iperf_history_series ${JSON.stringify(filter)}`, () => this.history);

  captureInterfaces = () => this.answer('capture_interfaces', () => this.captureIfaces);
  captureStart = (request: CaptureRequest) =>
    this.answer(`capture_start ${request.interface}`, () => {
      const c = captureSummary(this.captures.length + 50, {
        running: true,
        finishedAt: null,
        interfaceName: request.interface,
        captureFilter: request.captureFilter,
        processId: 11,
      });
      this.captures = [c, ...this.captures];
      return c;
    });
  captureStop = (id: number) => this.answer(`capture_stop ${id}`, () => undefined);
  captureOpenFile = () =>
    this.answer('capture_open_file', () => {
      const c = captureSummary(this.captures.length + 80, { isLive: false, ownedFile: false });
      this.captures = [c, ...this.captures];
      return c;
    });
  captureSaveAs = (id: number) => this.answer(`capture_save_as ${id}`, () => '/tmp/copy.pcapng');
  captureList = () => this.answer('capture_list', () => this.captures);
  captureDelete = (id: number, deleteFile: boolean) =>
    this.answer(`capture_delete ${id} ${deleteFile}`, () => {
      this.captures = this.captures.filter((c) => c.id !== id);
    });
  capturePackets = (
    id: number,
    offset: number,
    limit: number,
    sortBy: PacketSort,
    sortDir: SortDir,
  ) =>
    this.answer(`capture_packets ${id} ${offset} ${limit} ${sortBy} ${sortDir}`, () => {
      let rows = this.filterFrames
        ? this.packetRows.filter((r) => this.filterFrames!.includes(r.number))
        : [...this.packetRows];
      if (sortDir === 'desc') rows = rows.reverse();
      return {
        captureId: id,
        offset,
        total: rows.length,
        totalAll: this.packetRows.length,
        rows: rows.slice(offset, offset + limit),
        displayFilter: null,
        indexing: false,
        capped: false,
      };
    });
  captureAnnotate = (id: number, frame: number, marked: boolean, comment: string | null) =>
    this.answer(`capture_annotate ${id} ${frame} ${marked} ${comment}`, () => {
      this.packetRows = this.packetRows.map((r) =>
        r.number === frame ? { ...r, marked, comment } : r,
      );
    });
  captureExport = (id: number, format: CaptureExportFormat, scope: ExportScope, frames: number[]) =>
    this.answer(
      `capture_export ${id} ${format} ${scope} ${frames.join(',')}`,
      () => `/tmp/x.${format}`,
    );
  capturePacketDetail = (id: number, frame: number) =>
    this.answer(`capture_packet_detail ${id} ${frame}`, () => {
      const d = this.packetDetails.get(frame);
      if (!d) throw { code: 'not_found', message: 'kein Paket' };
      return d;
    });
  captureValidateFilter = (expression: string) =>
    this.answer(`capture_validate_filter ${expression}`, () =>
      this.validFilters.has(expression.trim())
        ? { valid: true, error: null }
        : { valid: false, error: `"${expression}" is neither a field nor a protocol name.` },
    );
  captureFilterFields = (prefix: string, limit: number) =>
    this.answer(`capture_filter_fields ${prefix}`, () =>
      this.filterFieldList.filter((f) => f.name.startsWith(prefix)).slice(0, limit),
    );
  captureApplyFilter = (id: number, expression: string) =>
    this.answer(`capture_apply_filter ${id} ${expression}`, () => {
      this.filterFrames = expression.trim()
        ? this.packetRows
            .filter((r) => r.protocol.toLowerCase() === expression.trim())
            .map((r) => r.number)
        : null;
      return {
        matched: this.filterFrames?.length ?? this.packetRows.length,
        total: this.packetRows.length,
      };
    });
  captureTcpStreams = (id: number) =>
    this.answer(`capture_tcp_streams ${id}`, () => this.tcpStreams);
  captureFollowTcpStream = (id: number, stream: number) =>
    this.answer(`capture_follow ${id} ${stream}`, () => {
      if (!this.followed) throw { code: 'not_found', message: 'kein Stream' };
      return this.followed;
    });
  captureTcpGraph = (id: number, stream: number) =>
    this.answer(
      `capture_tcp_graph ${id} ${stream}`,
      () => this.tcpGraph ?? { streamId: stream, points: [] },
    );
  captureProtocolHierarchy = (id: number, filter: string) =>
    this.answer(`capture_phs ${id} ${filter}`, () => this.hierarchy);
  captureEndpoints = (id: number, layer: StatsLayer, filter: string) =>
    this.answer(`capture_endpoints ${id} ${layer} ${filter}`, () => this.endpointRows);
  captureConversations = (id: number, layer: StatsLayer, filter: string) =>
    this.answer(`capture_conv ${id} ${layer} ${filter}`, () => this.conversationRows);
  captureIoGraph = (id: number, interval: number, filter: string) =>
    this.answer(`capture_io ${id} ${interval} ${filter}`, () => this.ioPoints);
  capturePacketLengths = (id: number, filter: string) =>
    this.answer(`capture_plen ${id} ${filter}`, () => this.lengths);
  captureExpertInfo = (id: number, filter: string) =>
    this.answer(`capture_expert ${id} ${filter}`, () => this.expert);
  captureTrafficSummary = (id: number) =>
    this.answer(`capture_traffic ${id}`, () => {
      if (!this.traffic) throw { code: 'not_found', message: 'nichts' };
      return this.traffic;
    });

  zabbixServers = () => this.answer('zabbix_servers_list', () => this.zServers);
  zabbixServerSave = (draft: ZabbixServerDraft, secret: string | null) =>
    this.answer(`zabbix_server_save ${draft.name}`, () => {
      const id = draft.id ?? this.zServers.length + 1;
      if (secret) this.zSecrets.set(id, secret);
      const saved = zabbixServer(id, {
        name: draft.name,
        url: draft.url,
        authMode: draft.authMode,
        username: draft.username,
        allowInsecureTls: draft.allowInsecureTls,
        enabled: draft.enabled,
        hasSecret: this.zSecrets.has(id),
        lastStatus: 'unknown',
      });
      this.zServers = [...this.zServers.filter((s) => s.id !== id), saved];
      return saved;
    });
  zabbixServerDelete = (id: number) =>
    this.answer(`zabbix_server_delete ${id}`, () => {
      this.zServers = this.zServers.filter((s) => s.id !== id);
      this.zSecrets.delete(id);
    });
  zabbixServerTest = (id: number) =>
    this.answer(`zabbix_server_test ${id}`, () => {
      this.zServers = this.zServers.map((s) => (s.id === id ? { ...s, lastStatus: 'online' } : s));
      return {
        serverId: id,
        ok: true,
        version: '7.0.5',
        error: null,
        checkedAt: 1,
        insecure: false,
      };
    });
  zabbixHosts = (serverId: number, groupId: string | null) =>
    this.answer(`zabbix_hosts ${serverId} ${groupId}`, () => this.zHosts);
  zabbixHostMetrics = (serverId: number, hostId: string) =>
    this.answer(`zabbix_host_metrics ${serverId} ${hostId}`, () => {
      if (!this.zMetrics) throw { code: 'not_found', message: 'keine' };
      return this.zMetrics;
    });
  zabbixDiscovery = (serverId: number) =>
    this.answer(`zabbix_discovery ${serverId}`, () => {
      if (!this.zDiscovery) throw { code: 'not_found', message: 'keine' };
      return this.zDiscovery;
    });
  zabbixDashboard = (serverId: number) =>
    this.answer(`zabbix_dashboard ${serverId}`, () => {
      if (!this.zDashboard) throw { code: 'network_error', message: 'weg' };
      return this.zDashboard;
    });
  zabbixMetricHistory = (serverId: number, query: MetricHistoryQuery) =>
    this.answer(
      `zabbix_history ${serverId} ${query.metric} ${query.range.kind}`,
      () => this.zSeries,
    );
  zabbixProblems = (serverId: number, filter: ProblemFilter) =>
    this.answer(`zabbix_problems ${serverId} ${filter.minSeverity}`, () => this.zProblems);
  zabbixProblemHistory = (serverId: number, range: TimeRange) =>
    this.answer(`zabbix_problem_history ${serverId} ${range.kind}`, () => this.zHistory);
  zabbixAcknowledge = (serverId: number, request: AcknowledgeRequest) =>
    this.answer(`zabbix_ack ${serverId} ${request.eventIds.join(',')} ${request.message}`, () => {
      this.zProblems = this.zProblems.map((p) =>
        request.eventIds.includes(p.eventId) ? { ...p, acknowledged: true } : p,
      );
      return this.zProblems.filter((p) => request.eventIds.includes(p.eventId));
    });
  zabbixIntegrations = (serverId: number) =>
    this.answer(`zabbix_integrations ${serverId}`, () => this.zIntegrations);

  topologyLoad = (query: TopologyQuery) =>
    this.answer('topology_load', () => {
      this.topologyQueries.push(query);
      return structuredClone(this.topology);
    });
  topologySavePositions = (positions: SavedPosition[]) =>
    this.answer('topology_save_positions', () => {
      this.savedPositions.push(...positions);
    });
  topologyResetPositions = () =>
    this.answer('topology_reset_positions', () => {
      this.savedPositions = [];
    });
  topologyEdgeAdd = (edge: ManualEdgeDraft) =>
    this.answer(`topology_edge_add ${edge.sourceKey} ${edge.targetKey}`, (): TopologyEdge => {
      const id = this.nextEdge++;
      const added: TopologyEdge = {
        id: `manual:${id}`,
        source: edge.sourceKey,
        target: edge.targetKey,
        evidence: 'manual',
        label: edge.label,
        details: ['Manuell angelegt'],
        manualId: id,
        notes: edge.notes,
      };
      this.topology.edges.push(added);
      return added;
    });
  topologyEdgeDelete = (id: number) =>
    this.answer(`topology_edge_delete ${id}`, () => {
      this.topology.edges = this.topology.edges.filter((e) => e.manualId !== id);
    });
  projectsList = () => this.answer('projects_list', () => structuredClone(this.projects));
  projectSave = (draft: ProjectDraft) =>
    this.answer(`project_save ${draft.name}`, () => {
      const id = draft.id ?? Math.max(...this.projects.map((p) => p.id)) + 1;
      const saved = project(id, draft.name.trim(), {
        description: draft.description,
        colorToken: draft.colorToken,
        zabbixServerIds: draft.zabbixServerIds,
        isDefault: id === 1,
      });
      this.projects = [...this.projects.filter((p) => p.id !== id), saved];
      return saved;
    });
  projectDelete = (id: number) =>
    this.answer(`project_delete ${id}`, () => {
      if (id === 1) throw { code: 'invalid_input', message: 'Standard bleibt' };
      this.projects = this.projects.filter((p) => p.id !== id);
      if (this.activeProject === id) this.activeProject = 1;
    });
  projectActivate = (id: number) =>
    this.answer(`project_activate ${id}`, () => {
      this.activeProject = this.projects.some((p) => p.id === id) ? id : 1;
      return this.activeProject;
    });
  dashboardSnapshot = (projectId: number) =>
    this.answer(`dashboard_snapshot ${projectId}`, () => ({
      ...structuredClone(this.snapshot),
      projectId,
    }));
  historyList = (filter: HistoryFilter) =>
    this.answer('history_list', () => {
      this.historyFilters.push(filter);
      return structuredClone(this.historyPage);
    });
  monitoringSnapshotCreate = (projectId: number, serverId: number) =>
    this.answer(
      `monitoring_snapshot_create ${projectId} ${serverId}`,
      (): MonitoringSnapshotSummary => ({
        id: 1,
        serverId,
        serverName: 'Lab',
        capturedAt: 1,
        totalHosts: 2,
        unavailableHosts: 0,
        activeProblems: 0,
      }),
    );
  monitoringSnapshotDelete = (id: number) =>
    this.answer(`monitoring_snapshot_delete ${id}`, () => undefined);
  networkEvolution = (projectId: number, fromMs: number | null, toMs: number | null) =>
    this.answer(`network_evolution ${projectId} ${fromMs} ${toMs}`, () =>
      structuredClone(this.evolution),
    );
  reportsList = (projectId: number) =>
    this.answer(`reports_list ${projectId}`, () => structuredClone(this.reports));
  reportCreate = (spec: ReportSpec, charts: ChartImage[]) =>
    this.answer(`report_create ${spec.format}`, (): ReportSummary | null => {
      if (this.cancelDialog) return null;
      this.created.push({ spec, charts });
      const r: ReportSummary = {
        id: this.reports.length + 1,
        projectId: spec.projectId,
        title: spec.title,
        reportType: 'combined',
        format: spec.format,
        filePath: `/tmp/${spec.title}.${spec.format}`,
        fileSize: 100,
        fileMissing: false,
        createdAt: 1,
      };
      this.reports = [r, ...this.reports];
      return r;
    });
  reportSpec = (id: number) =>
    this.answer(`report_spec ${id}`, () => {
      const c = this.created[id - 1];
      if (!c) throw { code: 'not_found', message: 'weg' };
      return structuredClone(c.spec);
    });
  reportDelete = (id: number) =>
    this.answer(`report_delete ${id}`, () => {
      this.reports = this.reports.filter((r) => r.id !== id);
    });
  reportReveal = (id: number) => this.answer(`report_reveal ${id}`, () => undefined);

  globalSearch = (query: string, projectId: number, limit: number) =>
    this.answer(`global_search ${projectId}`, () => {
      this.searches.push(query);
      return this.searchHits.slice(0, limit);
    });

  topologyNodeOverride = (nodeKey: string, value: NodeOverride) =>
    this.answer(`topology_node_override ${nodeKey}`, () => {
      this.overrides.push({ nodeKey, value });
    });

  onProcessState = (handler: (info: ProcessInfo) => void) => this.on(this.stateHandlers, handler);
  onToolInstall = (handler: (status: InstallStatus) => void) =>
    this.on(this.installHandlers, handler);
  onProcessOutput = (handler: (output: ProcessOutput) => void) =>
    this.on(this.outputHandlers, handler);
  onAppEvent = (handler: (event: AppEvent) => void) => this.on(this.eventHandlers, handler);
  onScannerUpdated = (handler: (scan: ScanSummary) => void) => this.on(this.scanHandlers, handler);
  onIperfInterval = (handler: (batch: IntervalBatch) => void) =>
    this.on(this.intervalHandlers, handler);
  onIperfState = (handler: (test: SpeedTestSummary) => void) =>
    this.on(this.iperfHandlers, handler);
  onIperfServer = (handler: (server: ServerInfo | null) => void) =>
    this.on(this.serverHandlers, handler);
  onIperfSchedules = (handler: (list: SpeedTestSchedule[]) => void) =>
    this.on(this.scheduleHandlers, handler);
  onIperfSeries = (handler: (run: SeriesRun) => void) => this.on(this.seriesHandlers, handler);
  onCaptureStats = (handler: (stats: CaptureStats) => void) =>
    this.on(this.captureStatsHandlers, handler);
  onCapturePackets = (handler: (added: PacketsAdded) => void) =>
    this.on(this.capturePacketHandlers, handler);
  onCaptureState = (handler: (capture: CaptureSummary) => void) =>
    this.on(this.captureStateHandlers, handler);

  private on<T>(set: Set<(value: T) => void>, handler: (value: T) => void): Promise<() => void> {
    set.add(handler);
    return Promise.resolve(() => set.delete(handler));
  }

  /** Sends `tools://install` (and keeps it as the current status). */
  emitInstall(status: InstallStatus): void {
    this.install = status;
    this.installHandlers.forEach((h) => h(status));
  }
  emitState(info: ProcessInfo): void {
    this.stateHandlers.forEach((h) => h(info));
  }
  emitOutput(output: ProcessOutput): void {
    this.outputHandlers.forEach((h) => h(output));
  }
  emitEvent(event: AppEvent): void {
    this.eventHandlers.forEach((h) => h(event));
  }
  emitScan(scan: ScanSummary): void {
    this.scanHandlers.forEach((h) => h(scan));
  }
  emitInterval(batch: IntervalBatch): void {
    this.intervalHandlers.forEach((h) => h(batch));
  }
  emitSpeedTest(test: SpeedTestSummary): void {
    this.iperfHandlers.forEach((h) => h(test));
  }
  emitServer(server: ServerInfo | null): void {
    this.serverHandlers.forEach((h) => h(server));
  }
  emitSeries(run: SeriesRun): void {
    this.seriesHandlers.forEach((h) => h(run));
  }
  emitCaptureStats(stats: CaptureStats): void {
    this.captureStatsHandlers.forEach((h) => h(stats));
  }
  emitCapturePackets(added: PacketsAdded): void {
    this.capturePacketHandlers.forEach((h) => h(added));
  }
  emitCaptureState(capture: CaptureSummary): void {
    this.captureStateHandlers.forEach((h) => h(capture));
  }
}
