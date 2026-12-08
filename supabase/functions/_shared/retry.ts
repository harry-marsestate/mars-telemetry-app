// Bounded retry for the daily ingests' brief outside hiccups. On
// 2026-11-02 Open-Meteo answered every climate fetch with 503 "The service
// is overloaded", and on 2026-11-03 the InnoVint sync's first database read
// failed with PostgREST's "JWT issued at future" (the platform's clocks
// briefly disagreeing). Each failed the whole day's run on one try, and the
// next chance was 24 hours later. A short wait and a second or third try
// rides out both.
//
// Deliberately small: a few attempts, short waits (an Edge Function has a
// wall-clock limit), and only for errors the caller marks as transient. A
// permanent error (a 400, an elevation mismatch, a bad token) still fails
// on the first try, loudly, exactly as before.

export const RETRY_DELAYS_MS = [5_000, 15_000] as const;

export async function withRetry<T>(
  attempt: () => Promise<T>,
  isTransient: (result: T) => boolean,
  delaysMs: readonly number[] = RETRY_DELAYS_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<T> {
  let result = await attempt();
  for (const ms of delaysMs) {
    if (!isTransient(result)) return result;
    await sleep(ms);
    result = await attempt();
  }
  return result;
}

// An HTTP status worth retrying: rate limited or a server-side failure.
export function isTransientStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

// A PostgREST/Supabase client error worth retrying: clock skew between the
// key's minted JWT and the database ("JWT issued at future"), or the
// connection dropping before an answer came back.
export function isTransientDbError(message: string | undefined): boolean {
  return !!message && /JWT issued at future|fetch failed|connection (reset|refused|closed)|timed? ?out|503|502|504/i.test(message);
}
