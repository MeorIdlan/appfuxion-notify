import type { Readable } from 'node:stream';

import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import Busboy from 'busboy';
import type { Request } from 'express';

export const REQUIRED_FIELDS = ['name', 'channel', 'template'] as const;
export const DEFAULT_MAX_CSV_BYTES = 256 * 1024 * 1024;

export interface CampaignUpload {
  fields: Record<string, string>;
  csv: AsyncIterable<Uint8Array>;
}

export function maxCsvBytes(): number {
  const configured = Number(process.env.CAMPAIGN_CSV_MAX_BYTES);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_MAX_CSV_BYTES;
}

/**
 * Reads the multipart body straight off the request. The CSV is handed back as an async
 * iterable, so the parser decides how fast the upload is consumed and the file is never
 * buffered in memory or written to disk (FR-17).
 *
 * Metadata must arrive before the file part, which every browser form and HTTP client
 * does; a file-first body is refused by name rather than failing halfway through.
 */
export async function readCampaignUpload(
  request: Request,
  limitBytes: number = maxCsvBytes(),
): Promise<CampaignUpload> {
  return new Promise<CampaignUpload>((resolve, reject) => {
    const fields: Record<string, string> = {};
    const parser = Busboy({
      headers: request.headers,
      limits: { fileSize: limitBytes, files: 1, fields: 12 },
    });

    let settled = false;

    const fail = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      request.unpipe(parser);
      parser.removeAllListeners();
      request.resume();
      reject(error);
    };

    parser.on('field', (name, value) => {
      fields[name.trim()] = value.trim();
    });

    parser.on('file', (fieldName, stream: Readable & { truncated?: boolean }) => {
      if (fieldName !== 'file') {
        stream.resume();
        fail(
          new BadRequestException(`unexpected file part "${fieldName}"; the CSV must be "file"`),
        );
        return;
      }

      const missing = REQUIRED_FIELDS.filter((field) => !fields[field]);

      if (missing.length > 0) {
        stream.resume();
        fail(
          new BadRequestException(
            `send ${missing.join(', ')} before the file part: metadata fields must precede the file`,
          ),
        );
        return;
      }

      let truncated = false;
      stream.on('limit', () => {
        truncated = true;
      });

      settled = true;
      resolve({ fields, csv: toCsv(stream, () => truncated, limitBytes) });
    });

    parser.on('error', (error: Error) => {
      fail(new BadRequestException(`could not read the upload: ${error.message}`));
    });

    parser.on('close', () => {
      if (!settled) {
        fail(new BadRequestException('a CSV file part named "file" is required'));
      }
    });

    request.on('error', (error: Error) => fail(error));
    request.pipe(parser);
  });
}

async function* toCsv(
  stream: Readable,
  wasTruncated: () => boolean,
  limitBytes: number,
): AsyncIterable<Uint8Array> {
  for await (const chunk of stream) {
    yield chunk as Uint8Array;
  }

  if (wasTruncated()) {
    throw new PayloadTooLargeException(`CSV must be at most ${limitBytes} bytes`);
  }
}
