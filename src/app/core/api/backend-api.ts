import { Injectable } from '@angular/core';
import { call, hasBackend } from '../backend/call';
import { subscribe, Unsubscribe } from '../backend/events';
import {
  AppEvent,
  InstallPlan,
  InstallStatus,
  OutputSnapshot,
  ProcessInfo,
  ProcessOutput,
  SystemInfo,
  ToolId,
  ToolStatus,
} from '../models/models';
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
  FilterResult,
  FilterValidation,
  HierarchyNode,
  IoPoint,
  LengthBucket,
  PacketDetail,
  PacketPage,
  PacketSort,
  PacketsAdded,
  SortDir,
  StatsLayer,
  TcpConversationStats,
  TcpStreamContent,
  TcpStreamGraphData,
  TrafficSummary,
} from '../models/capture.models';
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
} from '../models/iperf.models';
import {
  AcknowledgeRequest,
  HostMetrics,
  MetricHistoryQuery,
  MetricSeries,
  ProblemFilter,
  TimeRange,
  ZabbixConnectionStatus,
  ZabbixDashboardSummary,
  ZabbixDiscovery,
  ZabbixHost,
  ZabbixIntegrations,
  ZabbixProblem,
  ZabbixServer,
  ZabbixServerDraft,
} from '../models/zabbix.models';
import {
  ManualEdgeDraft,
  NodeOverride,
  SavedPosition,
  TopologyEdge,
  TopologyGraph,
  TopologyQuery,
} from '../models/topology.models';
import {
  DashboardSnapshot,
  GlobalSearchHit,
  Project,
  ProjectDraft,
} from '../models/project.models';
import {
  ChartImage,
  HistoryFilter,
  HistoryPage,
  MonitoringSnapshotSummary,
  NetworkEvolution,
  ReportSpec,
  ReportSummary,
} from '../models/reports.models';
import {
  NseCatalog,
  ProfileDraft,
  ProfileImport,
  ScanDetail,
  ScanDiff,
  ScanProfile,
  ScanRequest,
  ScanSummary,
} from '../models/scanner.models';

/**
 * Everything the frontend asks of the Rust backend: commands (`src-tauri/src/commands/`) and events
 * (`src-tauri/src/lib.rs`). Components and stores use this class, never `invoke()`; tests provide
 * `FakeBackendApi`.
 */
@Injectable({ providedIn: 'root', useFactory: () => new TauriBackendApi() })
export abstract class BackendApi {
  /** `false` in a plain browser: every command then rejects with `backend_unavailable`. */
  abstract readonly available: boolean;

  abstract systemInfo(): Promise<SystemInfo>;
  abstract setWindowChrome(color: string, dark: boolean | null): Promise<void>;

  abstract detectTools(): Promise<ToolStatus[]>;
  abstract setToolPath(tool: ToolId, path: string | null): Promise<ToolStatus>;
  abstract pickToolPath(): Promise<string | null>;
  /** What installing `tools` (`undefined` = every missing tool) would run. */
  abstract getToolInstallPlan(tools?: ToolId[]): Promise<InstallPlan>;
  /** Starts an installation in the background (only with `confirmed: true`). */
  abstract startToolInstall(tools: ToolId[], confirmed: boolean): Promise<InstallStatus>;
  abstract stopToolInstall(): Promise<InstallStatus>;
  abstract getToolInstallStatus(): Promise<InstallStatus>;

  abstract listProcesses(): Promise<ProcessInfo[]>;
  abstract stopProcess(id: number): Promise<void>;
  abstract restartProcess(id: number): Promise<ProcessInfo>;
  abstract processOutput(id: number): Promise<OutputSnapshot>;
  abstract clearFinishedProcesses(): Promise<ProcessInfo[]>;

  abstract loadSettings(): Promise<unknown>;
  abstract saveSettings(settings: object): Promise<void>;

  abstract listEvents(limit: number): Promise<AppEvent[]>;
  abstract markEventsRead(): Promise<number>;

  /** Native "save as" dialog, then writes the text; `null` when cancelled. */
  abstract saveTextFile(defaultName: string, content: string): Promise<string | null>;

