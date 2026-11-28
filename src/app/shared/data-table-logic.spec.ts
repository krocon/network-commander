import { describe, expect, it } from 'vitest';
import {
  cellText,
  csvField,
  exportFileName,
  filterRows,
  toCsv,
  toJson,
  toggleColumn,
  visibleColumns,
} from './data-table-logic';

interface Row {
  ip: string;
  name: string | null;
  ports: number[];
}

const columns = [
  { property: 'ip', label: 'IP Address' },
  { property: 'name', label: 'Hostname' },
  { property: 'ports', label: 'Ports' },
] as const;

const rows: Row[] = [
  { ip: '192.168.1.1', name: 'fritz.box', ports: [80, 443] },
  { ip: '192.168.1.20', name: null, ports: [] },
  { ip: '10.0.0.1', name: 'NAS', ports: [22] },
];

describe('data table logic', () => {
  it('turns cells into text', () => {
    expect(cellText(null)).toBe('');
    expect(cellText([1, 2])).toBe('1, 2');
    expect(cellText(3)).toBe('3');
  });

  it('hides columns but never all of them', () => {
    expect(visibleColumns(columns, new Set(['name'])).map((c) => c.property)).toEqual([
      'ip',
      'ports',
    ]);
    expect(visibleColumns(columns, new Set(['ip', 'name', 'ports'])).length).toBe(1);
    let hidden = toggleColumn(columns, new Set<string>(), 'ip');
    hidden = toggleColumn(columns, hidden, 'name');
    expect([...hidden]).toEqual(['ip', 'name']);
    expect([...toggleColumn(columns, hidden, 'ports')]).toEqual(['ip', 'name']);
    expect([...toggleColumn(columns, hidden, 'ip')]).toEqual(['name']);
  });

  it('filters by every word, in any visible column, ignoring case', () => {
    expect(filterRows(rows, columns, '').length).toBe(3);
    expect(filterRows(rows, columns, 'FRITZ').map((r) => r.ip)).toEqual(['192.168.1.1']);
    expect(filterRows(rows, columns, '192.168 443').map((r) => r.ip)).toEqual(['192.168.1.1']);
    expect(filterRows(rows, columns, '22').map((r) => r.ip)).toEqual(['10.0.0.1']);
    expect(filterRows(rows, [columns[0]], 'nas')).toEqual([]);
  });

  it('writes CSV that a spreadsheet will not run', () => {
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvField('-1')).toBe("'-1");
    expect(csvField('@cmd')).toBe("'@cmd");
    expect(toCsv(rows.slice(0, 2), columns)).toBe(
      'IP Address,Hostname,Ports\r\n192.168.1.1,fritz.box,"80, 443"\r\n192.168.1.20,,\r\n',
    );
  });

  it('writes JSON with the chosen columns only', () => {
    expect(JSON.parse(toJson(rows.slice(1, 2), [columns[0], columns[1]]))).toEqual([
      { ip: '192.168.1.20', name: null },
    ]);
  });

  it('names export files safely', () => {
    expect(exportFileName('Scan 192.168.1.0/24', 'csv', new Date('2026-11-28T10:05:00Z'))).toBe(
      'Scan-192-168-1-0-24-202611281005.csv',
    );
    expect(exportFileName('../../', 'json', new Date('2026-11-28T10:05:00Z'))).toBe(
      'export-202611281005.json',
    );
  });
});
