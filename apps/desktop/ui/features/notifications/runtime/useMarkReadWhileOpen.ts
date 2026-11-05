import { useEffect, useRef } from 'react';

/**
 * Mark everything read when the page opens and whenever something new arrives
 * while it is open. A failed write is not retried until the unread count
 * changes again, so an unavailable store cannot turn this into a loop.
 */
export function useMarkReadWhileOpen(unread: number, markAllRead: () => Promise<boolean>): void {
  const attempted = useRef(0);
  useEffect(() => {
    if (unread === 0 || unread === attempted.current) return;
    attempted.current = unread;
    void markAllRead().then((saved) => {
      if (saved) attempted.current = 0;
    });
  }, [unread, markAllRead]);
}