  abstract startScan(request: ScanRequest): Promise<ScanSummary>;
  abstract stopScan(scanId: number): Promise<void>;
  abstract listScans(limit: number, offset: number): Promise<ScanSummary[]>;
  abstract scanDetail(scanId: number): Promise<ScanDetail>;
  abstract scanRawXml(scanId: number): Promise<string>;
  abstract deleteScan(scanId: number): Promise<void>;
  abstract listProfiles(): Promise<ScanProfile[]>;
  abstract saveProfile(profile: ProfileDraft): Promise<ScanProfile>;
  abstract deleteProfile(id: string): Promise<void>;
  /** Save dialog in Rust; `null` when cancelled. */
  abstract exportProfiles(ids: string[]): Promise<string | null>;
  /** Open dialog in Rust; `null` when cancelled. */
  abstract importProfiles(): Promise<ProfileImport | null>;
  abstract nseCatalog(): Promise<NseCatalog>;
  abstract nseSource(name: string): Promise<string>;
  abstract compareScans(scanAId: number, scanBId: number): Promise<ScanDiff>;

  abstract iperfStart(config: SpeedTestConfig): Promise<SpeedTestSummary>;
  abstract iperfStop(testId: number): Promise<void>;
  abstract iperfList(limit: number, offset: number): Promise<SpeedTestSummary[]>;
  abstract iperfDetail(testId: number): Promise<SpeedTestDetail>;
  abstract iperfDelete(testId: number): Promise<void>;
  /** Save dialog in Rust; `null` when cancelled. */
  abstract iperfExport(testIds: number[], format: 'csv' | 'json'): Promise<string | null>;
  abstract iperfServerStart(request: ServerRequest): Promise<ServerInfo>;
  abstract iperfServerStop(): Promise<void>;
  abstract iperfServerStatus(): Promise<ServerInfo | null>;
  abstract iperfProfiles(): Promise<SpeedTestProfile[]>;
  abstract iperfProfileSave(profile: SpeedTestProfileDraft): Promise<SpeedTestProfile>;
  abstract iperfProfileDelete(id: number): Promise<void>;
  abstract iperfSchedules(): Promise<SpeedTestSchedule[]>;
  abstract iperfScheduleSave(schedule: ScheduleDraft): Promise<SpeedTestSchedule>;
  abstract iperfScheduleToggle(id: number, enabled: boolean): Promise<SpeedTestSchedule>;
  abstract iperfScheduleDelete(id: number): Promise<void>;
  abstract iperfSeriesList(): Promise<SpeedTestSeries[]>;
  abstract iperfSeriesSave(series: SeriesDraft): Promise<SpeedTestSeries>;
  abstract iperfSeriesDelete(id: number): Promise<void>;
  abstract iperfSeriesRun(id: number): Promise<SeriesRun>;
  abstract iperfSeriesStop(): Promise<void>;
  abstract iperfSeriesStatus(): Promise<SeriesRun | null>;
  abstract iperfCompare(testAId: number, testBId: number): Promise<SpeedTestComparison>;
  abstract iperfLocationStats(filter: SpeedTestFilter): Promise<LocationStats[]>;
  abstract iperfHistory(filter: SpeedTestFilter): Promise<PerformancePoint[]>;

