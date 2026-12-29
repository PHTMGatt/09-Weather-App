import assert from 'node:assert/strict';
import { test } from 'node:test';
import { locations, provider, weather } from './harness.mjs';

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

// Temperatures: the coldest step of a day is its first, the warmest is 3 PM.
const warmestAtThree = (first) => steps(first).map((item, i) => {
  const hour = new Date((first + i * 3 * HOUR) * 1000).getUTCHours();
  return { ...item, pop: hour === 18 ? 0.65 : 0.1, main: { ...item.main, temp: 40 - Math.abs(15 - hour) } };
});
const reply = async (t, list, now, lat) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).includes('/data/2.5/forecast')) return Response.json({ city: { name: 'Howell', timezone: 0 }, list });
    const data = await provider(url).json();
    return Response.json({ ...data, ...now });
  });
  return JSON.parse((await weather({ lat, lon: 30 })).text);
};

test('each day has its high, its low and its chance of rain', async (t) => {
  const [, first] = await reply(t, warmestAtThree(START), {}, 1);
  assert.deepEqual([first.tempF, first.highF, first.lowF, first.rainChance], [37, 40, 25, 65]);
});

test('today counts the weather there is now', async (t) => {
  const [, first] = await reply(t, warmestAtThree(START + 9 * HOUR), { dt: START + 8 * HOUR, main: { temp: 12, humidity: 50 } }, 2);
  assert.deepEqual([first.highF, first.lowF], [40, 12]);
});

test('a last day that ends at midday has no high, low or chance of rain', async (t) => {
  const days = (await reply(t, warmestAtThree(START + 15 * HOUR), {}, 3)).slice(1);
  assert.equal(days[0].highF, 40);
  assert.deepEqual(Object.keys(days[4]).filter((key) => /high|low|rain/.test(key)), []);
  assert.equal(days[4].tempF, 37, 'the midday reading is still there');
});

test('no word about rain or how it feels when the provider sends none', async (t) => {
  const [now, first] = await reply(t, warmestAtThree(START).map(({ pop, ...item }) => item), {}, 4);
  assert.equal('rainChance' in first, false, 'no data is not the same as no rain');
  assert.equal('feelsLikeF' in now, false);
  const [cold] = await reply(t, warmestAtThree(START), { main: { temp: 20, feels_like: 0, humidity: 50 } }, 5);
  assert.equal(cold.feelsLikeF, 0);
});

test('the time is the time in the city', async (t) => {
  const [now] = await reply(t, steps(START), { dt: START + 20 * HOUR + 600, timezone: -5 * HOUR }, 6);
  assert.deepEqual([now.date, now.time], ['Thu, Dec 3', '3:10 PM']);
});

test('a search by name says which place was found', async (t) => {
  t.mock.method(globalThis, 'fetch', (url) => (url.includes('/direct')
    ? Response.json([{ name: 'Tokyo', country: 'JP', lat: 35, lon: 139 }]) : provider(url)));
  const [now] = JSON.parse((await weather({ cityName: 'tokyo' })).text);
  assert.equal(now.place, 'Tokyo, JP');
});

test('a state typed without the comma is found, and costs one more lookup only then', async (t) => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', (url) => {
    if (!url.includes('/direct')) return provider(url);
    asked.push(new URL(url).searchParams.get('q'));
    return Response.json(asked.at(-1).endsWith(',US') ? [{ name: 'Fenton', state: 'Michigan', country: 'US', lat: 42, lon: -83 }] : []);
  });
  assert.equal((await weather({ cityName: 'Fenton  mi' })).status, 200);
  assert.deepEqual(asked, ['Fenton mi', 'Fenton,MI,US']);
  asked.length = 0;
  for (const name of ['Nowhere', 'Nowhere xx', 'Nowhere, XX']) assert.equal((await weather({ cityName: name })).status, 404);
  assert.equal(asked.length, 3);
});

test('a place the provider lists twice is suggested once', async (t) => {
  const paris = { name: 'Paris', state: 'Ile-de-France', country: 'FR', lat: 48.8588, lon: 2.32 };
  t.mock.method(globalThis, 'fetch', () => Response.json([
    paris, { ...paris, lat: 48.8534, lon: 2.3483 }, { name: 'Paris', state: 'Texas', country: 'US', lat: 33.66, lon: -95.55 },
  ]));
  const labels = JSON.parse((await locations('Paris')).text).map(({ label }) => label);
  assert.deepEqual(labels, ['Paris, Ile-de-France, FR', 'Paris, Texas, US']);
});
