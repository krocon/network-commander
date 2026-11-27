import { BackendApi } from '../app/core/api/backend-api';
import { AppError } from '../app/core/errors/app-error';
import {
  AppEvent,
  OutputSnapshot,
  ProcessInfo,
  ProcessOutput,
  SystemInfo,
  ToolId,
  ToolStatus,
} from '../app/core/models/models';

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

  private stateHandlers = new Set<(info: ProcessInfo) => void>();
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

  onProcessState = (handler: (info: ProcessInfo) => void) => this.on(this.stateHandlers, handler);
  onProcessOutput = (handler: (output: ProcessOutput) => void) =>
    this.on(this.outputHandlers, handler);
  onAppEvent = (handler: (event: AppEvent) => void) => this.on(this.eventHandlers, handler);

  private on<T>(set: Set<(value: T) => void>, handler: (value: T) => void): Promise<() => void> {
    set.add(handler);
    return Promise.resolve(() => set.delete(handler));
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
}