  abstract captureInterfaces(): Promise<CaptureInterfacesResult>;
  abstract captureStart(request: CaptureRequest): Promise<CaptureSummary>;
  abstract captureStop(captureId: number): Promise<void>;
  /** Open dialog in Rust; `null` when cancelled. */
  abstract captureOpenFile(): Promise<CaptureSummary | null>;
  abstract captureSaveAs(captureId: number): Promise<string | null>;
  abstract captureList(): Promise<CaptureSummary[]>;
  abstract captureDelete(captureId: number, deleteFile: boolean): Promise<void>;
  abstract capturePackets(
    captureId: number,
    offset: number,
    limit: number,
    sortBy: PacketSort,
    sortDir: SortDir,
  ): Promise<PacketPage>;
  abstract captureAnnotate(
    captureId: number,
    frameNumber: number,
    marked: boolean,
    comment: string | null,
  ): Promise<void>;
  abstract captureExport(
    captureId: number,
    format: CaptureExportFormat,
    scope: ExportScope,
    frameNumbers: number[],
  ): Promise<string | null>;
  abstract capturePacketDetail(captureId: number, frameNumber: number): Promise<PacketDetail>;
  abstract captureValidateFilter(expression: string): Promise<FilterValidation>;
  abstract captureFilterFields(prefix: string, limit: number): Promise<FilterFieldSuggestion[]>;
  abstract captureApplyFilter(captureId: number, expression: string): Promise<FilterResult>;
  abstract captureTcpStreams(captureId: number): Promise<TcpConversationStats[]>;
  abstract captureFollowTcpStream(captureId: number, streamId: number): Promise<TcpStreamContent>;
  abstract captureTcpGraph(captureId: number, streamId: number): Promise<TcpStreamGraphData>;
  abstract captureProtocolHierarchy(captureId: number, filter: string): Promise<HierarchyNode[]>;
  abstract captureEndpoints(
    captureId: number,
    layer: StatsLayer,
    filter: string,
  ): Promise<EndpointRow[]>;
  abstract captureConversations(
    captureId: number,
    layer: StatsLayer,
    filter: string,
  ): Promise<ConversationRow[]>;
  abstract captureIoGraph(
    captureId: number,
    intervalSecs: number,
    filter: string,
  ): Promise<IoPoint[]>;
  abstract capturePacketLengths(captureId: number, filter: string): Promise<LengthBucket[]>;
  abstract captureExpertInfo(captureId: number, filter: string): Promise<ExpertEntry[]>;
  abstract captureTrafficSummary(captureId: number): Promise<TrafficSummary>;

  abstract zabbixServers(): Promise<ZabbixServer[]>;
  /** `secret` goes to the OS keychain; `null` keeps the stored one. */
  abstract zabbixServerSave(
    server: ZabbixServerDraft,
    secret: string | null,
  ): Promise<ZabbixServer>;
  abstract zabbixServerDelete(id: number): Promise<void>;
  abstract zabbixServerTest(id: number): Promise<ZabbixConnectionStatus>;
  abstract zabbixHosts(serverId: number, groupId: string | null): Promise<ZabbixHost[]>;
  abstract zabbixHostMetrics(serverId: number, hostId: string): Promise<HostMetrics>;
  abstract zabbixDiscovery(serverId: number): Promise<ZabbixDiscovery>;
  abstract zabbixDashboard(serverId: number): Promise<ZabbixDashboardSummary>;
  abstract zabbixMetricHistory(
    serverId: number,
    query: MetricHistoryQuery,
  ): Promise<MetricSeries[]>;
  abstract zabbixProblems(serverId: number, filter: ProblemFilter): Promise<ZabbixProblem[]>;
  abstract zabbixProblemHistory(
    serverId: number,
    range: TimeRange,
    hostId: string | null,
    minSeverity: number | null,
  ): Promise<ZabbixProblem[]>;
  abstract zabbixAcknowledge(
    serverId: number,
    request: AcknowledgeRequest,
  ): Promise<ZabbixProblem[]>;
  abstract zabbixIntegrations(serverId: number): Promise<ZabbixIntegrations>;

  abstract topologyLoad(query: TopologyQuery): Promise<TopologyGraph>;
  abstract topologySavePositions(positions: SavedPosition[]): Promise<void>;
  abstract topologyResetPositions(): Promise<void>;
  abstract topologyEdgeAdd(edge: ManualEdgeDraft): Promise<TopologyEdge>;
  abstract topologyEdgeDelete(id: number): Promise<void>;
  abstract topologyNodeOverride(nodeKey: string, value: NodeOverride): Promise<void>;

  abstract projectsList(): Promise<Project[]>;
  abstract projectSave(project: ProjectDraft): Promise<Project>;
  /** Deletes a project; its scans, tests and captures move to `Standard`. */
  abstract projectDelete(id: number): Promise<void>;
  /** Answers the id really active (an unknown one falls back to `Standard`). */
  abstract projectActivate(id: number): Promise<number>;
  abstract dashboardSnapshot(projectId: number): Promise<DashboardSnapshot>;

