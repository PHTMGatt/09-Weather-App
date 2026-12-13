const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// OpenWeather's free plan allows 60 calls a minute and 1,000,000 a month, which is 32,000 a day.
const FREE_PER_MINUTE = 60;
const FREE_PER_DAY = 32_000;

export class CallBudgetError extends Error {}

/** This visitor has used their own share. Others can still search. */
export class VisitorBudgetError extends Error {
  constructor(readonly waitSeconds: number) {
    super('Too many searches. Try again in a minute.');
  }
}

type Purpose = 'forecast' | 'suggestion';
interface Call { time: number; purpose: Purpose }

const maxVisitors = 1024;

/** Reads a limit from the settings. 0 means no calls at all; blank or unreadable means the default. */
function limit(setting: string | undefined, fallback: number): number {
  const value = Number(setting);
  return setting?.trim() && Number.isFinite(value) && value >= 0 ? value : fallback;
}

// Counted in this process only, so a restart starts again and a second server would have its own.
let recent: number[] = [];
let today = -1;
let usedToday = 0;
const visitors = new Map<string, Call[]>();

/**
 * Takes one OpenWeather call from what all visitors share, or throws when none are left.
 * Suggestions may only use the first half, so typing cannot stop the forecasts.
 * One visitor gets at most half of each minute, and half of that for suggestions.
 * Call it right before the request: an answer from the cache costs nothing.
 */
export function spendCall(purpose: Purpose, visitor: string): void {
  const now = Date.now();
  const day = Math.floor(now / DAY);
  if (day !== today) {
    today = day;
    usedToday = 0;
  }
  recent = recent.filter((time) => now - time < MINUTE);

  const share = purpose === 'suggestion' ? 0.5 : 1;
  if (usedToday >= limit(process.env.CALLS_PER_DAY, FREE_PER_DAY) * share) {
    throw new CallBudgetError('This site has used its weather lookups for today. Try again tomorrow.');
  }
  const perMinute = limit(process.env.CALLS_PER_MINUTE, FREE_PER_MINUTE);
  if (recent.length >= perMinute * share) {
    throw new CallBudgetError('Weather lookups are busy. Try again in a minute.');
  }

  const mine = (visitors.get(visitor) ?? []).filter((call) => now - call.time < MINUTE);
  const counted = purpose === 'suggestion' ? mine.filter((call) => call.purpose === purpose) : mine;
  if (counted.length >= perMinute * 0.5 * share) {
    throw new VisitorBudgetError(Math.ceil((counted[0].time + MINUTE - now) / 1000));
  }
  // When the list is full, forget the visitor who called longest ago rather than turn a new one away.
  visitors.delete(visitor);
  if (visitors.size >= maxVisitors) visitors.delete(visitors.keys().next().value!);
  visitors.set(visitor, [...mine, { time: now, purpose }]);

  recent.push(now);
  usedToday++;
}
