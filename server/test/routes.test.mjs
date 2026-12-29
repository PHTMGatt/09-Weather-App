import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { test, mock } from 'node:test';
import { deferred, locations, nextAddress, provider, request, weather } from './harness.mjs';

// These tests make far more lookups than the free plan allows. limits.test.mjs covers the real limits.
process.env.CALLS_PER_MINUTE = process.env.CALLS_PER_DAY = '1000000';

// Keep any regression to file-backed history away from the real file.
let historyAccess = 0;
for (const method of ['readFile', 'writeFile']) {
  const original = fs[method];
  mock.method(fs, method, function (path, ...args) {
    if (String(path).replaceAll('\\', '/').endsWith('db/db.json')) {
      historyAccess++;
      return Promise.resolve('[]');
    }
    return original.call(this, path, ...args);
  });
}

for (const [name, first, equivalent, count] of [
  ['city', () => weather({ cityName: ' Howell, MI ' }), () => weather({ cityName: 'howell,mi,us' }), 3],
  ['coordinates', () => weather({ lat: 41, lon: -83 }), () => weather({ lat: '41.0', lon: '-83', cityName: 'Other label' }), 2],
  ['suggestions', () => locations('Ann   Arbor'), () => locations(' ann arbor '), 1],
]) {
  test(name + ' shares pending work, caches results and expires them', async (t) => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    let calls = 0;
    const gate = deferred();
    const started = deferred();
    t.mock.method(globalThis, 'fetch', async (url) => {
      calls++;
      started.resolve();
      await gate.promise;
      return provider(url);
    });
    const a = first();
    await started.promise;
    const b = equivalent();
    await new Promise((done) => setImmediate(done));
    gate.resolve();
    const [one, two] = await Promise.all([a, b]);
    assert.equal(one.status, 200);
    assert.equal(two.text, one.text);
    assert.equal(calls, count, 'concurrent provider calls');
    assert.equal((await equivalent()).text, one.text);
    assert.equal(calls, count, 'cached provider calls');
    now += 300_001;
    assert.equal((await first()).status, 200);
    assert.equal(calls, count * 2, 'expired provider calls');
  });
}

test('each route has its own minute limit per address behind one proxy', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const ip = nextAddress();
  const calls = t.mock.method(globalThis, 'fetch', provider);
  for (const [max, known, unknown] of [
    [30, (options) => weather({ lat: 40, lon: 0 }, options), (options) => weather({ lat: 41, lon: 1 }, options)],
    [20, (options) => locations('Paris', options), (options) => locations('Another city', options)],
  ]) {
    for (let i = 0; i < max; i++) {
      assert.equal((await known({ ip: nextAddress() + ', ' + ip })).status, 200);
    }
    const before = calls.mock.callCount();
    const blocked = await unknown({ ip });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers['retry-after']) > 0);
    assert.equal(calls.mock.callCount(), before);
    assert.equal((await known()).status, 200);
  }
  now += 60_001;
  assert.equal((await locations('Paris', { ip })).status, 200);
});

test('provider deadlines abort stalled calls and allow a retry', async (t) => {
  let aborted = false;
  const stalled = t.mock.method(globalThis, 'fetch', (_url, init) => {
    const signal = init?.signal;
    if (!signal) return Promise.reject(new Error('Missing deadline'));
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => {
      aborted = true;
      reject(new Error('Timed out'));
    }, { once: true }));
  });
  // AbortSignal.timeout uses an unreferenced timer.
  let watchdog;
  try {
    const response = await Promise.race([
      locations('Deadline'),
      new Promise((_, reject) => {
        watchdog = setTimeout(() => reject(new Error('Provider deadline did not fire')), 6500);
      }),
    ]);
    assert.equal(response.status, 502);
    assert.ok(aborted);
  } finally {
    clearTimeout(watchdog);
    stalled.mock.restore();
  }
  assert.equal((await locations('Deadline')).status, 200);
});