  abstract historyList(filter: HistoryFilter): Promise<HistoryPage>;
  abstract monitoringSnapshotCreate(
    projectId: number,
    serverId: number,
  ): Promise<MonitoringSnapshotSummary>;
  abstract monitoringSnapshotDelete(id: number): Promise<void>;
  abstract networkEvolution(
    projectId: number,
    fromMs: number | null,
    toMs: number | null,
  ): Promise<NetworkEvolution>;
  abstract reportsList(projectId: number): Promise<ReportSummary[]>;
  /** Native save dialog in Rust; `null` when cancelled. */
  abstract reportCreate(spec: ReportSpec, charts: ChartImage[]): Promise<ReportSummary | null>;
  abstract reportSpec(id: number): Promise<ReportSpec>;
  abstract reportDelete(id: number): Promise<void>;
  abstract reportReveal(id: number): Promise<void>;
  abstract globalSearch(
    query: string,
    projectId: number,
    limit: number,
  ): Promise<GlobalSearchHit[]>;

  abstract onProcessState(handler: (info: ProcessInfo) => void): Promise<Unsubscribe>;
  abstract onToolInstall(handler: (status: InstallStatus) => void): Promise<Unsubscribe>;
  abstract onProcessOutput(handler: (output: ProcessOutput) => void): Promise<Unsubscribe>;
  abstract onAppEvent(handler: (event: AppEvent) => void): Promise<Unsubscribe>;
  abstract onScannerUpdated(handler: (scan: ScanSummary) => void): Promise<Unsubscribe>;
  abstract onIperfInterval(handler: (batch: IntervalBatch) => void): Promise<Unsubscribe>;
  abstract onIperfState(handler: (test: SpeedTestSummary) => void): Promise<Unsubscribe>;
  abstract onIperfServer(handler: (server: ServerInfo | null) => void): Promise<Unsubscribe>;
  abstract onIperfSchedules(handler: (list: SpeedTestSchedule[]) => void): Promise<Unsubscribe>;
  abstract onIperfSeries(handler: (run: SeriesRun) => void): Promise<Unsubscribe>;
  abstract onCaptureStats(handler: (stats: CaptureStats) => void): Promise<Unsubscribe>;
  abstract onCapturePackets(handler: (added: PacketsAdded) => void): Promise<Unsubscribe>;
  abstract onCaptureState(handler: (capture: CaptureSummary) => void): Promise<Unsubscribe>;
}

export class TauriBackendApi extends BackendApi {
  readonly available = hasBackend();

  systemInfo = () => call<SystemInfo>('system_info');
  setWindowChrome = (color: string, dark: boolean | null) =>
    call<void>('set_window_chrome', { color, dark });

  detectTools = () => call<ToolStatus[]>('tools_detect');
  setToolPath = (tool: ToolId, path: string | null) =>
    call<ToolStatus>('tool_set_path', { tool, path });
  pickToolPath = () => call<string | null>('tool_pick_path');
  getToolInstallPlan = (tools?: ToolId[]) =>
    call<InstallPlan>('tools_install_plan', { tools: tools ?? null });
  startToolInstall = (tools: ToolId[], confirmed: boolean) =>
    call<InstallStatus>('tools_install_start', { tools, confirmed });
  stopToolInstall = () => call<InstallStatus>('tools_install_stop');
  getToolInstallStatus = () => call<InstallStatus>('tools_install_status');

  listProcesses = () => call<ProcessInfo[]>('process_list');
  stopProcess = (id: number) => call<void>('process_stop', { id });
  restartProcess = (id: number) => call<ProcessInfo>('process_restart', { id });
  processOutput = (id: number) => call<OutputSnapshot>('process_output', { id });
  clearFinishedProcesses = () => call<ProcessInfo[]>('process_clear_finished');

  loadSettings = () => call<unknown>('settings_load');
  saveSettings = (settings: object) => call<void>('settings_save', { settings });

  listEvents = (limit: number) => call<AppEvent[]>('events_list', { limit });
  markEventsRead = () => call<number>('events_mark_read');

  saveTextFile = (defaultName: string, content: string) =>
    call<string | null>('file_save_text', { defaultName, content });

