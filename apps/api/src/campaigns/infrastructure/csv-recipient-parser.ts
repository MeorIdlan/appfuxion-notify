import { Readable } from 'node:stream';

import type { Channel } from '@appfuxion/shared';
import { parse } from 'csv-parse';

import { DomainValidationError } from '../../shared/domain/errors.js';
import { RecipientRow, type RawRecipient } from '../domain/recipient-row.js';

export const CSV_COLUMNS = ['recipientId', 'email', 'phone'] as const;
export const DEFAULT_BATCH_SIZE = 500;

/** A problem in the uploaded file, located by 1-based line as the tenant sees it. */
export class CsvValidationError extends Error {
  constructor(
    readonly row: number,
    readonly field: string,
    readonly reason: string,
  ) {
    super(`line ${row}: ${field} ${reason}`);
    this.name = 'CsvValidationError';
  }
}

export interface ReadBatchesOptions {
  batchSize?: number;
}

interface CsvRecordInfo {
  lines: number;
}

/**
 * Turns the uploaded CSV into batches of validated recipients (FR-17).
 *
 * The stream is parsed row by row and never materialised: the caller receives one
 * batch at a time and only pulls the next when it is ready, so a 2M-row file costs the
 * parser one batch plus the stream's own high-water mark, no matter how large the file.
 * Duplicate `recipientId`s are collapsed within a batch; the database's unique
 * constraint covers the ones that land in different batches.
 */
export class CsvRecipientParser {
  async *readBatches(
    input: AsyncIterable<string | Uint8Array>,
    channel: Channel,
    options: ReadBatchesOptions = {},
  ): AsyncGenerator<RecipientRow[]> {
    const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    const csv = parse({
      bom: true,
      trim: true,
      skip_empty_lines: true,
      info: true,
      columns: (header: string[]) => validateHeader(header),
    });

    const source = Readable.from(input);
    source.on('error', (error: Error) => csv.destroy(error));
    source.pipe(csv);

    let batch: RecipientRow[] = [];
    let seen = new Set<string>();

    try {
      for await (const chunk of csv) {
        const { record, info } = chunk as { record: RawRecipient; info: CsvRecordInfo };
        const row = this.toRecipient(record, channel, info.lines);

        if (seen.has(row.recipientId)) {
          continue;
        }

        seen.add(row.recipientId);
        batch.push(row);

        if (batch.length >= batchSize) {
          yield batch;
          batch = [];
          seen = new Set<string>();
        }
      }
    } catch (error) {
      throw asCsvValidationError(error);
    }

    if (batch.length > 0) {
      yield batch;
    }
  }

  private toRecipient(record: RawRecipient, channel: Channel, line: number): RecipientRow {
    try {
      return RecipientRow.create(record, channel);
    } catch (error) {
      if (error instanceof DomainValidationError) {
        throw new CsvValidationError(line, error.field, error.reason);
      }
      throw error;
    }
  }
}

function validateHeader(header: string[]): string[] {
  const names = header.map((name) => name.trim().toLowerCase());
  const expected = CSV_COLUMNS.map((name) => name.toLowerCase());

  const matches =
    names.length === expected.length && expected.every((name, index) => names[index] === name);

  if (!matches) {
    throw new CsvValidationError(
      1,
      'header',
      `must be ${CSV_COLUMNS.join(',')} — got ${header.join(',') || '(nothing)'}`,
    );
  }

  return CSV_COLUMNS.slice();
}

function asCsvValidationError(error: unknown): Error {
  if (error instanceof CsvValidationError) {
    return error;
  }

  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    const lines = 'lines' in error && typeof error.lines === 'number' ? error.lines : 1;
    return new CsvValidationError(lines, 'row', error.message);
  }

  return error instanceof Error ? error : new Error(String(error));
}