test('a search never accesses shared history and both old endpoints return 404', async () => {
  const before = historyAccess;
  assert.equal((await weather({ cityName: 'Private search', lat: 42, lon: -80 })).status, 200);
  const read = await request('/api/weather/history');
  const remove = await request('/api/weather/history/fixture', { method: 'DELETE' });
  assert.deepEqual([read.status, remove.status, historyAccess - before], [404, 404, 0]);
});

test('bad weather and suggestion inputs get short 400 replies before any provider call', async (t) => {
  const calls = t.mock.method(globalThis, 'fetch', provider);
  const invalid = [
    undefined, [], {}, { cityName: [] }, { cityName: {} }, { cityName: ' ' },
    { cityName: 'a'.repeat(201) }, { cityName: [], lat: 0, lon: 0 },
    { cityName: 'City', lat: 3 }, { lat: null, lon: false }, { lat: [], lon: {} },
    { lat: '', lon: 2 }, { lat: 91, lon: 0 }, { lat: 0, lon: -181 },
  ];
  for (const body of invalid) assertShort400(await weather(body));
  for (const path of ['?q=a&q=b', '?q%5Bcity%5D=x', '?q=' + 'b'.repeat(201)]) {
    assertShort400(await request('/api/weather/locations' + path));
  }
  for (const raw of ['{', 'x'.repeat(110_000)]) assertShort400(await weather(undefined, { raw }));
  assert.equal(calls.mock.callCount(), 0);
  assert.equal((await weather(undefined, { raw: 'lat=90&lon=-180', type: 'application/x-www-form-urlencoded' })).status, 200);
});

function assertShort400(res) {
  assert.equal(res.status, 400);
  const data = JSON.parse(res.text);
  assert.deepEqual(Object.keys(data), ['message']);
  assert.ok(data.message.length > 0 && data.message.length < 100);
}

test('security headers cover HTML, API and parser errors', async () => {
  for (const res of [await request('/'), await locations('Header city'), await weather(undefined, { raw: '{' })]) {
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['x-frame-options'], 'DENY');
    assert.equal(res.headers['x-powered-by'], undefined);
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.match(res.headers['strict-transport-security'], /^max-age=[1-9]\d*/);
    const policy = Object.fromEntries(res.headers['content-security-policy'].split(';').filter(p => p.trim()).map(p => {
      const [directive, ...sources] = p.trim().split(/\s+/);
      return [directive, sources.sort()];
    }));
    for (const [directive, allowed] of Object.entries({
      'default-src': ["'self'"], 'frame-ancestors': ["'none'"], 'object-src': ["'none'"],
      'style-src': ["'self'", 'https://fonts.googleapis.com'],
      'font-src': ["'self'", 'https://fonts.gstatic.com'],
      'img-src': ["'self'"],
    })) assert.deepEqual(policy[directive], allowed.sort());
    for (const directive of ['script-src', 'connect-src']) {
      assert.deepEqual(policy[directive] ?? policy['default-src'], ["'self'"]);
    }
  }
});

test('provider replies and transport diagnostics stay out of replies and logs', async (t) => {
  const logs = [];
  for (const method of ['log', 'warn', 'error', 'info', 'debug']) {
    t.mock.method(console, method, (...args) => logs.push(args.join(' ')));
  }
  for (const [index, fail] of [
    () => Response.json({ message: 'provider fixture detail' }, { status: 401 }),
    (url) => { throw new Error('transport fixture detail ' + url); },
  ].entries()) {
    const stub = t.mock.method(globalThis, 'fetch', fail);
    for (const res of [await locations('Failure' + index), await weather({ lat: 2 + index, lon: 7 })]) {
      assert.equal(res.status, 502);
      assert.ok(!/fixture|appid|\bat \S+|openweathermap/i.test(res.text));
    }
    stub.mock.restore();
  }
  assert.ok(!/fixture|appid|openweathermap/i.test(logs.join(' ')));
});

test('the result cache evicts old entries when full', async (t) => {
  const calls = t.mock.method(globalThis, 'fetch', provider);
  for (let i = 0; i <= 256; i++) assert.equal((await locations('Cache ' + i)).status, 200);
  const before = calls.mock.callCount();
  await locations('Cache 256');
  assert.equal(calls.mock.callCount(), before);
  await locations('Cache 0');
  assert.equal(calls.mock.callCount(), before + 1);
});