  startScan = (request: ScanRequest) => call<ScanSummary>('scanner_start', { request });
  stopScan = (scanId: number) => call<void>('scanner_stop', { scanId });
  listScans = (limit: number, offset: number) =>
    call<ScanSummary[]>('scanner_list', { limit, offset });
  scanDetail = (scanId: number) => call<ScanDetail>('scanner_detail', { scanId });
  scanRawXml = (scanId: number) => call<string>('scanner_raw_xml', { scanId });
  deleteScan = (scanId: number) => call<void>('scanner_delete', { scanId });
  listProfiles = () => call<ScanProfile[]>('scanner_profiles_list');
  saveProfile = (profile: ProfileDraft) => call<ScanProfile>('scanner_profile_save', { profile });
  deleteProfile = (id: string) => call<void>('scanner_profile_delete', { id });
  exportProfiles = (ids: string[]) => call<string | null>('scanner_profile_export', { ids });
  importProfiles = () => call<ProfileImport | null>('scanner_profile_import');
  nseCatalog = () => call<NseCatalog>('scanner_nse_list');
  nseSource = (name: string) => call<string>('scanner_nse_source', { name });
  compareScans = (scanAId: number, scanBId: number) =>
    call<ScanDiff>('scanner_compare', { scanAId, scanBId });

  iperfStart = (config: SpeedTestConfig) => call<SpeedTestSummary>('iperf_start', { config });
  iperfStop = (testId: number) => call<void>('iperf_stop', { testId });
  iperfList = (limit: number, offset: number) =>
    call<SpeedTestSummary[]>('iperf_list', { limit, offset });
  iperfDetail = (testId: number) => call<SpeedTestDetail>('iperf_detail', { testId });
  iperfDelete = (testId: number) => call<void>('iperf_delete', { testId });
  iperfExport = (testIds: number[], format: 'csv' | 'json') =>
    call<string | null>('iperf_export', { testIds, format });
  iperfServerStart = (request: ServerRequest) =>
    call<ServerInfo>('iperf_server_start', { request });
  iperfServerStop = () => call<void>('iperf_server_stop');
  iperfServerStatus = () => call<ServerInfo | null>('iperf_server_status');
  iperfProfiles = () => call<SpeedTestProfile[]>('iperf_profiles_list');
  iperfProfileSave = (profile: SpeedTestProfileDraft) =>
    call<SpeedTestProfile>('iperf_profile_save', { profile });
  iperfProfileDelete = (id: number) => call<void>('iperf_profile_delete', { id });
  iperfSchedules = () => call<SpeedTestSchedule[]>('iperf_schedules_list');
  iperfScheduleSave = (schedule: ScheduleDraft) =>
    call<SpeedTestSchedule>('iperf_schedule_save', { schedule });
  iperfScheduleToggle = (id: number, enabled: boolean) =>
    call<SpeedTestSchedule>('iperf_schedule_toggle', { id, enabled });
  iperfScheduleDelete = (id: number) => call<void>('iperf_schedule_delete', { id });
  iperfSeriesList = () => call<SpeedTestSeries[]>('iperf_series_list');
  iperfSeriesSave = (series: SeriesDraft) => call<SpeedTestSeries>('iperf_series_save', { series });
  iperfSeriesDelete = (id: number) => call<void>('iperf_series_delete', { id });
  iperfSeriesRun = (id: number) => call<SeriesRun>('iperf_series_run', { id });
  iperfSeriesStop = () => call<void>('iperf_series_stop');
  iperfSeriesStatus = () => call<SeriesRun | null>('iperf_series_status');
  iperfCompare = (testAId: number, testBId: number) =>
    call<SpeedTestComparison>('iperf_compare', { testAId, testBId });
  iperfLocationStats = (filter: SpeedTestFilter) =>
    call<LocationStats[]>('iperf_location_stats', { filter });
  iperfHistory = (filter: SpeedTestFilter) =>
    call<PerformancePoint[]>('iperf_history_series', { filter });

