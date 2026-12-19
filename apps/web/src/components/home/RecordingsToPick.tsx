'use client';

import Link from 'next/link';
import { Thumbnail } from '@/components/ui/profile-photo';
import { untouched, type PickableRecording } from '@/lib/home-turn';
import { momentsLabel, recordingHref } from '@/lib/recording-link';

/**
 * Home's row of recordings with moments nobody has picked yet, as wide frames with the moment count on them, so
 * the next thing to clip is seen, not read. At most four; the rest are one click away on Recordings.
 * Renders nothing when no recording waits.
 */
export function RecordingsToPick({ recordings }: { recordings: PickableRecording[] }) {
  const fresh = untouched(recordings);
  if (!fresh.length) return null;
  return (
    <section aria-labelledby="to-pick-title" className="min-w-0">
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h2 id="to-pick-title" className="font-display text-lg font-semibold">Recordings with moments to pick</h2>
        <Link href="/sources?tab=pick" className="inline-flex min-h-6 items-center text-sm text-muted-foreground hover:text-foreground hover:underline">All recordings</Link>
      </div>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {fresh.slice(0, 4).map((recording) => (
          <li key={recording.id} className="min-w-0">
            <Link href={recordingHref(recording)}
              className="group block rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
              <span className="relative block aspect-video overflow-hidden rounded-xl bg-muted ring-primary transition-shadow duration-150 group-hover:ring-2 motion-reduce:transition-none">
                <Thumbnail src={recording.thumbnailUrl}
                  className="h-full w-full rounded-none object-cover transition-transform duration-300 ease-out group-hover:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover:scale-100" />
                <span className="absolute bottom-2 left-2 rounded-md bg-primary px-2 py-0.5 text-xs font-semibold text-primary-foreground">
                  {momentsLabel(recording)}
                </span>
              </span>
              <span className="mt-2 line-clamp-2 text-sm font-medium leading-5" title={recording.title}>{recording.title}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
