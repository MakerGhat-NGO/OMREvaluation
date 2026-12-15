// Mounted once, inside the Router, for a person who is signed in and approved. It starts the activity
// log's listeners (lib/activity.ts) and reports each screen as it is opened. It draws nothing.
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { startTracking, trackPageView } from '../lib/activity';

/** A screen is written down once the person has stayed on it this long (milliseconds). The app sends a person
 *  away from a screen they may not open (a teacher who types /users) in the same moment, and the log must not say
 *  they opened it. It is stamped with the time they arrived, not the time it was written. */
export const SETTLE_MS = 150;

export default function ActivityTracker(): null {
  const { pathname } = useLocation();

  // startTracking gives back the function that stops it, which is the cleanup.
  useEffect(() => startTracking(), []);

  // The path only, never the query string: a search typed in a box ends up there. "/" is not a screen: the app
  // sends it straight on to Check sheets, and that is the view that is written down.
  useEffect(() => {
    if (pathname === '/') return undefined;
    const arrived = Date.now();
    const timer = window.setTimeout(() => trackPageView(pathname, arrived), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [pathname]);

  return null;
}
