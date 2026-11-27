// The "Data" screen (admins only) while the submitted batches load: the filter card, the strip of
// numbers and the table with its header and a few rows. The page title and the sentence under it are
// already on screen.
import { Skeleton, SkeletonScreen } from '../ui';

const CELLS = ['w-8', 'w-20', 'w-24', 'w-28', 'w-32', 'w-10', 'w-14'];
const ROWS = 7;

export default function SubmittedSkeleton() {
  return (
    <SkeletonScreen label="Loading the submitted data…" className="flex flex-col gap-5">
      <div className="card flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="flex flex-col gap-1.5">
              <div className="flex h-6 items-center">
                <Skeleton className="h-3.5 w-20 rounded-full" />
              </div>
              <Skeleton className="h-[52px] w-full rounded-[14px]" />
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {['w-40', 'w-36', 'w-32', 'w-28'].map((w, i) => (
            <Skeleton key={i} className={`h-11 rounded-full ${w}`} />
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex flex-col gap-2 rounded-2xl border border-line bg-white px-4 py-3">
            <Skeleton className="h-3.5 w-16 rounded-full" />
            <Skeleton className="h-6 w-14 rounded-full" />
          </div>
        ))}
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
              <Skeleton key={i} className={`h-3.5 rounded-full ${w}`} />
            ))}
          </div>
        ))}
      </div>
    </SkeletonScreen>
  );
}