test('a full address list keeps its limits, then forgets the oldest address first', async (t) => {
  let now = Date.now() + 3_600_000;
  t.mock.method(Date, 'now', () => now);
  const first = nextAddress();
  const second = nextAddress();
  for (const ip of [first, second]) {
    for (let i = 0; i < 20; i++) assert.equal((await locations('Limit', { ip })).status, 200);
  }
  for (let i = 2; i < 1024; i++) assert.equal((await locations('Limit')).status, 200);
  assert.equal((await locations('Limit', { ip: first })).status, 429);
  assert.equal((await locations('Limit')).status, 200);
  assert.equal((await locations('Limit', { ip: second })).status, 429);
  assert.equal((await locations('Limit', { ip: first })).status, 200);
  now += 60_001;
  assert.equal((await locations('Limit', { ip: second })).status, 200);
});

test('a valid city search with no match tells the visitor to choose another city', async (t) => {
  t.mock.method(globalThis, 'fetch', () => Response.json([]));
  const result = await weather({ cityName: 'Unlisted city' });
  assert.equal(result.status, 404);
  assert.match(JSON.parse(result.text).message, /No city found.*like Howell, MI/);
});

test('pending lookups are bounded and capacity returns when they finish', async (t) => {
  const full = deferred();
  const release = deferred();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls++;
    if (calls === 32) full.resolve();
    if (calls > 32) release.resolve();
    await release.promise;
    return provider(url);
  });
  const pending = Array.from({ length: 32 }, (_, i) => locations('Pending ' + i));
  try {
    await full.promise;
    assert.equal((await locations('One more')).status, 503);
    assert.equal(calls, 32);
  } finally {
    release.resolve();
    for (const result of await Promise.all(pending)) assert.equal(result.status, 200);
  }
  assert.equal((await locations('One more')).status, 200);
});

test('forecast cards show the calendar date in the city', async (t) => {
  t.mock.method(globalThis, 'fetch', async url => {
    const { pathname, searchParams } = new URL(url);
    const timezone = Number(searchParams.get('lon')) > 0 ? 14 * 3600 : -5 * 3600;
    const data = await provider(url).json();
    if (pathname.endsWith('/forecast')) {
      data.list = Array.from({ length: 40 }, (_, i) => ({
        ...data.list[0], dt_txt: new Date(Date.UTC(2026, 11, 12, i * 3)).toISOString().replace('T', ' ').slice(0, 19),
      }));
    } else Object.assign(data, { timezone, dt: Date.UTC(2026, 11, 12) / 1000 });
    return Response.json(data);
  });
  for (const [lon, date] of [[157, 'Sun, Dec 13'], [-75, 'Sat, Dec 12']]) {
    const reply = await weather({ lat: 2, lon });
    assert.equal(reply.status, 200);
    assert.equal(JSON.parse(reply.text)[1].date, date);
  }
});

const set = (path, value) => (data) => {
  const keys = path.split('.');
  const last = keys.pop();
  keys.reduce((part, key) => part[key], data)[last] = value;
};
const brokenAnswers = [
  ['forecast', 'no midday forecasts', (data) => { for (const item of data.list) item.dt_txt = item.dt_txt.replace('12:', '15:'); }],
  ['forecast', 'one forecast day', (data) => { data.list.length = 1; }],
  ['forecast', 'three forecast days', (data) => { data.list.length = 3; }],
  ...['list.2', 'list.4.main.temp', 'list.0.main.humidity', 'list.1.wind.speed', 'list.3.weather'].map((path) =>
    ['forecast', 'null ' + path, set(path, null)]),
  ...['main.temp', 'main.humidity', 'wind.speed', 'wind', 'weather.0', 'dt', 'timezone'].flatMap((path) => [
    ['weather', 'missing ' + path, set(path, undefined)], ['weather', 'null ' + path, set(path, null)],
  ]),
  ['weather', 'a temperature in words', set('main.temp', '50')],
];

