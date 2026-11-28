import { BackendApi } from '../core/api/backend-api';

/**
 * Saves text as a file: in the desktop app through the native "save as" dialog (Rust writes it),
 * in a plain browser as a download. Resolves with where it went, `null` when cancelled.
 */
export async function saveText(
  api: BackendApi,
  name: string,
  content: string,
  type = 'text/plain',
): Promise<string | null> {
  if (api.available) return api.saveTextFile(name, content);
  const url = URL.createObjectURL(new Blob([content], { type }));
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return name;
}
