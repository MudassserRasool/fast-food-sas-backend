import AdmZip from 'adm-zip';
import { IMPORT_COLUMNS, parseCsv, parsePrice, readZip } from './import-parser';

describe('import parsing', () => {
  it.each([
    ['Rs. 1,200.50', 120050],
    ['PKR 0.01', 1],
    ['100000', 10000000],
  ])('converts %s to minor units', (input, expected) => {
    expect(parsePrice(input)).toBe(expected);
  });
  it.each(['-1', '1.001', '1,20', '100000.01', 'NaN'])(
    'rejects price %s',
    (input) => {
      expect(() => parsePrice(input)).toThrow();
    },
  );
  it('parses template rows and flags duplicates', () => {
    const row = ',Burger,Description,350,Meals,20,false,,,,,';
    const rows = parseCsv(
      Buffer.from(IMPORT_COLUMNS.join(',') + '\n' + row + '\n' + row),
    );
    expect(rows[0].priceMinor).toBe(35000);
    expect(rows[1].errors).toContain('Duplicate product name in CSV');
  });
  it('rejects incorrect columns', () => {
    expect(() => parseCsv(Buffer.from('name,price\nBurger,20'))).toThrow();
  });
  it('rejects invalid UTF-8', () => {
    expect(() => parseCsv(Buffer.from([255, 255]))).toThrow();
  });
  it('reads named images from ZIP', () => {
    const zip = new AdmZip();
    zip.addFile('burger.png', Buffer.from('image'));
    expect(readZip(zip.toBuffer()).get('burger.png')).toEqual(
      Buffer.from('image'),
    );
  });
  it('rejects unsupported ZIP files', () => {
    const zip = new AdmZip();
    zip.addFile('script.exe', Buffer.from('file'));
    expect(() => readZip(zip.toBuffer())).toThrow();
  });
  it('rejects colliding image basenames', () => {
    const zip = new AdmZip();
    zip.addFile('first/burger.png', Buffer.from('one'));
    zip.addFile('second/burger.png', Buffer.from('two'));
    expect(() => readZip(zip.toBuffer())).toThrow('unique');
  });
  it('rejects an oversized decompressed image', () => {
    const zip = new AdmZip();
    zip.addFile('huge.png', Buffer.alloc(5 * 1024 * 1024 + 1));
    expect(() => readZip(zip.toBuffer())).toThrow('size');
  });
  it('reports invalid row values without dropping the row', () => {
    const row = ',,Description,-1,,bad,unknown,,,,,';
    const rows = parseCsv(Buffer.from(IMPORT_COLUMNS.join(',') + '\n' + row));
    expect(rows).toHaveLength(1);
    expect(rows[0].errors.length).toBeGreaterThanOrEqual(4);
  });
  it.each([
    '../escape.png',
    '/absolute.png',
    'C:/drive.png',
    'folder\\escape.png',
  ])('rejects unsafe ZIP path %s', (filename) => {
    const zip = new AdmZip();
    zip.addFile('safe.png', Buffer.from('image'));
    const entries = zip.getEntries();
    entries[0].entryName = filename;
    expect(() => readZip(zip.toBuffer())).toThrow();
  });
});