test('an incomplete weather answer is an error and is not kept for the next visitor', async (t) => {
  let broken;
  const answer = async (url) => {
    const data = await provider(url).json();
    if (broken && new URL(url).pathname.endsWith('/' + broken[0])) broken[2](data);
    return Response.json(data);
  };
  t.mock.method(globalThis, 'fetch', answer);
  for (const [i, kind] of brokenAnswers.entries()) {
    broken = kind;
    assert.equal((await weather({ lat: 10, lon: i })).status, 502, kind[1]);
    broken = undefined;
    const next = await weather({ lat: 10, lon: i });
    assert.equal(next.status, 200, kind[1]);
    assert.equal(JSON.parse(next.text).length, 6, kind[1]);
  }
  broken = ['weather', '', set('main.temp', 0)];
  const zero = await weather({ lat: 10, lon: 100 });
  assert.equal(JSON.parse(zero.text)[0].tempF, 0, 'a real 0 degrees is fine');
});

test('an incomplete list of places is an error and is not kept for the next visitor', async (t) => {
  const place = { name: 'Howell', country: 'US', lat: 42, lon: -83 };
  const answers = [{ cod: 401 }, null, [null], [{ ...place, name: undefined }], [{ ...place, lat: null }], [place, { ...place, lon: '-83' }]];
  for (const [i, lookup] of [locations, (cityName) => weather({ cityName })].entries()) {
    for (const [j, answer] of answers.entries()) {
      const name = `Broken place ${i} ${j}`;
      const stub = t.mock.method(globalThis, 'fetch', (url) =>
        url.includes('/direct') ? Response.json(answer) : provider(url));
      assert.equal((await lookup(name)).status, 502, name);
      stub.mock.mockImplementation(provider);
      assert.equal((await lookup(name)).status, 200, name);
      stub.mock.restore();
    }
  }
});

// Needs the built page: run `npm run build` in the project folder first.
test('the home page loads with its own script and stylesheet', async () => {
  const home = await request('/');
  assert.equal(home.status, 200, 'client/dist is missing; build the client first');
  assert.match(home.headers['content-type'], /^text\/html/);
  assert.match(home.text, /id="search-form"/);
  for (const [pattern, type] of [
    [/<script[^>]* src="(\/assets\/[^"]+\.js)"/, /javascript/],
    [/<link[^>]* href="(\/assets\/[^"]+\.css)"/, /^text\/css/],
  ]) {
    const path = home.text.match(pattern)?.[1];
    assert.ok(path, String(pattern));
    const file = await request(path);
    assert.equal(file.status, 200, path);
    assert.match(file.headers['cache-control'], /max-age=31536000, immutable/, 'kept between visits');
    assert.match(file.headers['content-type'], type);
    assert.ok(file.text.length > 1000, path);
  }
});

test('every sky the provider can send has a picture', async () => {
  const icons = new Set((await fs.readFile(new URL('../../client/src/main.ts', import.meta.url), 'utf8'))
    .match(/'\d\d[dn]?': '([a-z-]+)'/g).map((pair) => pair.split("'")[3]));
  assert.equal(icons.size, 11);
  for (const name of icons) {
    const icon = await request(`/icons/${name}.svg`);
    assert.equal(icon.status, 200, name);
    assert.match(icon.headers['content-type'], /svg/, name);
  }
});

test('the built page has no key and asks nobody but this site and the font service', async () => {
  const folder = new URL('../../client/dist/', import.meta.url);
  const files = (await fs.readdir(folder, { recursive: true })).filter((name) => /\.(js|css|html)$/.test(name));
  assert.ok(files.length >= 3);
  const text = (await Promise.all(files.map((name) => fs.readFile(new URL(name.replaceAll('\\', '/'), folder), 'utf8')))).join('\n');
  assert.doesNotMatch(text, /appid|api[_-]?key|\b[0-9a-f]{32}\b/i);
  const hosts = new Set([...text.matchAll(/https?:\/\/([\w.-]+)/g)].map(([, host]) => host));
  hosts.delete('openweathermap.org'); // the credit link in the footer
  hosts.delete('www.w3.org');
  assert.deepEqual([...hosts].sort(), ['fonts.googleapis.com', 'fonts.gstatic.com']);
});
