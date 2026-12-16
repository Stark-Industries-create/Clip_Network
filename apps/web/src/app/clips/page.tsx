'use client';

import React, { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { ClassicClipLibrary } from '@/components/clips/classic/ClassicClipLibrary';
import { ClipLibraryV2 } from '@/components/clips/library/ClipLibraryV2';
import { showClassicClipsLayout } from '@/lib/clip-stages';

// useSearchParams needs a Suspense boundary for the static build.
export default function ClipLibraryPage() {
  return <Suspense fallback={null}><ClipLibrarySwitch /></Suspense>;
}

/**
 * The redesigned library by default. `?layout=classic` (for one release), or turning CLIPS_V2_DEFAULT off in
 * lib/clip-stages.ts, renders the page as it was before, untouched.
 */
function ClipLibrarySwitch() {
  const searchParams = useSearchParams();
  return showClassicClipsLayout(searchParams.get('layout')) ? <ClassicClipLibrary /> : <ClipLibraryV2 />;
}
