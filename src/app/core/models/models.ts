/** DTOs of the backend. Mirrors src-tauri/src/models.rs. */

export type ToolId = 'tshark' | 'wireshark' | 'nmap' | 'iperf3';

export interface ToolStatus {
  id: ToolId;
  name: string;
  available: boolean;
  /** The executable that is used: the configured one or the one found. */
  executablePath: string | null;
  /** The path the user configured; `null` = search automatically. */
  customPath: string | null;
  version: string | null;
  /** Why the tool is not available although something was found or configured. */
  error: string | null;
  checkedAt: number;
}

export type ProcessState = 'running' | 'exited' | 'stopped' | 'failed';

/** How far a running process is, as far as its tool tells. */
export interface ProcessProgress {
  /** 0–100; `null` when the tool reports only a stage. */
  percent: number | null;
  message: string | null;
  etaSecs: number | null;
}

export interface ProcessInfo {
  id: number;
  tool: string;
  label: string;
  /** For display only. */
  commandLine: string;
  pid: number | null;
  state: ProcessState;
  exitCode: number | null;
  startedAt: number;
  endedAt: number | null;
  error: string | null;
  progress: ProcessProgress | null;
}

export interface OutputLine {
  stream: 'stdout' | 'stderr';
  text: string;
}

export interface ProcessOutput {
  id: number;
  lines: OutputLine[];
}

export interface OutputSnapshot extends ProcessOutput {
  /** Older lines that are no longer kept. */
  dropped: number;
}

export type Severity = 'info' | 'success' | 'warning' | 'error';

export interface AppEvent {
  id: number;
  kind: string;
  severity: Severity;
  title: string;
  detail: string | null;
  source: string;
  createdAt: number;
  read: boolean;
}

export interface SystemInfo {
  appVersion: string;
  os: string;
  arch: string;
  dataDir: string;
  databasePath: string;
}
