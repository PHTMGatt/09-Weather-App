const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// OpenWeather's free plan allows 60 calls a minute and 1,000,000 a month, which is 32,000 a day.
const FREE_PER_MINUTE = 60;
const FREE_PER_DAY = 32_000;

export class CallBudgetError extends Error {}

/** Reads a limit from the settings. 0 means no calls at all; blank or unreadable means the default. */
function limit(setting: string | undefined, fallback: number): number {
  const value = Number(setting);
  return setting?.trim() && Number.isFinite(value) && value >= 0 ? value : fallback;
}

// Counted in this process only, so a restart starts again and a second server would have its own.
let recent: number[] = [];
let today = -1;
let usedToday = 0;

/**
 * Takes one OpenWeather call from what all visitors share, or throws when none are left.
 * Suggestions may only use the first half, so typing cannot stop the forecasts.
 */
export function spendCall(purpose: 'forecast' | 'suggestion'): void {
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
  if (recent.length >= limit(process.env.CALLS_PER_MINUTE, FREE_PER_MINUTE) * share) {
    throw new CallBudgetError('Weather lookups are busy. Try again in a minute.');
  }
  recent.push(now);
  usedToday++;
}
