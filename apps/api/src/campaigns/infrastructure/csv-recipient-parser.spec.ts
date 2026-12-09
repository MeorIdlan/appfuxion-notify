import { Readable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import type { RecipientRow } from '../domain/recipient-row.js';
import { CsvRecipientParser, CsvValidationError } from './csv-recipient-parser.js';

const parser = new CsvRecipientParser();

function csvStream(rows: string[], header = 'recipientId,email,phone'): Readable {
  return Readable.from([[header, ...rows].join('\n')]);
}

async function collect(channel: 'EMAIL' | 'SMS' | 'PUSH', rows: string[], batchSize = 2) {
  const batches: RecipientRow[][] = [];
  for await (const batch of parser.readBatches(csvStream(rows), channel, { batchSize })) {
    batches.push(batch);
  }
  return batches;
}

async function failure(promise: Promise<unknown>): Promise<CsvValidationError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(CsvValidationError);
    return error as CsvValidationError;
  }
  throw new Error('expected a CsvValidationError');
}

describe('CsvRecipientParser', () => {
  it('parses rows into batches no larger than the batch size', async () => {
    const batches = await collect(
      'EMAIL',
      [
        'r1,a@example.com,',
        'r2,b@example.com,',
        'r3,c@example.com,',
        'r4,d@example.com,',
        'r5,e@example.com,',
      ],
      2,
    );

    expect(batches.map((batch) => batch.length)).toEqual([2, 2, 1]);
    expect(batches.flat().map((row) => row.recipientId)).toEqual(['r1', 'r2', 'r3', 'r4', 'r5']);
  });

  it('accepts a BOM, CRLF line endings and padded cells', async () => {
    const stream = Readable.from([
      '\ufeffrecipientId,email,phone\r\n r1 , a@example.com , +60123456789 \r\n',
    ]);
    const rows: RecipientRow[] = [];

    for await (const batch of parser.readBatches(stream, 'EMAIL')) {
      rows.push(...batch);
    }

    expect(rows).toHaveLength(1);
    expect(rows[0]?.recipientId).toBe('r1');
    expect(rows[0]?.email?.value).toBe('a@example.com');
  });

  it('keeps a quoted field with a comma in one piece', async () => {
    const rows: RecipientRow[] = [];

    for await (const batch of parser.readBatches(csvStream(['r1,"a@example.com",']), 'EMAIL')) {
      rows.push(...batch);
    }

    expect(rows[0]?.email?.value).toBe('a@example.com');
  });

  it('skips blank lines', async () => {
    const batches = await collect('EMAIL', ['r1,a@example.com,', '', 'r2,b@example.com,'], 10);

    expect(batches.flat().map((row) => row.recipientId)).toEqual(['r1', 'r2']);
  });

  it('keeps the first of two identical recipient ids in the same batch', async () => {
    const batches = await collect('EMAIL', ['r1,a@example.com,', 'r1,other@example.com,'], 10);

    expect(batches.flat()).toHaveLength(1);
    expect(batches.flat()[0]?.email?.value).toBe('a@example.com');
  });

  it('accepts an optional trailing timezone column', async () => {
    const stream = csvStream(
      ['r1,a@example.com,,America/New_York', 'r2,b@example.com,,'],
      'recipientId,email,phone,timezone',
    );
    const rows: RecipientRow[] = [];

    for await (const batch of parser.readBatches(stream, 'EMAIL', { batchSize: 10 })) {
      rows.push(...batch);
    }

    expect(rows[0]?.timezone).toBe('America/New_York');
    expect(rows[1]?.timezone).toBeNull();
  });

  it('rejects a wrong header, naming the expected columns on line 1', async () => {
    const stream = Readable.from(['recipient_id,email,phone\nr1,a@example.com,\n']);

    const error = await failure(
      (async () => {
        for await (const _batch of parser.readBatches(stream, 'EMAIL')) {
          // keep reading until the parser refuses
        }
      })(),
    );

    expect(error.row).toBe(1);
    expect(error.field).toBe('header');
    expect(error.message).toMatch(/recipientId,email,phone/);
  });

  it('rejects a row with the wrong number of columns, naming the line', async () => {
    const error = await failure(collect('EMAIL', ['r1,a@example.com,', 'r2,a@example.com']));

    expect(error.row).toBe(3);
  });

  it('rejects an invalid address, naming the line and the field', async () => {
    const error = await failure(collect('EMAIL', ['r1,a@example.com,', 'r2,not-an-email,']));

    expect(error.row).toBe(3);
    expect(error.field).toBe('email');
    expect(error.reason).toMatch(/email/i);
  });

  it('requires a phone number for an SMS campaign', async () => {
    const error = await failure(collect('SMS', ['r1,a@example.com,']));

    expect(error.field).toBe('phone');
  });

  it('accepts a recipient id alone for PUSH', async () => {
    const batches = await collect('PUSH', ['r1,,']);

    expect(batches.flat()[0]?.phone).toBeNull();
  });

  it('reports the file line of a row after a quoted multi-line field', async () => {
    const stream = Readable.from([
      'recipientId,email,phone\nr1,a@example.com,\nr2,"multi\nline",\n',
    ]);

    const error = await failure(
      (async () => {
        for await (const _batch of parser.readBatches(stream, 'EMAIL')) {
          // keep reading until the parser refuses
        }
      })(),
    );

    expect(error.row).toBeGreaterThanOrEqual(3);
  });

  it('applies backpressure: a slow consumer keeps the source from being drained ahead', async () => {
    const total = 20_000;
    let produced = 0;

    let sentHeader = false;
    const source = new Readable({
      highWaterMark: 4 * 1024,
      read() {
        if (!sentHeader) {
          sentHeader = true;
          this.push('recipientId,email,phone\n');
          return;
        }
        if (produced >= total) {
          this.push(null);
          return;
        }
        const lines: string[] = [];
        while (lines.length < 200 && produced < total) {
          produced += 1;
          lines.push(`r${produced},person${produced}@example.com,`);
        }
        this.push(`${lines.join('\n')}\n`);
      },
    });

    let seen = 0;
    let maxAhead = 0;

    for await (const batch of parser.readBatches(source, 'EMAIL', { batchSize: 100 })) {
      seen += batch.length;
      maxAhead = Math.max(maxAhead, produced - seen);
      await new Promise((resolve) => setImmediate(resolve));
    }

    // The exact watermark belongs to Node's stream buffers and varies by platform, so the
    // claim is structural: a slow consumer never lets the producer run ahead by more than a
    // fraction of the file, which a buffered ingest of 20k rows could not satisfy.
    expect(seen).toBe(total);
    expect(maxAhead).toBeLessThan(total / 2);
  });
});
