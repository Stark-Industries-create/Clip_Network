'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import { COUNTRY_CENTERS, landDots } from './geo-data';
import { countryName, formatMoney, formatNumber } from './format';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

export type GlobeCountry = { code: string; signups: number; signIns: number; payments: number; revenueCents: number };
export type GlobePulse = { id: string; country: string; kind: 'payment' | 'signup' | 'signin' | 'other' };

type Marker = GlobeCountry & { lat: number; lng: number; total: number };

const DEG = Math.PI / 180;
const PULSE_MS = 2400;

/** Orthographic projection: [x, y, depth] in unit-sphere coordinates; depth > 0 faces the viewer. */
function project(lng: number, lat: number, rotLng: number, tilt: number): [number, number, number] {
  const phi = lat * DEG;
  const lambda = (lng + rotLng) * DEG;
  const t = tilt * DEG;
  const cosPhi = Math.cos(phi);
  const x = cosPhi * Math.sin(lambda);
  const y = Math.cos(t) * Math.sin(phi) - Math.sin(t) * cosPhi * Math.cos(lambda);
  const z = Math.sin(t) * Math.sin(phi) + Math.cos(t) * cosPhi * Math.cos(lambda);
  return [x, y, z];
}

function cssColor(name: string, alpha = 1) {
  if (typeof window === 'undefined') return 'transparent';
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value ? `hsl(${value} / ${alpha})` : 'transparent';
}

/** What the markers measure. Size is relative to the biggest country for that measure, so every measure uses the range. */
export type GlobeMetric = 'activity' | 'signups' | 'signIns' | 'payments' | 'revenue';

export const GLOBE_METRICS: Array<{ value: GlobeMetric; label: string }> = [
  { value: 'activity', label: 'All activity' },
  { value: 'signups', label: 'New accounts' },
  { value: 'signIns', label: 'Sign-ins' },
  { value: 'payments', label: 'Payments' },
  { value: 'revenue', label: 'US dollars' },
];

export function metricValue(country: GlobeCountry, metric: GlobeMetric): number {
  if (metric === 'signups') return country.signups;
  if (metric === 'signIns') return country.signIns;
  if (metric === 'payments') return country.payments;
  if (metric === 'revenue') return Math.max(0, country.revenueCents);
  return country.signups + country.signIns + country.payments;
}

function markerRadius(value: number, max: number) {
  return 3.5 + 11.5 * Math.sqrt(max > 0 ? value / max : 0);
}

function markerColor(marker: Marker, metric: GlobeMetric) {
  if (metric === 'payments' || metric === 'revenue') return '--success';
  if (metric === 'signups') return '--foreground';
  if (metric === 'signIns') return '--muted-foreground';
  return marker.payments > 0 ? '--success' : marker.signups > 0 ? '--foreground' : '--muted-foreground';
}

/**
 * The live globe: a dot-matrix earth drawn on canvas, one marker per country sized by activity, and a lime ring
 * for each new event as it arrives. Drag to turn it; it turns slowly on its own unless motion is reduced or it is
 * paused. The country list beside it (the page's) is the accessible equivalent of the markers.
 */
