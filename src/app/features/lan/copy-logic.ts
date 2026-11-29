import { DeviceColumn, DeviceRow, pingText } from './lan-logic';

/** The selected rows in the order they are shown; keys of rows not shown are left out. */
export function selectedRows(rows: readonly DeviceRow[], keys: readonly string[]): DeviceRow[] {
  const wanted = new Set(keys);
  return rows.filter((row) => wanted.has(row.key));
}

/** A value as one cell of tab-separated text: no tabs or line breaks inside. */
function cell(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[\t\r\n]+/g, ' ')
    .trim();
}

/**
 * The rows as tab-separated text (one line per device, no header), with the columns shown: pastes
 * into a spreadsheet as cells. Ping as shown, every IPv6 address of the device.
 */
export function rowsText(rows: readonly DeviceRow[], columns: readonly DeviceColumn[]): string {
  return rows
    .map((row) =>
      columns
        .map((column) => {
          switch (column.property) {
            case 'ping':
              return pingText(row.ping);
            case 'ipv6Local':
              return cell(row.device.ipv6Local.join(' '));
            case 'ipv6Global':
              return cell(row.device.ipv6Global.join(' '));
            default:
              return cell(row[column.property]);
          }
        })
        .join('\t'),
    )
    .join('\n');
}

/** The address of a device for the clipboard: IPv4, else its global, else its local IPv6. */
export function rowAddress(row: DeviceRow): string {
  return row.ipv4 || row.device.ipv6Global[0] || row.device.ipv6Local[0] || '';
}

/** One address per line, devices without one left out. */
export function addressesText(rows: readonly DeviceRow[]): string {
  return rows.map(rowAddress).filter(Boolean).join('\n');
}
