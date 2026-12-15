import { BadRequestException } from '@nestjs/common';
import { parse } from 'csv-parse/sync';
import AdmZip from 'adm-zip';
import { posix } from 'node:path';

export const IMPORT_COLUMNS = [
  'product_id',
  'name',
  'description',
  'price',
  'category',
  'prep_time_minutes',
  'is_out_of_stock',
  'image_1',
  'image_2',
  'image_3',
  'image_4',
  'image_5',
];

export interface ImportRow {
  row: number;
  productId?: string;
  name: string;
  description: string;
  priceMinor: number;
  category: string;
  prepTimeMinutes: number;
  isOutOfStock: boolean;
  images: string[];
  errors: string[];
  warnings: string[];
}

export function parsePrice(input: string): number {
  const value = input.trim().replace(/^(?:PKR|Rs\.?|₨)\s*/i, '');
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(value)) {
    throw new BadRequestException(
      'Price must be a nonnegative amount with at most two decimals',
    );
  }
  const [whole, fraction = ''] = value.replace(/,/g, '').split('.');
  const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (minor > 10000000n)
    throw new BadRequestException('Price exceeds 100,000 PKR');
  return Number(minor);
}

export function parseCsv(bytes: Buffer): ImportRow[] {
  if (!bytes.length || bytes.length > 2 * 1024 * 1024)
    throw new BadRequestException('CSV must be between 1 byte and 2 MB');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new BadRequestException('CSV must use UTF-8 encoding');
  }
  let records: Record<string, string>[];
  try {
    records = parse<Record<string, string>>(text, {
      bom: true,
      skip_empty_lines: true,
      trim: true,
      max_record_size: 20000,
      columns: (header: string[]) => {
        if (
          header.length !== IMPORT_COLUMNS.length ||
          header.some((column, index) => column !== IMPORT_COLUMNS[index])
        ) {
          throw new Error('CSV columns must match the template');
        }
        return header;
      },
    });
  } catch {
    throw new BadRequestException(
      'Invalid CSV. Use the supplied template columns',
    );
  }
  if (records.length > 1000)
    throw new BadRequestException('Import at most 1000 products per batch');
  const names = new Set<string>();
  return records.map((record, index) => {
    const errors: string[] = [];
    let priceMinor = 0;
    try {
      priceMinor = parsePrice(record.price);
    } catch {
      errors.push('Invalid price');
    }
    const prep = Number(record.prep_time_minutes);
    if (
      !/^\d+$/.test(record.prep_time_minutes) ||
      !Number.isInteger(prep) ||
      prep > 1440
    )
      errors.push('Invalid preparation time');
    if (!record.name || record.name.length > 200)
      errors.push('Name must contain 1 to 200 characters');
    if (!record.category || record.category.length > 200)
      errors.push('Category must contain 1 to 200 characters');
    if (record.description.length > 5000)
      errors.push('Description exceeds 5000 characters');
    if (!['true', 'false'].includes(record.is_out_of_stock.toLowerCase()))
      errors.push('Stock flag must be true or false');
    if (
      record.product_id &&
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
        record.product_id,
      )
    )
      errors.push('Invalid product ID');
    const key = record.name.toLocaleLowerCase('en');
    if (names.has(key)) errors.push('Duplicate product name in CSV');
    names.add(key);
    return {
      row: index + 2,
      productId: record.product_id || undefined,
      name: record.name,
      description: record.description,
      priceMinor,
      category: record.category,
      prepTimeMinutes: prep,
      isOutOfStock: record.is_out_of_stock.toLowerCase() === 'true',
      images: [1, 2, 3, 4, 5]
        .map((number) => record['image_' + number])
        .filter(Boolean),
      errors,
      warnings: [],
    };
  });
}

export function readZip(bytes: Buffer): Map<string, Buffer> {
  if (bytes.length > 10 * 1024 * 1024)
    throw new BadRequestException('ZIP exceeds 10 MB');
  const images = new Map<string, Buffer>();
  let entries: ReturnType<AdmZip['getEntries']>;
  try {
    entries = new AdmZip(bytes).getEntries();
  } catch {
    throw new BadRequestException('Invalid ZIP archive');
  }
  let total = 0;
  if (entries.length > 5000)
    throw new BadRequestException('ZIP contains too many entries');
  for (const entry of entries) {
    const name = entry.entryName;
    if (
      name.includes('\\') ||
      name.startsWith('/') ||
      name.includes('\0') ||
      name.split('/').includes('..') ||
      /^[a-z]:/i.test(name)
    ) {
      throw new BadRequestException('Unsafe ZIP filename');
    }
    if (entry.isDirectory) continue;
    if (!/\.(png|jpe?g)$/i.test(name))
      throw new BadRequestException('ZIP may contain only PNG and JPEG images');
    total += entry.header.size;
    if (entry.header.size > 5 * 1024 * 1024 || total > 50 * 1024 * 1024)
      throw new BadRequestException('ZIP decompressed size exceeds limits');
    const filename = posix.basename(name);
    if (images.has(filename))
      throw new BadRequestException('ZIP image filenames must be unique');
    let data: Buffer;
    try {
      data = entry.getData();
    } catch {
      throw new BadRequestException('Corrupt ZIP entry');
    }
    if (data.length !== entry.header.size)
      throw new BadRequestException('ZIP size mismatch');
    images.set(filename, data);
  }
  return images;
}
