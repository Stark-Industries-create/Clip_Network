import { redirect } from 'next/navigation';

/** Broadcasts are on the Recordings page now; links from older emails and bookmarks still arrive here. */
export default function LivestreamsPage() {
  redirect('/sources');
}