  captureInterfaces = () => call<CaptureInterfacesResult>('capture_interfaces');
  captureStart = (request: CaptureRequest) => call<CaptureSummary>('capture_start', { request });
  captureStop = (captureId: number) => call<void>('capture_stop', { captureId });
  captureOpenFile = () => call<CaptureSummary | null>('capture_open_file');
  captureSaveAs = (captureId: number) => call<string | null>('capture_save_as', { captureId });
  captureList = () => call<CaptureSummary[]>('capture_list');
  captureDelete = (captureId: number, deleteFile: boolean) =>
    call<void>('capture_delete', { captureId, deleteFile });
  capturePackets = (
    captureId: number,
    offset: number,
    limit: number,
    sortBy: PacketSort,
    sortDir: SortDir,
  ) => call<PacketPage>('capture_packets', { captureId, offset, limit, sortBy, sortDir });
  captureAnnotate = (
    captureId: number,
    frameNumber: number,
    marked: boolean,
    comment: string | null,
  ) => call<void>('capture_annotate', { captureId, frameNumber, marked, comment });
  captureExport = (
    captureId: number,
    format: CaptureExportFormat,
    scope: ExportScope,
    frameNumbers: number[],
  ) => call<string | null>('capture_export', { captureId, format, scope, frameNumbers });
  capturePacketDetail = (captureId: number, frameNumber: number) =>
    call<PacketDetail>('capture_packet_detail', { captureId, frameNumber });
  captureValidateFilter = (expression: string) =>
    call<FilterValidation>('capture_validate_filter', { expression });
  captureFilterFields = (prefix: string, limit: number) =>
    call<FilterFieldSuggestion[]>('capture_filter_fields', { prefix, limit });
  captureApplyFilter = (captureId: number, expression: string) =>
    call<FilterResult>('capture_apply_filter', { captureId, expression });
  captureTcpStreams = (captureId: number) =>
    call<TcpConversationStats[]>('capture_tcp_streams', { captureId });
  captureFollowTcpStream = (captureId: number, streamId: number) =>
    call<TcpStreamContent>('capture_follow_tcp_stream', { captureId, streamId });
  captureTcpGraph = (captureId: number, streamId: number) =>
    call<TcpStreamGraphData>('capture_tcp_graph', { captureId, streamId });
  captureProtocolHierarchy = (captureId: number, displayFilter: string) =>
    call<HierarchyNode[]>('capture_protocol_hierarchy', { captureId, displayFilter });
  captureEndpoints = (captureId: number, layer: StatsLayer, displayFilter: string) =>
    call<EndpointRow[]>('capture_endpoints', { captureId, layer, displayFilter });
  captureConversations = (captureId: number, layer: StatsLayer, displayFilter: string) =>
    call<ConversationRow[]>('capture_conversations', { captureId, layer, displayFilter });
  captureIoGraph = (captureId: number, intervalSecs: number, displayFilter: string) =>
    call<IoPoint[]>('capture_io_graph', { captureId, intervalSecs, displayFilter });
  capturePacketLengths = (captureId: number, displayFilter: string) =>
    call<LengthBucket[]>('capture_packet_lengths', { captureId, displayFilter });
  captureExpertInfo = (captureId: number, displayFilter: string) =>
    call<ExpertEntry[]>('capture_expert_info', { captureId, displayFilter });
  captureTrafficSummary = (captureId: number) =>
    call<TrafficSummary>('capture_traffic_summary', { captureId });

  zabbixServers = () => call<ZabbixServer[]>('zabbix_servers_list');
  zabbixServerSave = (server: ZabbixServerDraft, secret: string | null) =>
    call<ZabbixServer>('zabbix_server_save', { server, secret });
  zabbixServerDelete = (id: number) => call<void>('zabbix_server_delete', { id });
  zabbixServerTest = (id: number) => call<ZabbixConnectionStatus>('zabbix_server_test', { id });
  zabbixHosts = (serverId: number, groupId: string | null) =>
    call<ZabbixHost[]>('zabbix_hosts', { serverId, groupId });
  zabbixHostMetrics = (serverId: number, hostId: string) =>
    call<HostMetrics>('zabbix_host_metrics', { serverId, hostId });
  zabbixDiscovery = (serverId: number) => call<ZabbixDiscovery>('zabbix_discovery', { serverId });
  zabbixDashboard = (serverId: number) =>
    call<ZabbixDashboardSummary>('zabbix_dashboard_summary', { serverId });
  zabbixMetricHistory = (serverId: number, query: MetricHistoryQuery) =>
    call<MetricSeries[]>('zabbix_metric_history', { serverId, query });
  zabbixProblems = (serverId: number, filter: ProblemFilter) =>
    call<ZabbixProblem[]>('zabbix_problems', { serverId, filter });
  zabbixProblemHistory = (
    serverId: number,
    range: TimeRange,
    hostId: string | null,
    minSeverity: number | null,
  ) => call<ZabbixProblem[]>('zabbix_problem_history', { serverId, range, hostId, minSeverity });
  zabbixAcknowledge = (serverId: number, request: AcknowledgeRequest) =>
    call<ZabbixProblem[]>('zabbix_acknowledge', { serverId, request });
  zabbixIntegrations = (serverId: number) =>
    call<ZabbixIntegrations>('zabbix_integrations', { serverId });

