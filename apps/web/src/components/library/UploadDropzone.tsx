'use client';

import React, { useState } from 'react';
import { Loader2, Plus, UploadCloud } from 'lucide-react';
import { TILE_CLASSES } from '@/components/library/ProjectCard';
import { cn } from '@/lib/utils';

interface UploadDropzoneProps {
  /** Clicked or activated from the keyboard: opens the upload form. */
  onOpen: () => void;
  /** A file was dropped on the tile. The page checks it and hands it to the upload form. */
  onFile: (file: File) => void;
  /** Whether the upload form is showing, for screen readers. */
  expanded: boolean;
  /** The id of the upload form this tile opens. */
  controls: string;
  /** Share of the video sent so far (0-100), or null when no upload is running. */
  progress: number | null;
}

/**
 * The first tile of the library: a dashed "+ Upload new video" card the same size as a project card.
 * It is a real button, so Tab, Enter and Space reach it; dropping a video on it starts the same upload
 * as the form below, and the progress of a running upload shows on it too.
 */
export function UploadDropzone({ onOpen, onFile, expanded, controls, progress }: UploadDropzoneProps) {
  const [over, setOver] = useState(false);
  const uploading = progress !== null;

  return (
    <li className="min-w-0">
      <button
        type="button"
        onClick={onOpen}
        aria-expanded={expanded}
        aria-controls={controls}
        aria-label="Upload new video. Opens the upload form; you can also drop an MP4 file here."
        onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; setOver(true); }}
        onDragEnter={(event) => { event.preventDefault(); setOver(true); }}
        onDragLeave={(event) => {
          // Leaving for a child element is not leaving the tile.
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          const file = event.dataTransfer.files?.[0];
          if (file) onFile(file);
        }}
        className={cn(
          TILE_CLASSES,
          // min-h keeps it card-sized when it is the only tile; next to cards the grid stretches it to their height.
          'w-full items-center justify-center gap-3 border-2 border-dashed p-6 text-center',
          'min-h-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
          over ? 'border-primary bg-primary/10' : 'border-border hover:border-primary/60 hover:bg-primary/5',
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'flex h-12 w-12 items-center justify-center rounded-full border transition-colors duration-150 ease-out',
            over || uploading ? 'border-primary bg-primary text-primary-foreground' : 'border-primary/40 bg-primary/10 text-primary group-hover:bg-primary group-hover:text-primary-foreground',
          )}
        >
          {uploading ? <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" /> : over ? <UploadCloud className="h-5 w-5" /> : <Plus className="h-5 w-5" />}
        </span>
        <span className="space-y-1">
          <span className="block font-display text-base font-semibold">
            {uploading ? `Uploading… ${progress}%` : over ? 'Drop to upload' : 'Upload new video'}
          </span>
          <span className="block text-xs text-muted-foreground">
            {uploading ? 'Keep this tab open until it finishes.' : 'Drop an MP4 here or click to choose. Up to 250 MB.'}
          </span>
        </span>
        {uploading && (
          <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-1 bg-secondary">
            <span className="block h-full bg-primary transition-[width] duration-200 ease-out" style={{ width: `${progress}%` }} />
          </span>
        )}
      </button>
    </li>
  );
}
