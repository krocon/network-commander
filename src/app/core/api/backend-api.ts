import { Injectable } from '@angular/core';
import { call, hasBackend } from '../backend/call';
import { subscribe, Unsubscribe } from '../backend/events';
import {
  AppEvent,
  OutputSnapshot,
  ProcessInfo,
  ProcessOutput,
  SystemInfo,
  ToolId,
  ToolStatus,
} from '../models/models';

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

  abstract listProcesses(): Promise<ProcessInfo[]>;
  abstract stopProcess(id: number): Promise<void>;
  abstract restartProcess(id: number): Promise<ProcessInfo>;
  abstract processOutput(id: number): Promise<OutputSnapshot>;
  abstract clearFinishedProcesses(): Promise<ProcessInfo[]>;

  abstract loadSettings(): Promise<unknown>;
  abstract saveSettings(settings: object): Promise<void>;

  abstract listEvents(limit: number): Promise<AppEvent[]>;
  abstract markEventsRead(): Promise<number>;

  abstract onProcessState(handler: (info: ProcessInfo) => void): Promise<Unsubscribe>;
  abstract onProcessOutput(handler: (output: ProcessOutput) => void): Promise<Unsubscribe>;
  abstract onAppEvent(handler: (event: AppEvent) => void): Promise<Unsubscribe>;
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

  listProcesses = () => call<ProcessInfo[]>('process_list');
  stopProcess = (id: number) => call<void>('process_stop', { id });
  restartProcess = (id: number) => call<ProcessInfo>('process_restart', { id });
  processOutput = (id: number) => call<OutputSnapshot>('process_output', { id });
  clearFinishedProcesses = () => call<ProcessInfo[]>('process_clear_finished');

  loadSettings = () => call<unknown>('settings_load');
  saveSettings = (settings: object) => call<void>('settings_save', { settings });

  listEvents = (limit: number) => call<AppEvent[]>('events_list', { limit });
  markEventsRead = () => call<number>('events_mark_read');

  onProcessState = (handler: (info: ProcessInfo) => void) => subscribe('process://state', handler);
  onProcessOutput = (handler: (output: ProcessOutput) => void) =>
    subscribe('process://output', handler);
  onAppEvent = (handler: (event: AppEvent) => void) => subscribe('events://new', handler);
}
