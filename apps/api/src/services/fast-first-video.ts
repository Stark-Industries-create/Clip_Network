import type { PrismaClient } from '@prisma/client';
import { getUtcBillingMonthStart } from '../billing-period.js';
import { hostedTranscriptionOrNull } from '../integrations/hosted-transcription.js';

/**
 * The first video a Free workspace asks for is transcribed by the hosted service (the one paid plans use) instead of on
 * our own processor, so a new customer sees a clip sooner. Everything after it is transcribed here, as before.
 *
 * The month's total is capped (FREE_TRANSCRIPTION_HOURS). Each video books its length and a margin before it
 * starts, sends no more than that, and is put right to what was really sent when it ends, so a crash can only make the count too high, never too low.
 */
export const FAST_FIRST_EVENT = 'FREE_FAST_TRANSCRIPTION';
export const DEFAULT_FREE_TRANSCRIPTION_HOURS = 250;

/** The scan, plus the second look at each chosen moment. */
const BOOKING_MARGIN = 1.3;

/** Hours of audio a month the hosted service may transcribe for Free customers; 0 turns it off. */
export function freeTranscriptionHours(env: NodeJS.ProcessEnv = process.env) {
  const raw = env['FREE_TRANSCRIPTION_HOURS']?.trim();
  if (!raw) return DEFAULT_FREE_TRANSCRIPTION_HOURS;
  const hours = Number(raw);
  // A value nobody can read must not become an open budget.
  return Number.isFinite(hours) && hours >= 0 ? hours : 0;
}

const read = (json: string): { sourceId?: string; sec?: number } => {
  try { return JSON.parse(json) as { sourceId?: string; sec?: number }; } catch { return {}; }
};

export interface FastFirstBooking {
  /** Seconds of audio booked: the most this video may send. */
  budgetSec: number;
  /** Seconds of audio the hosted service was sent. */
  add: (sec: number) => void;
  /** Replaces the booked length with what was sent. Never throws. */
  settle: () => Promise<void>;
}

/** Books the hosted service for this video, or returns null when it is not the workspace's first or the month is full. */
export async function bookFastFirstVideo(prisma: PrismaClient, video: {
  workspaceId: string; sourceId: string; planTier: string; asked: boolean; lengthSec: number;
}, now = new Date()): Promise<FastFirstBooking | null> {
  const capSec = freeTranscriptionHours() * 3600;
  if (video.planTier !== 'FREE' || !video.asked || !(video.lengthSec > 0) || capSec <= 0 || !hostedTranscriptionOrNull()) return null;
  const { workspaceId, sourceId } = video;
  const [otherVideo, otherClip, bookings] = await Promise.all([
    prisma.channelVideo.findFirst({ where: { workspaceId, id: { not: sourceId }, analysisCostJson: { not: '{}' } }, select: { id: true } }),
    prisma.clipJob.findFirst({ where: { workspaceId, executionStatus: 'COMPLETED', OR: [{ sourceVideoId: null }, { sourceVideoId: { not: sourceId } }] }, select: { id: true } }),
    // Kept when the video is deleted, so deleting it does not make the next one the first again.
    prisma.conversionEvent.findMany({ where: { workspaceId, eventName: FAST_FIRST_EVENT }, select: { metadataJson: true } }),
  ]);
  if (otherVideo || otherClip || bookings.some((row) => read(row.metadataJson).sourceId !== sourceId)) return null;

  // Booked before the total is read: two workers can then both be refused near the cap, but never both let through.
  const sec = Math.ceil(video.lengthSec * BOOKING_MARGIN);
  const { id } = await prisma.conversionEvent.create({
    data: { workspaceId, eventName: FAST_FIRST_EVENT, metadataJson: JSON.stringify({ sourceId, sec }) }, select: { id: true },
  });
  const refuse = async () => { await prisma.conversionEvent.deleteMany({ where: { id } }); return null; };
  // Two videos picked up at the same moment both saw no other booking: only the earlier one is the first.
  const [earliest] = await prisma.conversionEvent.findMany({ where: { workspaceId, eventName: FAST_FIRST_EVENT },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 1, select: { metadataJson: true } });
  if (earliest && read(earliest.metadataJson).sourceId !== sourceId) return refuse();
  const month = await prisma.conversionEvent.findMany({
    where: { eventName: FAST_FIRST_EVENT, createdAt: { gte: getUtcBillingMonthStart(now) } }, select: { metadataJson: true },
  });
  if (month.reduce((total, row) => total + (read(row.metadataJson).sec ?? 0), 0) > capSec) return refuse();

  let sent = 0;
  return {
    budgetSec: sec,
    add: (seconds) => { sent += seconds; },
    settle: async () => {
      try {
        if (sent > 0) await prisma.conversionEvent.updateMany({ where: { id }, data: { metadataJson: JSON.stringify({ sourceId, sec: Math.ceil(sent) }) } });
        else await prisma.conversionEvent.deleteMany({ where: { id } });
      } catch (error) {
        console.warn('Hosted transcription booking not settled; its full length stays counted', error instanceof Error ? error.message : 'unknown');
      }
    },
  };
}
