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

// --- Tool installer (src-tauri/src/models/installer.rs) ---

export type PackageManagerId = 'homebrew' | 'winget' | 'apt' | 'dnf' | 'pacman' | 'zypper';

export interface PackageManagerInfo {
  id: PackageManagerId;
  name: string;
  executablePath: string;
  /** The program that asks for admin rights (`pkexec`), when one is used. */
  elevationTool: string | null;
}

/**
 * `direct`: the app runs the package manager; `elevated_prompt`: it does, and the OS asks for admin
 * rights (Polkit, UAC); `manual_terminal`: only shown, needs a terminal or a download.
 */
export type InstallEligibility = 'direct' | 'elevated_prompt' | 'manual_terminal';

export interface ToolInstallStep {
  tool: ToolId;
  toolName: string;
  /** Tools sharing a package are installed once. */
  packageId: string;
  /** For display and copying only; never executed. */
  displayCommand: string;
  eligibility: InstallEligibility;
  requiresAdmin: boolean;
  alreadyInstalled: boolean;
  /** Why the step is manual, or what to know before. */
  reason: string | null;
  /** What is left to do by hand afterwards (capture rights …). */
  postInstallNote: string | null;
}

export interface InstallPlan {
  /** `macos`, `windows`, `linux` or another system (then only `fallbackHint`). */
  os: string;
  manager: PackageManagerInfo | null;
  steps: ToolInstallStep[];
  /** Everything missing as terminal command(s); Windows: one line per package. */
  combinedCommand: string | null;
  /** The `manual_terminal` steps only. */
  manualCommand: string | null;
  /** When there is no package manager to use. */
  fallbackHint: string | null;
}

export type InstallRunState =
  'idle' | 'running' | 'completed' | 'partial_failure' | 'failed' | 'cancelled';

export type InstallStepState = 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped';

export interface InstallToolResult {
  tool: ToolId;
  packageId: string;
  state: InstallStepState;
  processId: number | null;
  exitCode: number | null;
  message: string | null;
}

/** The installer's state (event `tools://install`). */
export interface InstallStatus {
  /** `0` until the first run. */
  runId: number;
  state: InstallRunState;
  currentTool: ToolId | null;
  /** One per requested tool, in plan order. */
  results: InstallToolResult[];
  startedAt: number | null;
  endedAt: number | null;
  /** Cancelling was asked for, but the running step has admin rights and cannot be interrupted. */
  cancelPending: boolean;
  /** Detection after the run; empty before its end. */
  tools: ToolStatus[];
}
