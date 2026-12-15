// The "Activity log" screen (admins only) while its first page of events loads: the filter card, the line with
// the paging buttons and the table with its header and a few rows. The page title and the words under it are
// already on screen. With filters={false} the filter card is left out, for the page itself: its own filter
// card is already there, so only the list is still on its way.
import { Skeleton, SkeletonScreen } from '../ui';

/** The columns: When, Person, Event, What happened, Where, Details. */
const CELLS = ['w-32', 'w-44', 'w-24', 'w-64', 'w-36', 'w-28'];
const ROWS = 8;
/** The event type chips; they wrap to a few rows, as the real ones do. */
const CHIPS = 14;

export default function ActivitySkeleton({ filters = true }: { filters?: boolean }) {
  return (
    <SkeletonScreen label="Loading the activity log…" className="flex flex-col gap-5">
      {filters && (
        <div className="card flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({ length: 4 }, (_, i) => (
              <div key={i} className="flex flex-col gap-1.5">
                <div className="flex h-6 items-center">
                  <Skeleton className="h-3.5 w-20 rounded-full" />
                </div>
                <Skeleton className="h-14 w-full rounded-[14px]" />
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {Array.from({ length: CHIPS }, (_, i) => (
              <Skeleton key={i} className="h-11 w-28 rounded-full" />
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Skeleton className="h-4 w-56 rounded-full" />
        {/* Refresh, Newer and Older. */}
        <div className="flex gap-2">
          <Skeleton className="h-11 w-28 rounded-full" />
          <Skeleton className="h-11 w-24 rounded-full" />
          <Skeleton className="h-11 w-24 rounded-full" />
        </div>
      </div>
      <div className="overflow-hidden rounded-2xl border border-line bg-white">
        <div className="flex gap-4 border-b border-line bg-ivory px-3 py-3.5">
          {CELLS.map((w, i) => (
            <Skeleton key={i} className={`h-3.5 rounded-full ${w}`} />
          ))}
        </div>
        {Array.from({ length: ROWS }, (_, r) => (
          <div key={r} className="flex gap-4 border-b border-line/60 px-3 py-3.5 last:border-b-0">
            {CELLS.map((w, i) => (
              <div key={i} className="flex flex-col gap-1.5">
                <Skeleton className={`h-3.5 rounded-full ${w}`} />
                {/* A person is a name with the email under it. */}
                {i === 1 && <Skeleton className="h-3 w-36 rounded-full" />}
              </div>
            ))}
          </div>
        ))}
      </div>
    </SkeletonScreen>
  );
}
