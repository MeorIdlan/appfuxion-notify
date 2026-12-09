import { describe, expect, it, vi } from 'vitest';

import { parseRecipientCsv } from './csv';

function fileOf(content: string, name = 'recipients.csv'): File {
  return new File([content], name, { type: 'text/csv' });
}

const EMAIL_HEADER = 'recipientId,email,phone\n';
const SMS_HEADER = 'recipientId,email,phone\n';

describe('parseRecipientCsv', () => {
  it('accepts a valid EMAIL file and previews the first rows', async () => {
    const csv =
      EMAIL_HEADER +
      [
        'rcp_1,ada@northwind.test,+65 9123 4471',
        'rcp_2,grace@northwind.test,+65 8840 2210',
        'rcp_3,linus@northwind.test,',
      ].join('\n');

    const result = await parseRecipientCsv(fileOf(csv), 'EMAIL');

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rows).toBe(3);
    expect(result.rejected).toBe(0);
    expect(result.preview).toHaveLength(3);
    expect(result.preview[0]).toMatchObject({
      recipientId: 'rcp_1',
      email: 'ada@northwind.test',
      phone: '+65 9123 4471',
    });
  });

  it('refuses a header the API would refuse, naming the line', async () => {
    const result = await parseRecipientCsv(fileOf('id,mail,phone\nrcp_1,a@b.test,\n'), 'EMAIL');

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toMatch(/line 1/);
    expect(result.reason).toMatch(/recipientId,email,phone/);
  });

  it('requires an email for an EMAIL campaign and reports the line', async () => {
    const csv = EMAIL_HEADER + 'rcp_1,ada@northwind.test,\nrcp_2,,+65 9123 4471\n';

    const result = await parseRecipientCsv(fileOf(csv), 'EMAIL');

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rows).toBe(1);
    expect(result.rejected).toBe(1);
    expect(result.rejections[0]).toMatchObject({ line: 3, field: 'email' });
  });

  it('requires a dialable phone for an SMS campaign', async () => {
    const csv = SMS_HEADER + 'rcp_1,ada@northwind.test,12345\n';

    const result = await parseRecipientCsv(fileOf(csv), 'SMS');

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rejected).toBe(1);
    expect(result.rejections[0]).toMatchObject({ field: 'phone' });
  });

  it('accepts a PUSH row with only a recipient id', async () => {
    const result = await parseRecipientCsv(fileOf('recipientId,email,phone\nrcp_1,,\n'), 'PUSH');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toBe(1);
    expect(result.rejected).toBe(0);
  });

  it('refuses an unknown timezone in the optional column', async () => {
    const csv = 'recipientId,email,phone,timezone\nrcp_1,ada@northwind.test,,Mars/Olympus\n';

    const result = await parseRecipientCsv(fileOf(csv), 'EMAIL');

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rejected).toBe(1);
    expect(result.rejections[0]).toMatchObject({ field: 'timezone' });
  });

  it('collapses a duplicate recipient id instead of failing the row', async () => {
    const csv =
      EMAIL_HEADER +
      'rcp_1,ada@northwind.test,\nrcp_1,ada@northwind.test,\nrcp_2,grace@northwind.test,\n';

    const result = await parseRecipientCsv(fileOf(csv), 'EMAIL');

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rows).toBe(2);
    expect(result.duplicates).toBe(1);
  });

  it('reads a BOM and CRLF line endings without rejecting the header', async () => {
    const csv = `\uFEFFrecipientId,email,phone\r\nrcp_1,ada@northwind.test,\r\n`;

    const result = await parseRecipientCsv(fileOf(csv), 'EMAIL');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.rows).toBe(1);
  });

  it('reports progress as it reads', async () => {
    const rows = Array.from(
      { length: 40 },
      (_, index) => `rcp_${index},person${index}@northwind.test,`,
    ).join('\n');
    const csv = EMAIL_HEADER + rows;
    const onProgress = vi.fn();

    await parseRecipientCsv(fileOf(csv), 'EMAIL', { onProgress, chunkSize: 64 });

    expect(onProgress).toHaveBeenCalled();
    const [read, total] = onProgress.mock.calls.at(-1) as [number, number];
    expect(read).toBe(total);
    expect(total).toBeGreaterThan(0);
  });

  it('caps the preview and the rejection list', async () => {
    const badRows = Array.from({ length: 30 }, (_, index) => `rcp_${index},not-an-email,`);
    const csv = EMAIL_HEADER + badRows.join('\n');

    const result = await parseRecipientCsv(fileOf(csv), 'EMAIL');

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.rejected).toBe(30);
    expect(result.rejections).toHaveLength(20);
  });
});
