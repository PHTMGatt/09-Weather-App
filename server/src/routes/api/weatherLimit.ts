import type { RequestHandler } from 'express';
import { visitorKey } from '../../visitorAddress.js';

const maxVisitors = 1024;

/** Lets each visitor make `max` requests per clock minute. Every call makes a separate allowance. */
export function limitPerMinute(max: number): RequestHandler {
  const visitors = new Map<string, number>();
  let minute = -1;

  return (req, res, next) => {
    const now = Date.now();
    const currentMinute = Math.floor(now / 60_000);
    if (minute !== currentMinute) {
      visitors.clear();
      minute = currentMinute;
    }

    const visitor = visitorKey(req);
    const count = visitors.get(visitor) ?? 0;
    if (count >= max) {
      const wait = Math.ceil((60_000 - now % 60_000) / 1000);
      res.set('Retry-After', String(wait)).status(429).json({ message: 'Too many searches. Try again in a minute.' });
      return;
    }
    // When the list is full, forget the oldest visitor rather than turn a new one away.
    // callBudget.ts still protects the weather key.
    if (count === 0 && visitors.size >= maxVisitors) visitors.delete(visitors.keys().next().value!);
    visitors.set(visitor, count + 1);
    next();
  };
}
