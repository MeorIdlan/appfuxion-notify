import { useCallback, useEffect, useRef, useState } from 'react';

import type { Channel } from '@appfuxion/shared';

import { parseRecipientCsv, type CsvParseResult } from '@/lib/csv';

export interface CsvProgress {
  read: number;
  total: number;
  rows: number;
}

export interface CsvFieldState {
  file: File | null;
  parsing: boolean;
  progress: CsvProgress | null;
  result: CsvParseResult | null;
}

const EMPTY: CsvFieldState = { file: null, parsing: false, progress: null, result: null };

/**
 * Parses the chosen file against the channel it will be delivered on, and parses again when
 * the channel changes: the channel decides whether an email or a phone is mandatory, so the
 * answer changes with it.
 */
export function useRecipientCsv(channel: Channel) {
  const [state, setState] = useState<CsvFieldState>(EMPTY);
  const run = useRef(0);

  const analyse = useCallback(
    async (file: File) => {
      const ticket = run.current + 1;
      run.current = ticket;

      setState({
        file,
        parsing: true,
        progress: { read: 0, total: file.size, rows: 0 },
        result: null,
      });

      const result = await parseRecipientCsv(file, channel, {
        onProgress: (read, total, rows) => {
          if (run.current !== ticket) {
            return;
          }
          setState((current) => ({
            ...current,
            progress: { read, total, rows: rows ?? 0 },
          }));
        },
      });

      if (run.current !== ticket) {
        return;
      }

      setState({
        file,
        parsing: false,
        progress: { read: file.size, total: file.size, rows: result.ok ? result.rows : 0 },
        result,
      });
    },
    [channel],
  );

  useEffect(() => {
    if (state.file !== null && !state.parsing) {
      void analyse(state.file);
    }
    // Only a channel change should re-run this; the state values would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channel]);

  const select = useCallback(
    (file: File | null) => {
      if (file === null) {
        run.current += 1;
        setState(EMPTY);
        return;
      }

      void analyse(file);
    },
    [analyse],
  );

  const reset = useCallback(() => {
    run.current += 1;
    setState(EMPTY);
  }, []);

  return { state, select, reset };
}
