import { useId, useRef, useState, type ChangeEvent, type DragEvent } from 'react';

import { Icon } from '@/components/Icon';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { CsvFieldState } from '@/hooks/useRecipientCsv';
import { PREVIEW_LIMIT, REJECTION_LIMIT } from '@/lib/csv';

export const CSV_ACCEPT = '.csv,text/csv';

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function plural(count: number, word: string): string {
  return `${count.toLocaleString('en-US')} ${word}${count === 1 ? '' : 's'}`;
}

export function CsvField({
  state,
  onSelect,
  disabled,
}: {
  state: CsvFieldState;
  onSelect: (file: File | null) => void;
  disabled?: boolean;
}) {
  const inputId = useId();
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const takeFile = (event: ChangeEvent<HTMLInputElement>) => {
    onSelect(event.target.files?.[0] ?? null);
    event.target.value = '';
  };

  const takeDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const dropped = event.dataTransfer.files?.[0];

    if (dropped !== undefined) {
      onSelect(dropped);
    }
  };

  const { file, parsing, progress, result } = state;
  const percent =
    progress === null || progress.total === 0
      ? 0
      : Math.min(100, Math.round((progress.read / progress.total) * 100));

  return (
    <div className="flex flex-col gap-3">
      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={CSV_ACCEPT}
        className="sr-only"
        disabled={disabled}
        onChange={takeFile}
      />

      {file === null ? (
        <div
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => {
            setDragging(false);
          }}
          onDrop={takeDrop}
          className={`flex flex-col items-start gap-2 rounded-lg border border-dashed p-4 transition-colors ${
            dragging ? 'border-accent bg-accent-surface' : 'border-border-strong bg-surface-sunken'
          }`}
        >
          <p className="text-body-strong text-ink">Recipients CSV</p>
          <p className="text-caption text-ink-muted">
            <code className="font-mono">recipientId,email,phone</code>, optionally followed by{' '}
            <code className="font-mono">timezone</code>. Drop the file here or choose it.
          </p>
          <Button type="button" variant="outline" disabled={disabled} asChild>
            <label htmlFor={inputId} className="cursor-pointer">
              <Icon name="upload" size="sm" />
              Choose a CSV
            </label>
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2.5">
              <Icon name="file-text" className="mt-0.5 text-ink-muted" />
              <div className="min-w-0">
                <p className="truncate text-body-strong text-ink">{file.name}</p>
                <p className="text-caption text-ink-muted" aria-live="polite">
                  {parsing
                    ? `Reading ${String(percent)}% · ${plural(progress?.rows ?? 0, 'row')} accepted`
                    : result?.ok === true
                      ? `${plural(result.rows, 'row')} ready · ${formatBytes(file.size)}${
                          result.duplicates > 0
                            ? ` · ${plural(result.duplicates, 'duplicate row')} collapsed`
                            : ''
                        }`
                      : `${formatBytes(file.size)}`}
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => {
                onSelect(null);
                inputRef.current?.click();
              }}
            >
              Replace file
            </Button>
          </div>

          {parsing && <Progress value={percent} aria-label="Reading the CSV" />}

          {result !== null && !result.ok && (
            <Alert tone="danger">
              <AlertTitle>The file cannot be used</AlertTitle>
              <AlertDescription>{result.reason}</AlertDescription>
            </Alert>
          )}

          {result !== null && result.ok && result.rejected > 0 && (
            <Alert tone="warning">
              <AlertTitle>
                {plural(result.rejected, 'row')} rejected — the upload would be refused
              </AlertTitle>
              <AlertDescription>
                <ul className="mt-1 flex flex-col gap-0.5">
                  {result.rejections.map((rejection) => (
                    <li key={`${String(rejection.line)}-${rejection.field}`}>
                      Line {String(rejection.line)}
                      {rejection.field === 'row' ? '' : ` — ${rejection.field} `}
                      {rejection.reason}
                    </li>
                  ))}
                </ul>
                {result.rejected > REJECTION_LIMIT && (
                  <p className="mt-1">
                    Showing the first {String(REJECTION_LIMIT)}. Every row must be valid: one
                    rejected row rejects the whole file.
                  </p>
                )}
                <p className="mt-1">Fix the rows and upload the file again.</p>
              </AlertDescription>
            </Alert>
          )}

          {result !== null && result.ok && result.rows === 0 && (
            <Alert tone="warning">
              <AlertTitle>No recipients found</AlertTitle>
              <AlertDescription>The file has a header but no rows to send to.</AlertDescription>
            </Alert>
          )}

          {result !== null && result.ok && result.preview.length > 0 && (
            <div className="flex flex-col gap-2">
              <p className="text-caption font-medium uppercase text-ink-subtle">
                First {plural(Math.min(result.preview.length, PREVIEW_LIMIT), 'row')}
              </p>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>recipientId</TableHead>
                    <TableHead>email</TableHead>
                    <TableHead>phone</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {result.preview.map((row) => (
                    <TableRow key={row.recipientId}>
                      <TableCell className="font-mono">{row.recipientId}</TableCell>
                      <TableCell className="font-mono">{row.email ?? '—'}</TableCell>
                      <TableCell className="font-mono">{row.phone ?? '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
