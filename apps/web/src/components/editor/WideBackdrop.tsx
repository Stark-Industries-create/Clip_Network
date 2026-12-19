'use client';

import { useEffect, useRef, type RefObject } from 'react';

/**
 * The blurred, darkened copy of the recording that fills the bands above and below a wide picture, as the export
 * draws it (`backdropFilter`: cover the frame at a quarter size, box blur, brightness -0.13). The frame is drawn
 * small and scaled up by the browser, then blurred with CSS, so each video frame costs a tiny draw.
 */
export function WideBackdrop({ video, frame }: { video: RefObject<HTMLVideoElement | null>; frame: { width: number; height: number } }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context) return;
    let stopped = false;
    let frameId = 0;
    const draw = () => {
      if (stopped) return;
      const source = video.current;
      // While a seek is under way the decoder may hand over an empty frame: keep the last one on screen instead.
      if (source && source.readyState >= 2 && !source.seeking && source.videoWidth) {
        const scale = Math.max(element.width / source.videoWidth, element.height / source.videoHeight);
        const w = source.videoWidth * scale;
        const h = source.videoHeight * scale;
        context.drawImage(source, (element.width - w) / 2, (element.height - h) / 2, w, h);
      }
      frameId = requestAnimationFrame(draw);
    };
    draw();
    return () => { stopped = true; cancelAnimationFrame(frameId); };
  }, [video]);

  // A twentieth of the export's frame (54x96 for 9:16) keeps its shape; the slight overscale hides the blur's soft
  // edge at the frame's sides.
  return (
    <canvas ref={canvas} width={Math.max(8, Math.round(frame.width / 20))} height={Math.max(8, Math.round(frame.height / 20))} aria-hidden
      className="pointer-events-none absolute inset-0 h-full w-full scale-110"
      style={{ filter: 'blur(14px) brightness(0.87)' }} />
  );
}
