import { Injectable } from '@angular/core';
import { call, hasBackend } from '../backend/call';
import { subscribe, Unsubscribe } from '../backend/events';
import {
  LanInterface,
  LanScanOptions,
  LanScanState,
  PortScanSpec,
  PortScanState,
  SystemInfo,
} from '../models/models';

/** Event names; src-tauri mirrors them. */
export const EVENT_LAN_STATE = 'lan://state';
export const EVENT_PORT_SCAN = 'lan://ports';
/** An entry of the native menu was chosen; the payload is an action id. */
export const EVENT_MENU_ACTION = 'menu://action';

/**
 * Every command and event of the backend, typed. Components and stores use only this class, so
 * tests replace it with `FakeBackendApi` (src/testing).
 */
@Injectable({ providedIn: 'root', useFactory: () => new TauriBackendApi() })
export abstract class BackendApi {
  /** `false` in a plain browser: every command then rejects with `backend_unavailable`. */
  abstract readonly available: boolean;

  abstract systemInfo(): Promise<SystemInfo>;
  abstract setWindowChrome(color: string, dark: boolean | null): Promise<void>;
  /** The language of the messages of the backend (errors, hints). */
  abstract setLanguage(language: string): Promise<void>;

  abstract loadSettings(): Promise<unknown>;
  abstract saveSettings(settings: object): Promise<void>;

  /** Native "save as" dialog, Rust writes the file; `null` when cancelled. */
  abstract saveTextFile(defaultName: string, content: string): Promise<string | null>;
  /** Text into the clipboard of the system (Rust writes it). */
  abstract copyText(text: string): Promise<void>;
  /** Entries of the native menu that run an action. */
  abstract onMenuAction(handler: (id: string) => void): Promise<Unsubscribe>;

  abstract lanInterfaces(): Promise<LanInterface[]>;
  abstract lanScanStart(options: LanScanOptions): Promise<LanScanState>;
  abstract lanScanStop(): Promise<LanScanState>;
  abstract lanScanClear(): Promise<LanScanState>;
  abstract lanScanState(): Promise<LanScanState>;
  abstract onLanState(handler: (state: LanScanState) => void): Promise<Unsubscribe>;

  /** Port scan of one device of the list; a new one ends the one before. */
  abstract portScanStart(ip: string, spec: PortScanSpec): Promise<PortScanState>;
  abstract portScanStop(): Promise<PortScanState>;
  abstract portScanState(): Promise<PortScanState>;
  abstract onPortScan(handler: (state: PortScanState) => void): Promise<Unsubscribe>;
}

export class TauriBackendApi extends BackendApi {
  readonly available = hasBackend();

  systemInfo = () => call<SystemInfo>('system_info');
  setWindowChrome = (color: string, dark: boolean | null) =>
    call<void>('set_window_chrome', { color, dark });
  setLanguage = (language: string) => call<void>('set_language', { language });

  loadSettings = () => call<unknown>('settings_load');
  saveSettings = (settings: object) => call<void>('settings_save', { settings });

  saveTextFile = (defaultName: string, content: string) =>
    call<string | null>('file_save_text', { defaultName, content });
  copyText = (text: string) => call<void>('clipboard_write_text', { text });
  onMenuAction = (handler: (id: string) => void) => subscribe<string>(EVENT_MENU_ACTION, handler);

  lanInterfaces = () => call<LanInterface[]>('lan_interfaces');
  lanScanStart = (options: LanScanOptions) => call<LanScanState>('lan_scan_start', { options });
  lanScanStop = () => call<LanScanState>('lan_scan_stop');
  lanScanClear = () => call<LanScanState>('lan_scan_clear');
  lanScanState = () => call<LanScanState>('lan_scan_state');
  onLanState = (handler: (state: LanScanState) => void) =>
    subscribe<LanScanState>(EVENT_LAN_STATE, handler);

  portScanStart = (ip: string, spec: PortScanSpec) =>
    call<PortScanState>('lan_port_scan_start', { ip, spec });
  portScanStop = () => call<PortScanState>('lan_port_scan_stop');
  portScanState = () => call<PortScanState>('lan_port_scan_state');
  onPortScan = (handler: (state: PortScanState) => void) =>
    subscribe<PortScanState>(EVENT_PORT_SCAN, handler);
}