export function Globe({
  countries, pulses, focus, onSelect, className, compact = false, metric = 'activity',
}: {
  countries: GlobeCountry[];
  metric?: GlobeMetric;
  pulses: GlobePulse[];
  focus?: string | null;
  onSelect?: (code: string) => void;
  className?: string;
  compact?: boolean;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState(0);
  const [paused, setPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [hover, setHover] = useState<{ marker: Marker; x: number; y: number } | null>(null);
  const view = useRef({ rotLng: -10, tilt: 18, targetLng: null as number | null, targetTilt: null as number | null });
  const drag = useRef<{ x: number; y: number; rotLng: number; tilt: number; moved: boolean } | null>(null);
  const activePulses = useRef<Array<{ lat: number; lng: number; start: number; kind: GlobePulse['kind'] }>>([]);
  const seenPulses = useRef<Set<string>>(new Set());
  const firstPulseBatch = useRef(true);
  const frame = useRef(0);
  const lastDraw = useRef(0);
  const projected = useRef<Array<{ marker: Marker; x: number; y: number; r: number }>>([]);

  const markers = useMemo<Marker[]>(() => countries.flatMap((c) => {
    const center = COUNTRY_CENTERS[c.code];
    if (!center) return [];
    const total = metricValue(c, metric);
    return total > 0 ? [{ ...c, lat: center[0], lng: center[1], total }] : [];
  }).sort((a, b) => a.total - b.total), [countries, metric]);
  const maxTotal = markers.at(-1)?.total ?? 0;

  const dots = useMemo(() => landDots(), []);

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const apply = () => setReducedMotion(media.matches);
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, []);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      setSize(Math.max(160, Math.min(width, compact ? 360 : 620)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [compact]);

  // New events start a ring. The first batch on load is history, not news, so it is only remembered.
  useEffect(() => {
    const now = performance.now();
    for (const pulse of pulses) {
      if (seenPulses.current.has(pulse.id)) continue;
      seenPulses.current.add(pulse.id);
      const center = COUNTRY_CENTERS[pulse.country];
      if (!firstPulseBatch.current && center) activePulses.current.push({ lat: center[0], lng: center[1], start: now, kind: pulse.kind });
    }
    firstPulseBatch.current = false;
  }, [pulses]);

  // Turn to a chosen country.
  useEffect(() => {
    if (!focus) return;
    const center = COUNTRY_CENTERS[focus];
    if (!center) return;
    view.current.targetLng = -center[1];
    view.current.targetTilt = Math.max(-50, Math.min(50, center[0] * 0.8));
  }, [focus]);

  const draw = useCallback((now: number) => {
    const canvas = canvasRef.current;
    if (!canvas || !size) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(size * dpr)) {
      canvas.width = Math.round(size * dpr);
      canvas.height = Math.round(size * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const elapsed = lastDraw.current ? Math.min(64, now - lastDraw.current) : 16;
    lastDraw.current = now;

    const v = view.current;
    if (v.targetLng !== null) {
      let delta = ((v.targetLng - v.rotLng + 540) % 360) - 180;
      if (reducedMotion || Math.abs(delta) < 0.3) { v.rotLng = v.targetLng; delta = 0; v.targetLng = null; }
      else v.rotLng += delta * 0.12;
    } else if (!paused && !reducedMotion && !drag.current) {
      v.rotLng += elapsed * 0.004;
    }
    if (v.targetTilt !== null) {
      const delta = v.targetTilt - v.tilt;
      if (reducedMotion || Math.abs(delta) < 0.3) { v.tilt = v.targetTilt; v.targetTilt = null; } else v.tilt += delta * 0.12;
    }

    const w = size * dpr;
    const r = w / 2 - 6 * dpr;
    const cx = w / 2;
    const cy = w / 2;
    ctx.clearRect(0, 0, w, w);

    // Sphere and rim.
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = cssColor('--card');
    ctx.fill();
    ctx.lineWidth = dpr;
    ctx.strokeStyle = cssColor('--border');
    ctx.stroke();

    // Graticule every 30°.
    ctx.strokeStyle = cssColor('--border', 0.7);
    ctx.lineWidth = 0.75 * dpr;
    const line = (pts: Array<[number, number]>) => {
      let open = false;
      ctx.beginPath();
      for (const [lng, lat] of pts) {
        const [x, y, z] = project(lng, lat, v.rotLng, v.tilt);
        if (z <= 0) { open = false; continue; }
        const sx = cx + x * r;
        const sy = cy - y * r;
        if (open) ctx.lineTo(sx, sy); else ctx.moveTo(sx, sy);
        open = true;
      }
      ctx.stroke();
    };
    for (let lat = -60; lat <= 60; lat += 30) line(Array.from({ length: 73 }, (_, i) => [-180 + i * 5, lat] as [number, number]));
    for (let lng = -180; lng < 180; lng += 30) line(Array.from({ length: 35 }, (_, i) => [lng, -85 + i * 5] as [number, number]));

    // Land dots, fading toward the edge so the sphere reads as round.
    const ink = getComputedStyle(document.documentElement).getPropertyValue('--muted-foreground').trim();
    const dotR = Math.max(0.9, size / 420) * dpr;
    for (const [lng, lat] of dots) {
      const [x, y, z] = project(lng, lat, v.rotLng, v.tilt);
      if (z <= 0.02) continue;
      ctx.fillStyle = `hsl(${ink} / ${0.18 + z * 0.5})`;
      ctx.fillRect(cx + x * r - dotR / 2, cy - y * r - dotR / 2, dotR, dotR);
    }

    // Country markers: payments green, sign-ups in ink, sign-ins only in muted.
    const hits: typeof projected.current = [];
    for (const m of markers) {
      const [x, y, z] = project(m.lng, m.lat, v.rotLng, v.tilt);
      if (z <= 0.05) continue;
      const sx = cx + x * r;
      const sy = cy - y * r;
      const mr = markerRadius(m.total, maxTotal) * dpr * (compact ? 0.8 : 1);
      const color = markerColor(m, metric);
      ctx.beginPath();
      ctx.arc(sx, sy, mr, 0, Math.PI * 2);
      ctx.fillStyle = cssColor(color, 0.25 + z * 0.25);
      ctx.fill();
      ctx.lineWidth = 1.25 * dpr;
      ctx.strokeStyle = cssColor(color, 0.55 + z * 0.4);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(sx, sy, Math.max(1.6 * dpr, mr * 0.28), 0, Math.PI * 2);
      ctx.fillStyle = cssColor(color, 0.95);
      ctx.fill();
      if (focus === m.code) {
        ctx.beginPath();
        ctx.arc(sx, sy, mr + 4 * dpr, 0, Math.PI * 2);
        ctx.lineWidth = 1.5 * dpr;
        ctx.strokeStyle = cssColor('--primary', 0.95);
        ctx.stroke();
      }
      hits.push({ marker: m, x: sx / dpr, y: sy / dpr, r: Math.max(8, mr / dpr + 3) });
    }
    projected.current = hits;

    // Live rings for new events: the on-air colour.
    activePulses.current = activePulses.current.filter((p) => now - p.start < PULSE_MS);
    for (const p of activePulses.current) {
      const [x, y, z] = project(p.lng, p.lat, v.rotLng, v.tilt);
      if (z <= 0.05) continue;
      const progress = (now - p.start) / PULSE_MS;
      const sx = cx + x * r;
      const sy = cy - y * r;
      const ringR = (reducedMotion ? 10 : 4 + progress * 26) * dpr;
      ctx.beginPath();
      ctx.arc(sx, sy, ringR, 0, Math.PI * 2);
      ctx.lineWidth = 2 * dpr;
      ctx.strokeStyle = cssColor('--primary', reducedMotion ? 0.9 : Math.max(0, 1 - progress));
      ctx.stroke();
    }
  }, [compact, dots, focus, markers, maxTotal, metric, paused, reducedMotion, size]);

  useEffect(() => {
    let running = true;
    const loop = (now: number) => {
      if (!running) return;
      draw(now);
      frame.current = requestAnimationFrame(loop);
    };
    frame.current = requestAnimationFrame(loop);
    return () => { running = false; cancelAnimationFrame(frame.current); };
  }, [draw]);

  const markerAt = (clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best: { marker: Marker; x: number; y: number } | null = null;
    let bestDistance = Infinity;
    for (const hit of projected.current) {
      const distance = Math.hypot(hit.x - x, hit.y - y);
      if (distance <= hit.r && distance < bestDistance) { best = { marker: hit.marker, x: hit.x, y: hit.y }; bestDistance = distance; }
    }
    return best;
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, rotLng: view.current.rotLng, tilt: view.current.tilt, moved: false };
    view.current.targetLng = null;
    view.current.targetTilt = null;
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (d) {
      const dx = e.clientX - d.x;
      const dy = e.clientY - d.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
      const scale = 180 / Math.max(160, size);
      view.current.rotLng = d.rotLng + dx * scale;
      view.current.tilt = Math.max(-60, Math.min(60, d.tilt + dy * scale));
      setHover(null);
      return;
    }
    setHover(markerAt(e.clientX, e.clientY));
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    drag.current = null;
    if (d && !d.moved) {
      const hit = markerAt(e.clientX, e.clientY);
      if (hit && onSelect) onSelect(hit.marker.code);
    }
  };

  const turn = (by: number) => { view.current.targetLng = view.current.rotLng + by; };
  const located = markers.length;

  return (
    <div className={cn('relative', className)}>
      <div ref={wrapRef} className="relative mx-auto flex w-full justify-center">
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={located
            ? `Globe with activity in ${located} ${located === 1 ? 'country' : 'countries'}. The list next to it has the same figures.`
            : 'Globe with no located activity yet.'}
          style={{ width: size || '100%', height: size || 0, touchAction: 'none' }}
          className="cursor-grab select-none active:cursor-grabbing"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={() => { if (!drag.current) setHover(null); }}
        />
        {hover && (
          <div
            role="tooltip"
            className="pointer-events-none absolute z-10 w-48 -translate-x-1/2 -translate-y-full rounded-md border border-border bg-card px-3 py-2 text-xs shadow-lg"
            style={{ left: `calc(50% - ${size / 2}px + ${hover.x}px)`, top: hover.y - 10 }}
          >
            <p className="font-medium">{countryName(hover.marker.code)}</p>
            <dl className="mt-1 space-y-0.5 font-mono text-xs text-muted-foreground">
              <div className="flex justify-between"><dt>Payments</dt><dd className="text-foreground">{formatNumber(hover.marker.payments)}</dd></div>
              {hover.marker.revenueCents !== 0 && <div className="flex justify-between"><dt>US dollars</dt><dd className="text-foreground">{formatMoney(hover.marker.revenueCents)}</dd></div>}
              <div className="flex justify-between"><dt>Sign-ups</dt><dd className="text-foreground">{formatNumber(hover.marker.signups)}</dd></div>
              <div className="flex justify-between"><dt>Sign-ins</dt><dd className="text-foreground">{formatNumber(hover.marker.signIns)}</dd></div>
            </dl>
          </div>
        )}
      </div>
      {!compact && (
        <div className="mt-2 flex items-center justify-center gap-1.5">
          <Button type="button" variant="outline" size="icon" className="h-8 w-8 text-muted-foreground" onClick={() => turn(40)} aria-label="Turn the globe west"><ChevronLeft aria-hidden className="h-4 w-4" /></Button>
          {!reducedMotion && (
            <Button type="button" variant="outline" size="sm" className="font-mono text-muted-foreground" onClick={() => setPaused((p) => !p)} aria-pressed={paused}>
              {paused ? <Play aria-hidden className="h-3.5 w-3.5" /> : <Pause aria-hidden className="h-3.5 w-3.5" />}
              {paused ? 'Turn' : 'Hold still'}
            </Button>
          )}
          <Button type="button" variant="outline" size="icon" className="h-8 w-8 text-muted-foreground" onClick={() => turn(-40)} aria-label="Turn the globe east"><ChevronRight aria-hidden className="h-4 w-4" /></Button>
        </div>
      )}
    </div>
  );
}

/** The marker colours, for a key beside the globe. */
export function GlobeKey() {
  const items = [
    { label: 'Payments', className: 'bg-success' },
    { label: 'Sign-ups', className: 'bg-foreground' },
    { label: 'Sign-ins only', className: 'bg-muted-foreground' },
    { label: 'Just now', className: 'border-2 border-primary bg-transparent' },
  ];
  return (
    <ul className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span aria-hidden className={cn('h-2.5 w-2.5 rounded-full', item.className)} />
          {item.label}
        </li>
      ))}
    </ul>
  );
}
