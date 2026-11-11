import { useEffect, useState } from 'react';

/**
 * Keeps showing the last value for `ms` after it goes away, so what it draws can fade out instead of
 * vanishing. `leaving` is true during that time. A value that comes back at once is simply current again.
 */
export function useLingering<T>(value: T | null, ms: number): { value: T | null; leaving: boolean } {
  const [kept, setKept] = useState<T | null>(value);
  useEffect(() => {
    if (value !== null) {
      setKept(value);
      return undefined;
    }
    const timer = setTimeout(() => setKept(null), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return { value: value ?? kept, leaving: value === null && kept !== null };
}