  topologyLoad = (query: TopologyQuery) => call<TopologyGraph>('topology_load', { query });
  topologySavePositions = (positions: SavedPosition[]) =>
    call<void>('topology_save_positions', { positions });
  topologyResetPositions = () => call<void>('topology_reset_positions');
  topologyEdgeAdd = (edge: ManualEdgeDraft) => call<TopologyEdge>('topology_edge_add', { edge });
  topologyEdgeDelete = (id: number) => call<void>('topology_edge_delete', { id });
  topologyNodeOverride = (nodeKey: string, value: NodeOverride) =>
    call<void>('topology_node_override', { nodeKey, value });

  projectsList = () => call<Project[]>('projects_list');
  projectSave = (project: ProjectDraft) => call<Project>('project_save', { project });
  projectDelete = (id: number) => call<void>('project_delete', { id });
  projectActivate = (id: number) => call<number>('project_activate', { id });
  dashboardSnapshot = (projectId: number) =>
    call<DashboardSnapshot>('dashboard_snapshot', { projectId });

  historyList = (filter: HistoryFilter) => call<HistoryPage>('history_list', { filter });
  monitoringSnapshotCreate = (projectId: number, serverId: number) =>
    call<MonitoringSnapshotSummary>('monitoring_snapshot_create', { projectId, serverId });
  monitoringSnapshotDelete = (id: number) => call<void>('monitoring_snapshot_delete', { id });
  networkEvolution = (projectId: number, fromMs: number | null, toMs: number | null) =>
    call<NetworkEvolution>('network_evolution', { projectId, fromMs, toMs });
  reportsList = (projectId: number) => call<ReportSummary[]>('reports_list', { projectId });
  reportCreate = (spec: ReportSpec, charts: ChartImage[]) =>
    call<ReportSummary | null>('report_create', { spec, charts });
  reportSpec = (id: number) => call<ReportSpec>('report_spec', { id });
  reportDelete = (id: number) => call<void>('report_delete', { id });
  reportReveal = (id: number) => call<void>('report_reveal', { id });
  globalSearch = (query: string, projectId: number, limit: number) =>
    call<GlobalSearchHit[]>('global_search', { query, projectId, limit });

  onProcessState = (handler: (info: ProcessInfo) => void) => subscribe('process://state', handler);
  onToolInstall = (handler: (status: InstallStatus) => void) =>
    subscribe('tools://install', handler);
  onProcessOutput = (handler: (output: ProcessOutput) => void) =>
    subscribe('process://output', handler);
  onAppEvent = (handler: (event: AppEvent) => void) => subscribe('events://new', handler);
  onScannerUpdated = (handler: (scan: ScanSummary) => void) =>
    subscribe('scanner://updated', handler);
  onIperfInterval = (handler: (batch: IntervalBatch) => void) =>
    subscribe('iperf://interval', handler);
  onIperfState = (handler: (test: SpeedTestSummary) => void) => subscribe('iperf://state', handler);
  onIperfServer = (handler: (server: ServerInfo | null) => void) =>
    subscribe('iperf://server', handler);
  onIperfSchedules = (handler: (list: SpeedTestSchedule[]) => void) =>
    subscribe('iperf://schedule', handler);
  onIperfSeries = (handler: (run: SeriesRun) => void) => subscribe('iperf://series', handler);
  onCaptureStats = (handler: (stats: CaptureStats) => void) =>
    subscribe('capture://stats', handler);
  onCapturePackets = (handler: (added: PacketsAdded) => void) =>
    subscribe('capture://packets-added', handler);
  onCaptureState = (handler: (capture: CaptureSummary) => void) =>
    subscribe('capture://state', handler);
}
