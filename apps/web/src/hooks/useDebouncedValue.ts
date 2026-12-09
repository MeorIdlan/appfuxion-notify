import { useEffect, useState } from 'react';

/**
 * Delays a value so a search field does not fire one request per keystroke. The delay is
 * short enough to feel immediate and long enough that a typed word is one query.
 */
export function useDebouncedValue<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebounced(value);
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [value, delayMs]);

  return debounced;
}
