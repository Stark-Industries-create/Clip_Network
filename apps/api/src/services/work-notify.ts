import { createRequire } from 'node:module';

/**
 * Instant worker wake-up over Postgres LISTEN/NOTIFY. Database triggers (migration 20261226000000_work_notify)
 * send `NOTIFY clip_work, '<table>'` whenever a recording, clip, clip version or post becomes work; a worker
 * listening on its own connection wakes its idle slots at once instead of after its poll interval. Polling
 * stays as the safety net (a lost connection, a missed notification).
 *
 * LISTEN needs a session that stays on one server connection: point WORK_NOTIFY_URL at a direct connection
 * when DATABASE_URL goes through PgBouncer in transaction mode. WORK_NOTIFY=off turns it off.
 */

export const WORK_CHANNEL = 'clip_work';

interface PgNotification { channel: string; payload?: string }
interface PgClient {
  connect(): Promise<void>;
  query(sql: string): Promise<unknown>;
  end(): Promise<void>;
  on(event: 'notification', listener: (n: PgNotification) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  on(event: 'end', listener: () => void): void;
}
export type PgClientFactory = (url: string) => PgClient;

/** `pg` comes with @prisma/adapter-pg; load it from there so no second copy is needed. */
function defaultClientFactory(): PgClientFactory {
  const require = createRequire(createRequire(import.meta.url).resolve('@prisma/adapter-pg'));
  const pg = require('pg') as { Client: new (options: { connectionString: string; application_name?: string }) => PgClient };
  return (url) => new pg.Client({ connectionString: url, application_name: 'clip-network-work-notify' });
}

export interface ListenOptions {
  env?: NodeJS.ProcessEnv;
  clientFactory?: PgClientFactory;
  /** Notifications within this window wake the pool once. */
  debounceMs?: number;
  /** Wait before reconnecting after the connection drops. */
  reconnectMs?: number;
  log?: (event: Record<string, unknown>) => void;
}

/**
 * Listen for new work and call `onWork` (debounced). Returns a stop function, or null when the database is
 * not Postgres or WORK_NOTIFY=off.
 */
export function listenForWork(onWork: (table: string) => void, options: ListenOptions = {}): (() => Promise<void>) | null {
  const env = options.env ?? process.env;
  if (env['WORK_NOTIFY']?.trim().toLowerCase() === 'off') return null;
  const url = env['WORK_NOTIFY_URL']?.trim() || env['DATABASE_URL']?.trim();
  if (!url || !/^postgres(ql)?:\/\//.test(url)) return null;
  const factory = options.clientFactory ?? defaultClientFactory();
  const debounceMs = options.debounceMs ?? 50;
  const reconnectMs = options.reconnectMs ?? 5_000;
  let stopped = false;
  let client: PgClient | null = null;
  let pending: NodeJS.Timeout | null = null;
  let lastTable = '';
  let retry: NodeJS.Timeout | null = null;

  const fire = (table: string) => {
    lastTable = table;
    if (pending) return;
    pending = setTimeout(() => { pending = null; onWork(lastTable); }, debounceMs);
  };
  const connect = async () => {
    if (stopped) return;
    const c = factory(url);
    client = c;
    let closed = false;
    const reconnect = () => {
      if (closed) return;
      closed = true;
      if (client === c) client = null;
      void c.end().catch(() => undefined);
      if (!stopped) retry = setTimeout(() => void connect(), reconnectMs);
    };
    c.on('notification', (n) => { if (n.channel === WORK_CHANNEL) fire(n.payload ?? ''); });
    c.on('error', (error) => { options.log?.({ event: 'WORK_NOTIFY_ERROR', message: error.message.slice(0, 200) }); reconnect(); });
    c.on('end', reconnect);
    try {
      await c.connect();
      await c.query(`LISTEN ${WORK_CHANNEL}`);
      options.log?.({ event: 'WORK_NOTIFY_LISTENING' });
      // Work created while disconnected was not announced: look once now.
      fire('reconnect');
    } catch (error) {
      options.log?.({ event: 'WORK_NOTIFY_ERROR', message: error instanceof Error ? error.message.slice(0, 200) : 'unknown' });
      reconnect();
    }
  };
  void connect();
  return async () => {
    stopped = true;
    if (pending) clearTimeout(pending);
    if (retry) clearTimeout(retry);
    await client?.end().catch(() => undefined);
  };
}
