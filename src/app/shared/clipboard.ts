import { BackendApi } from '../core/api/backend-api';

/**
 * Puts text into the clipboard: in the desktop app through Rust (works from the native menu too,
 * which brings no user gesture), in a plain browser with the web clipboard.
 */
export async function copyText(api: BackendApi, text: string): Promise<void> {
  if (api.available) return api.copyText(text);
  await navigator.clipboard.writeText(text);
}
