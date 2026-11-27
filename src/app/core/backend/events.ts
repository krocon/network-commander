import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export type Unsubscribe = () => void;

/**
 * The only place that calls `listen()`. Without a backend it resolves and never delivers, so
 * callers need no special case.
 */
export async function subscribe<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<Unsubscribe> {
  if (!isTauri()) return () => undefined;
  return listen<T>(event, (e) => handler(e.payload));
}
