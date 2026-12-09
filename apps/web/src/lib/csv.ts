import type { Channel } from '@appfuxion/shared';

/**
 * Client-side validation of a recipient CSV (FR-2). It mirrors the server's own rules so a
 * file the browser accepts is not refused after a 30-second upload: the same header, the
 * same per-channel contact requirement, and an IANA time zone when the optional column is
 * present. The file is read in chunks and never held in memory whole.
 */

export const CSV_COLUMNS = ['recipientId', 'email', 'phone'] as const;
export const OPTIONAL_CSV_COLUMNS = ['timezone'] as const;
export const PREVIEW_LIMIT = 5;
export const REJECTION_LIMIT = 20;
export const DEFAULT_CHUNK_SIZE = 256 * 1024;

const MAX_RECIPIENT_ID = 128;
const MAX_EMAIL = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const PHONE_SEPARATORS = /[\s\-().]/g;
const DIALABLE = /^\+?\d{8,15}$/;

export interface CsvRow {
  line: number;
  recipientId: string;
  email: string | null;
  phone: string | null;
  timezone: string | null;
}

export interface CsvRejection {
  line: number;
  field: string;
  reason: string;
}

export type CsvParseResult =
  | {
      ok: true;
      /** Rows the server will accept: header excluded, duplicates collapsed, invalid rows counted out. */
      rows: number;
      duplicates: number;
      rejected: number;
      preview: CsvRow[];
      rejections: CsvRejection[];
    }
  | { ok: false; reason: string };

export interface ParseRecipientCsvOptions {
  onProgress?: (bytesRead: number, totalBytes: number, rowsAccepted: number) => void;
  chunkSize?: number;
}

export async function parseRecipientCsv(
  file: File,
  channel: Channel,
  options: ParseRecipientCsvOptions = {},
): Promise<CsvParseResult> {
  const chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const totalBytes = file.size;

  let header: string[] | null = null;
  let lineNumber = 0;
  let rows = 0;
  let duplicates = 0;
  let rejected = 0;
  let carry = '';
  const seen = new Set<string>();
  const preview: CsvRow[] = [];
  const rejections: CsvRejection[] = [];

  const reject = (rejection: CsvRejection): void => {
    rejected += 1;
    if (rejections.length < REJECTION_LIMIT) {
      rejections.push(rejection);
    }
  };

  const readLine = (raw: string): CsvParseResult | null => {
    lineNumber += 1;
    const line = lineNumber === 1 ? raw.replace(/^\uFEFF/, '') : raw;

    if (line.trim().length === 0) {
      return null;
    }

    const fields = splitCsvLine(line);

    if (header === null) {
      const parsed = validateHeader(fields);

      if (typeof parsed === 'string') {
        return { ok: false, reason: `line 1: ${parsed}` };
      }

      header = parsed;
      return null;
    }

    if (fields.length > header.length) {
      reject({
        line: lineNumber,
        field: 'row',
        reason: `has ${fields.length} fields but the header declares ${header.length}`,
      });
      return null;
    }

    const record = Object.fromEntries(
      header.map((name, index) => [name, (fields[index] ?? '').trim()]),
    ) as Record<string, string>;

    const row = validateRow(record, channel, lineNumber);

    if ('field' in row) {
      reject(row);
      return null;
    }

    if (seen.has(row.recipientId)) {
      duplicates += 1;
      return null;
    }

    seen.add(row.recipientId);
    rows += 1;

    if (preview.length < PREVIEW_LIMIT) {
      preview.push(row);
    }

    return null;
  };

  let offset = 0;

  while (offset < totalBytes) {
    const buffer = await file.slice(offset, offset + chunkSize).arrayBuffer();
    offset += buffer.byteLength;
    carry += new TextDecoder().decode(buffer);

    const lines = carry.split(/\r?\n/);
    carry = lines.pop() ?? '';

    for (const line of lines) {
      const fatal = readLine(line);

      if (fatal !== null) {
        return fatal;
      }
    }

    options.onProgress?.(Math.min(offset, totalBytes), totalBytes, rows);
  }

  carry += new TextDecoder().decode();

  if (carry.trim().length > 0) {
    const fatal = readLine(carry);

    if (fatal !== null) {
      return fatal;
    }
  }

  options.onProgress?.(totalBytes, totalBytes, rows);

  if (header === null) {
    return { ok: false, reason: 'line 1: the file is empty; expected recipientId,email,phone' };
  }

  return { ok: true, rows, duplicates, rejected, preview, rejections };
}

function validateHeader(fields: string[]): string[] | string {
  const names = fields.map((name) => name.trim().toLowerCase());
  const allowed = [...CSV_COLUMNS, ...OPTIONAL_CSV_COLUMNS].map((name) => name.toLowerCase());
  const matches =
    names.length >= CSV_COLUMNS.length &&
    names.length <= allowed.length &&
    names.every((name, index) => allowed[index] === name);

  if (!matches) {
    return `header must be ${CSV_COLUMNS.join(',')} (optionally followed by ${OPTIONAL_CSV_COLUMNS.join(',')}), got ${fields.join(',') || '(nothing)'}`;
  }

  return [...CSV_COLUMNS, ...OPTIONAL_CSV_COLUMNS].slice(0, names.length);
}

function validateRow(
  record: Record<string, string>,
  channel: Channel,
  line: number,
): CsvRow | CsvRejection {
  const recipientId = record.recipientId ?? '';

  if (recipientId.length === 0) {
    return { line, field: 'recipientId', reason: 'is required' };
  }

  if (recipientId.length > MAX_RECIPIENT_ID) {
    return { line, field: 'recipientId', reason: `must be at most ${MAX_RECIPIENT_ID} characters` };
  }

  const email = emptyToNull(record.email);
  const phone = emptyToNull(record.phone);
  const timezone = emptyToNull(record.timezone);

  if (email !== null) {
    const normalized = email.toLowerCase();

    if (normalized.length > MAX_EMAIL || !EMAIL_PATTERN.test(normalized)) {
      return { line, field: 'email', reason: 'must be a valid email address' };
    }
  } else if (channel === 'EMAIL') {
    return { line, field: 'email', reason: 'is required for an EMAIL campaign' };
  }

  if (phone !== null) {
    if (!DIALABLE.test(normalizePhone(phone))) {
      return { line, field: 'phone', reason: 'must be a dialable phone number' };
    }
  } else if (channel === 'SMS') {
    return { line, field: 'phone', reason: 'is required for an SMS campaign' };
  }

  if (timezone !== null && !isTimezone(timezone)) {
    return {
      line,
      field: 'timezone',
      reason: 'must be an IANA time zone such as Asia/Kuala_Lumpur',
    };
  }

  return { line, recipientId, email, phone, timezone };
}

export function normalizePhone(value: string): string {
  const stripped = value.replace(PHONE_SEPARATORS, '');
  return stripped.startsWith('00') ? `+${stripped.slice(2)}` : stripped;
}

export function isTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** Splits on commas, honouring quoted fields and doubled quotes. Embedded newlines are not supported. */
export function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];

    if (quoted) {
      if (character === '"') {
        if (line[index + 1] === '"') {
          current += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        current += character;
      }
      continue;
    }

    if (character === '"') {
      quoted = true;
      continue;
    }

    if (character === ',') {
      fields.push(current);
      current = '';
      continue;
    }

    current += character;
  }

  fields.push(current);
  return fields;
}

function emptyToNull(value: string | undefined): string | null {
  const trimmed = (value ?? '').trim();
  return trimmed.length === 0 ? null : trimmed;
}
