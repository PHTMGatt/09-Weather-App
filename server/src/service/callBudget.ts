const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// OpenWeather's free plan allows 60 calls a minute and 1,000,000 a month, which is about 32,000 a day.
const FREE_PER_MINUTE = 60;
const FREE_PER_DAY = 32_000;

export class CallBudgetError extends Error {}

/** This visitor has used their own share. Others can still search. */
export class VisitorBudgetError extends Error {
  constructor(message: string, readonly waitSeconds: number) {
    super(message);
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

/** Calls made in the last minute and today, by everyone or by one visitor. */
class Tally {
  private recent: Call[] = [];
  private today = -1;
  private usedToday = { all: 0, suggestion: 0 };

  moveTo(now: number): void {
    this.recent = this.recent.filter((call) => now - call.time < MINUTE);
    const day = Math.floor(now / DAY);
    if (day === this.today) return;
    this.today = day;
    this.usedToday = { all: 0, suggestion: 0 };
  }

  // Suggestions may use half of a limit. Only suggestions count toward that half, so searches cannot
  // switch them off, and typing cannot stop the forecasts.
  dayIsFull(purpose: Purpose, max: number): boolean {
    return this.usedToday.all >= max || (purpose === 'suggestion' && this.usedToday.suggestion >= max / 2);
  }

  /** Seconds until this minute has room again, or 0 when it has room now. */
  minuteWait(purpose: Purpose, max: number, now: number): number {
    const suggestions = this.recent.filter((call) => call.purpose === 'suggestion');
    const full = this.recent.length >= max ? this.recent
      : purpose === 'suggestion' && suggestions.length >= max / 2 ? suggestions : undefined;
    return full ? Math.ceil(((full[0]?.time ?? now) + MINUTE - now) / 1000) : 0;
  }

  add(purpose: Purpose, now: number): void {
    this.recent.push({ time: now, purpose });
    this.usedToday.all++;
    if (purpose === 'suggestion') this.usedToday.suggestion++;
  }
}

// Counted in this process only, so a restart starts again and a second server would have its own.
const everyone = new Tally();
const visitors = new Map<string, Tally>();

/**
 * Takes one OpenWeather call from what all visitors share, or throws when none are left.
 * One visitor gets at most half of each minute and each day, so they cannot use it up for the others.
 * Call it right before the request: an answer from the cache costs nothing.
 */
export function spendCall(purpose: Purpose, visitor: string): void {
  const now = Date.now();
  const perMinute = limit(process.env.CALLS_PER_MINUTE, FREE_PER_MINUTE);
  const perDay = limit(process.env.CALLS_PER_DAY, FREE_PER_DAY);

  everyone.moveTo(now);
  if (everyone.dayIsFull(purpose, perDay)) {
    throw new CallBudgetError('This site has used its weather lookups for today. Try again tomorrow.');
  }
  if (everyone.minuteWait(purpose, perMinute, now)) {
    throw new CallBudgetError('Weather lookups are busy. Try again in a minute.');
  }

  const mine = visitors.get(visitor) ?? new Tally();
  mine.moveTo(now);
  if (mine.dayIsFull(purpose, perDay / 2)) {
    throw new VisitorBudgetError('You have used your weather lookups for today. Try again tomorrow.', Math.ceil((DAY - now % DAY) / 1000));
  }
  const wait = mine.minuteWait(purpose, perMinute / 2, now);
  if (wait) throw new VisitorBudgetError('Too many searches. Try again in a minute.', wait);

  // When the list is full, forget the visitor who called longest ago rather than turn a new one away.
  visitors.delete(visitor);
  if (visitors.size >= maxVisitors) visitors.delete(visitors.keys().next().value!);
  visitors.set(visitor, mine);

  mine.add(purpose, now);
  everyone.add(purpose, now);
}
