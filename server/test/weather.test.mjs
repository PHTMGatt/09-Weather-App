// Run with: npm test (builds first). Uses fake OpenWeather responses; no network, no API key.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';

process.env.API_KEY = 'test-key';
process.env.HISTORY_FILE = path.join(os.tmpdir(), `weather-history-${process.pid}.json`);

const { default: WeatherService } = await import('../dist/service/weatherService.js');
const { default: HistoryService } = await import('../dist/service/historyService.js');

const slot = (dt, temp) => ({
  dt,
  dt_txt: new Date(dt * 1000).toISOString().replace('T', ' ').slice(0, 19),
  main: { temp, humidity: 50 },
  weather: [{ icon: '01d', description: 'clear' }],
  wind: { speed: 5 },
});

// 2026-12-03 00:00 UTC, then 40 three-hour slots (5 days), like the real API.
const START = Date.UTC(2026, 11, 3) / 1000;
const slots = Array.from({ length: 40 }, (_, i) => slot(START + i * 3 * 3600, i));

const fakeFetch = (timezone, nowUnix, geocode = [{ name: 'Testville', lat: 1, lon: 2, country: 'XX' }]) =>
  async (url) => {
    const u = String(url);
    const body = u.includes('/geo/1.0/direct') ? geocode
      : u.includes('/data/2.5/weather') ? {
          name: 'Testville', dt: nowUnix, timezone,
          main: { temp: 70, humidity: 40 }, weather: [{ icon: '01d', description: 'clear' }], wind: { speed: 3 },
        }
      : { city: { name: 'Testville', timezone }, list: slots };
    return new Response(JSON.stringify(body), { status: 200 });
  };


test('forecast skips today and picks the slot nearest local noon (UTC+9)', async () => {
  const tz = 9 * 3600; // Tokyo
  const now = START + 2 * 3600; // 11:00 local on Dec 3
  globalThis.fetch = fakeFetch(tz, now);
  const days = await WeatherService.getWeatherForCity('Testville');
  const forecast = days.slice(1);
  assert.ok(forecast.length >= 4 && forecast.length <= 5);
  assert.equal(forecast[0].date, 'Fri, Dec 4'); // not today (Thu, Dec 3)
  // Local noon in UTC+9 is 03:00 UTC, i.e. slot index 9 on Dec 4 (temp = index).
  assert.equal(forecast[0].tempF, 9);
  assert.equal(new Set(forecast.map((d) => d.date)).size, forecast.length);
});

test('forecast uses local days for a city behind UTC (UTC-8)', async () => {
  const tz = -8 * 3600; // Los Angeles
  const now = START + 20 * 3600; // 12:00 local on Dec 3
  globalThis.fetch = fakeFetch(tz, now);
  const forecast = (await WeatherService.getWeatherForCity('Testville')).slice(1);
  assert.equal(forecast[0].date, 'Fri, Dec 4');
  // Local noon Dec 4 is 20:00 UTC, between slot 14 (11:00 local) and 15 (14:00 local).
  assert.ok([14, 15].includes(forecast[0].tempF));
});

test('unknown city gives a not-found error naming that city', async () => {
  globalThis.fetch = fakeFetch(0, START, []);
  await assert.rejects(WeatherService.getWeatherForCity('Nowhere'), (err) => {
    assert.equal(err.constructor.name, 'NotFoundError');
    assert.match(err.message, /Nowhere/);
    return true;
  });
});

test('concurrent lookups keep their own city in errors', async () => {
  globalThis.fetch = async () => {
    await new Promise((r) => setTimeout(r, 5));
    return new Response('[]', { status: 200 });
  };
  const results = await Promise.allSettled([
    WeatherService.getWeatherForCity('Alpha'),
    WeatherService.getWeatherForCity('Beta'),
  ]);
  assert.match(results[0].reason.message, /Alpha/);
  assert.match(results[1].reason.message, /Beta/);
});

beforeEach(async () => {
  await fs.rm(process.env.HISTORY_FILE, { force: true });
});

test('history: repeat search in another case moves the city to the end, no duplicate', async () => {
  await HistoryService.addCity('London');
  await HistoryService.addCity('Paris');
  const again = await HistoryService.addCity('london');
  const cities = await HistoryService.getCities();
  assert.deepEqual(cities.map((c) => c.name), ['Paris', 'London']);
  assert.equal(again.name, 'London');
});

test('history: remove deletes only that id', async () => {
  const a = await HistoryService.addCity('Oslo');
  await HistoryService.addCity('Rome');
  await HistoryService.removeCity(a.id);
  assert.deepEqual((await HistoryService.getCities()).map((c) => c.name), ['Rome']);
});
