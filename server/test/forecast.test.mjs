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

const forecastFor = async (t, list, now, lat) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (String(url).includes('/data/2.5/forecast')) return Response.json({ list });
    return Response.json({ ...await provider(url).json(), ...now });
  });
  const reply = await weather({ lat, lon: 30 });
  assert.equal(reply.status, 200);
  return JSON.parse(reply.text);
};

// The time is the city's own. The forecast starts at the next step of three hours in UTC, as the real one does.
for (const [i, [place, zone, hour, days, until]] of [
  ['Tokyo, morning', 9, 8, 5, '6 AM'],
  ['Tokyo, late evening', 9, 23.5, 5, undefined],
  ['San Francisco, morning', -8, 9, 5, '7 AM'],
  ['San Francisco, afternoon', -8, 15, 5, '1 PM'],
  ['Howell, late morning', -5, 11.5, 5, '10 AM'],
  ['Howell, evening', -5, 19, 5, undefined],
  ['Mumbai, afternoon', 5.5, 13, 5, '11:30 AM'],
  ['London, just after midnight', 0, 0.5, 4, undefined],
  ['Kiribati, a day ahead', 14, 12, 5, '11 AM'],
].entries()) {
  test(`today on top, then the next days in the city's own time: ${place}`, async (t) => {
    const dt = START + (hour - zone) * HOUR;
    const list = steps(Math.ceil(dt / (3 * HOUR)) * 3 * HOUR);
    const [now, ...next] = await forecastFor(t, list, { dt, timezone: zone * HOUR }, 20 + i);
    assert.equal(now.date, 'Thu, Dec 3');
    assert.deepEqual(next.map(({ date }) => date), ['Fri, Dec 4', 'Sat, Dec 5', 'Sun, Dec 6', 'Mon, Dec 7', 'Tue, Dec 8'].slice(0, days));
    assert.deepEqual(next.map((day) => day.until), [...Array(days - 1).fill(undefined), until]);
    for (const day of next.filter((one) => !one.until)) {
      const [, date, time] = list[day.tempF].dt_txt.match(/(\S+) (\d+)/);
      const localHour = ((Number(time) + zone) % 24 + 24) % 24;
      assert.ok(Math.abs(localHour - 12) <= 1.5, `${day.date} was read at ${localHour}:00 (${date})`);
    }
  });
}

// Temperatures: the coldest step of a day is its first, the warmest is 3 PM.
const warmestAtThree = (first) => steps(first).map((item, i) => {
  const hour = new Date((first + i * 3 * HOUR) * 1000).getUTCHours();
  return { ...item, pop: hour === 18 ? 0.65 : 0.1, main: { ...item.main, temp: 40 - Math.abs(15 - hour) } };
});

test('each day has its high, its low and its chance of rain', async (t) => {
  const [, first] = await forecastFor(t, warmestAtThree(START), { dt: START }, 1);
  assert.deepEqual([first.tempF, first.highF, first.lowF, first.rainChance], [37, 40, 25, 65]);
});

test('today has the high, low and rain that are still to come, counting the weather now', async (t) => {
  const [now] = await forecastFor(t, warmestAtThree(START + 9 * HOUR), { dt: START + 8 * HOUR, main: { temp: 12, humidity: 50 } }, 2);
  assert.deepEqual([now.tempF, now.highF, now.lowF, now.rainChance], [12, 40, 12, 65]);
  const [late] = await forecastFor(t, warmestAtThree(START + 24 * HOUR), { dt: START + 22 * HOUR }, 7);
  assert.deepEqual(Object.keys(late).filter((key) => /high|low|rain/.test(key)), [], 'nothing is left of today');
});

test('a day the forecast does not finish shows its last reading and no high, low or rain', async (t) => {
  const days = (await forecastFor(t, warmestAtThree(START + 15 * HOUR), { dt: START + 13 * HOUR }, 3)).slice(1);
  assert.equal(days[3].highF, 40);
  assert.deepEqual(Object.keys(days[4]).filter((key) => /high|low|rain/.test(key)), []);
  assert.deepEqual([days[4].tempF, days[4].until], [37, '12 PM']);
});

test('a step from before midnight that is still in the answer is not a day of its own', async (t) => {
  const [now, first] = await forecastFor(t, steps(START - 3 * HOUR), { dt: START + 60 }, 8);
  assert.deepEqual([now.date, first.date], ['Thu, Dec 3', 'Fri, Dec 4']);
});

test('no word about rain or how it feels when the provider sends none', async (t) => {
  const [now, first] = await forecastFor(t, warmestAtThree(START).map(({ pop, ...item }) => item), { dt: START }, 4);
  assert.equal('rainChance' in first, false, 'no data is not the same as no rain');
  assert.equal('feelsLikeF' in now, false);
  const [cold] = await forecastFor(t, warmestAtThree(START), { dt: START, main: { temp: 20, feels_like: 0, humidity: 50 } }, 5);
  assert.equal(cold.feelsLikeF, 0);
});

test('the time is the time in the city', async (t) => {
  const [now] = await forecastFor(t, steps(START), { dt: START + 20 * HOUR + 600, timezone: -5 * HOUR }, 6);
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
