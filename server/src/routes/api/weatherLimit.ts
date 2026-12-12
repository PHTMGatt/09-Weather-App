import type { RequestHandler } from 'express';

const addresses = new Map<string, number>();
let minute = -1;

export const weatherLimit: RequestHandler = (req, res, next) => {
  const now = Date.now();
  const currentMinute = Math.floor(now / 60_000);
  if (minute !== currentMinute) {
    addresses.clear();
    minute = currentMinute;
  }

  const address = req.ip ?? 'unknown';
  const count = addresses.get(address) ?? 0;
  if (count >= 30 || (count === 0 && addresses.size >= 1024)) {
    const wait = Math.ceil((60_000 - now % 60_000) / 1000);
    res.set('Retry-After', String(wait)).status(429).json({ message: 'Too many searches. Try again in a minute.' });
    return;
  }
  addresses.set(address, count + 1);
  next();
};
