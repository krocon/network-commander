/** Route and query of a recent analysis or search hit. */
export function analysisLink(
  kind: string,
  id: number,
  subId: string | null = null,
): { path: string; query: Record<string, string | number> } {
  switch (kind) {
    case 'scan':
      return { path: '/network-scanner', query: { scan: id } };
    case 'device':
    case 'service':
      return { path: '/network-scanner', query: subId ? { scan: id, host: subId } : { scan: id } };
    case 'capture':
      return { path: '/packet-analyzer', query: { capture: id } };
    case 'speedTest':
      return { path: '/speed-test', query: { test: id } };
    case 'zabbixHost':
      return { path: '/monitoring', query: subId ? { server: id, host: subId } : { server: id } };
    default:
      return { path: '/', query: {} };
  }
}
