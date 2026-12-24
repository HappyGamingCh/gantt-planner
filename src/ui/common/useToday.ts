import { useEffect, useState } from 'react';
import { todayISO } from '../../store/store';

/**
 * Today's date, and a new drawing when it changes: the app stays open overnight (§7.4 Today and its hint, §7.8 the today
 * line). It is looked at when the window comes back into view or gets the focus, and every minute; an action that sets
 * today asks todayISO() itself, since the minute can be late.
 */
export function useToday(): string {
  const [, setDay] = useState(todayISO);
  useEffect(() => {
    const check = () => setDay(todayISO());
    const timer = setInterval(check, 60_000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return todayISO();
}
