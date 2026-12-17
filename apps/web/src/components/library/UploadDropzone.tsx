'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';

/**
 * A workspace without any recording: one large tile with the one thing to do. Dropping a file anywhere on the page
 * works too (PageDrop), so the tile does not listen for drops itself.
 */
export function UploadDropzone({ onOpen, progress }: {
  /** Opens the file picker. */
  onOpen: () => void;
  /** Share of the video sent so far (0-100), or null when no upload is running. */
  progress: number | null;
}) {
  const uploading = progress !== null;
  return (
    <div className="flex min-h-72 flex-col items-center justify-center gap-5 rounded-lg border-2 border-dashed border-border px-6 py-12 text-center">
      <div className="max-w-sm space-y-1">
        <p className="font-display text-base font-semibold">{uploading ? 'Uploading your video' : 'Start with a video'}</p>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {uploading ? 'Keep this tab open until it finishes.' : 'Upload one or drop it here, and we make clips of its best moments. MP4, MOV or WebM, up to 2 GB.'}
        </p>
      </div>
      <Button className="h-11 w-full max-w-xs" onClick={onOpen} disabled={uploading}>
        {uploading ? <span>Uploading <span className="font-mono tabular-nums">{progress}%</span></span>
          : <><Upload aria-hidden className="h-4 w-4" /> Upload a video</>}
      </Button>
      {uploading && (
        <div aria-hidden className="h-1 w-full max-w-xs overflow-hidden rounded-full bg-secondary">
          <div className="h-full bg-foreground transition-[width] duration-200 ease-out motion-reduce:transition-none" style={{ width: `${progress}%` }} />
        </div>
      )}
    </div>
  );
}

/** A video file dropped anywhere on the page is uploaded. While one hovers over the page, the page says so. */
export function PageDrop({ onFile, disabled }: { onFile: (file: File) => void; disabled: boolean }) {
  const [over, setOver] = useState(false);
  const latest = useRef({ onFile, disabled });
  latest.current = { onFile, disabled };

  useEffect(() => {
    // Entering a child fires before leaving its parent, so the depth says when the file really left the page.
    let depth = 0;
    const isFile = (event: DragEvent) => Boolean(event.dataTransfer?.types.includes('Files'));
    const enter = (event: DragEvent) => {
      if (!isFile(event)) return;
      event.preventDefault();
      depth++;
      if (!latest.current.disabled) setOver(true);
    };
    const hover = (event: DragEvent) => {
      if (!isFile(event)) return;
      // Always, even during an upload: otherwise the browser leaves the page to open the file.
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = latest.current.disabled ? 'none' : 'copy';
    };
    const leave = (event: DragEvent) => {
      if (!isFile(event)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setOver(false);
    };
    const drop = (event: DragEvent) => {
      if (!isFile(event)) return;
      event.preventDefault();
      depth = 0;
      setOver(false);
      const file = event.dataTransfer?.files[0];
      if (file && !latest.current.disabled) latest.current.onFile(file);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', hover);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', hover);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);

  if (!over) return null;
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-6">
      <p className="rounded-lg border-2 border-dashed border-foreground bg-card px-8 py-6 text-base font-medium">Drop the video to upload it</p>
    </div>
  );
}
