import { useCallback, useRef } from 'react';

/**
 * Returns `begin()`, which starts a new request and yields `isCurrent()`. Results of an older
 * request (superseded by a newer load, mode switch or identity change) must be discarded.
 */
export function useRequestGuard(): () => () => boolean {
  const ref = useRef(0);
  return useCallback(() => {
    const id = ++ref.current;
    return () => id === ref.current;
  }, []);
}
