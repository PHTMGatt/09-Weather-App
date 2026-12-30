import { Router, type ErrorRequestHandler } from 'express';
import { CallBudgetError, VisitorBudgetError } from '../../service/callBudget.js';
import { LookupBusyError } from '../../service/lookupCache.js';
import WeatherService, { CityNotFoundError } from '../../service/weatherService.js';
import { visitorKey } from '../../visitorAddress.js';
import { limitPerMinute } from './weatherLimit.js';

const router = Router();

// Commas only separate the city, state and country, so a name needs something besides them.
function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 200 && /[^\s,]/.test(value);
}

function coordinate(value: unknown, max: number): number | undefined {
  if (typeof value !== 'number' && !validName(value)) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && Math.abs(n) <= max ? n : undefined;
}

router.get('/locations', limitPerMinute(20), async (req, res) => {
  const query = req.query.q;
  if (!validName(query)) {
    res.status(400).json({ message: 'Enter a city name of up to 200 characters.' });
    return;
  }
  res.json(await WeatherService.searchLocations(query, visitorKey(req)));
});

// Only stops hammering. What a visitor may spend on real weather calls is counted in callBudget.ts.
router.post('/', limitPerMinute(30), async (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      (body.cityName !== undefined && !validName(body.cityName))) {
    res.status(400).json({ message: 'Enter a city or valid coordinates.' });
    return;
  }
  if (body.lat !== undefined || body.lon !== undefined) {
    const lat = coordinate(body.lat, 90);
    const lon = coordinate(body.lon, 180);
    if (lat === undefined || lon === undefined) {
      res.status(400).json({ message: 'Enter valid latitude and longitude.' });
      return;
    }
    res.json(await WeatherService.getWeatherForCoordinates(lat, lon, visitorKey(req)));
    return;
  }
  if (!validName(body.cityName)) {
    res.status(400).json({ message: 'Enter a city name of up to 200 characters.' });
    return;
  }
  res.json(await WeatherService.getWeatherForCity(body.cityName, visitorKey(req)));
});

const weatherError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof CityNotFoundError) {
    res.status(404).json({ message: 'No city found with that name. Check the spelling, or add a state or country, like Howell, MI.' });
    return;
  }
  if (error instanceof LookupBusyError) {
    res.status(503).json({ message: 'Too many searches. Try again shortly.' });
    return;
  }
  if (error instanceof VisitorBudgetError) {
    res.set('Retry-After', String(error.waitSeconds)).status(429).json({ message: error.message });
    return;
  }
  if (error instanceof CallBudgetError) {
    res.status(503).json({ message: error.message });
    return;
  }
  console.error('Weather lookup failed.');
  res.status(502).json({ message: 'Could not load weather. Try again shortly.' });
};
router.use(weatherError);

export default router;
