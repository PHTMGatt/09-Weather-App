import assert from 'node:assert/strict';
import { test } from 'node:test';
import { provider, weather } from './harness.mjs';

const HOUR = 3600;
const START = Date.UTC(2026, 11, 3) / 1000;

// Like the real forecast: 40 steps of three hours in UTC. The temperature is the step's number.
const steps = (first) => Array.from({ length: 40 }, (_, i) => ({
  dt_txt: new Date((first + i * 3 * HOUR) * 1000).toISOString().replace('T', ' ').slice(0, 19),
  main: { temp: i, humidity: 50 }, wind: { speed: 5 }, weather: [{ icon: '01d', description: 'Clear' }],
}));

for (const [place, offset, first, firstDate] of [
  ['Tokyo', 9, START, 'Thu, Dec 3'],
  ['Los Angeles', -8, START + 21 * HOUR, 'Thu, Dec 3'],
  ['Howell', -5, START + 3 * HOUR, 'Thu, Dec 3'],
  ['Mumbai', 5.5, START + 9 * HOUR, 'Fri, Dec 4'],
  ['Kabul, two steps equally near', 4.5, START, 'Thu, Dec 3'],
]) {
  test(`the five days show midday in the city's own time: ${place}`, async (t) => {
    const list = steps(first);
    t.mock.method(globalThis, 'fetch', async (url) => String(url).includes('/data/2.5/forecast')
      ? Response.json({ city: { name: place, timezone: offset * HOUR }, list })
      : provider(url));
    const reply = await weather({ lat: 10 + offset, lon: 20 });
    assert.equal(reply.status, 200);
    const days = JSON.parse(reply.text).slice(1);
    assert.equal(days.length, 5);
    assert.equal(new Set(days.map((day) => day.date)).size, 5, 'no day twice');
    assert.equal(days[0].date, firstDate);
    for (const day of days) {
      const localHour = ((first / HOUR + day.tempF * 3 + offset) % 24 + 24) % 24;
      assert.ok(Math.abs(localHour - 12) <= 1.5, `${day.date} was read at ${localHour}:00 local time`);
    }
  });
}
