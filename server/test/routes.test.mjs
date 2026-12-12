import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import { duplexPair } from 'node:stream';
import { after, test, mock } from 'node:test';
import dotenv from 'dotenv';
import express from 'express';

// Run the application on an in-memory HTTP connection.
process.env.NODE_ENV = 'production';
process.env.API_KEY = 'fixture';
mock.method(dotenv, 'config', () => ({}));
let app;
mock.method(express.application, 'listen', function () { app = this; });
await import('../dist/server.js');
const server = http.createServer(app);
after(() => mock.restoreAll());

let address = 0;
const nextAddress = () => `2001:db8::${(++address).toString(16)}`;
function request(path, { method = 'GET', body, raw, ip = nextAddress(), type = 'application/json' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      path, method, headers: { 'x-forwarded-for': ip, 'content-type': type, connection: 'close' },
      createConnection() {
        const [client, peer] = duplexPair();
        peer.remoteAddress = '127.0.0.1';
        server.emit('connection', peer);
        return client;
      },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (part) => { text += part; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(raw ?? JSON.stringify(body));
  });
}
const weather = (body, options) => request('/api/weather/', { method: 'POST', body, ...options });
const locations = (q, options) => request('/api/weather/locations?q=' + encodeURIComponent(q), options);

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

const current = {
  name: 'Howell', dt: 0, timezone: 0, main: { temp: 50, humidity: 62 },
  wind: { speed: 3 }, weather: [{ icon: '01d', description: 'Clear' }],
};
function provider(url) {
  const { pathname } = new URL(url);
  if (pathname.endsWith('/direct')) return Response.json([{ name: 'Howell', country: 'US', lat: 42, lon: -83 }]);
  if (pathname.endsWith('/forecast')) {
    return Response.json({ city: current, list: [{ ...current, dt_txt: '2026-12-12 12:00:00' }] });
  }
  return Response.json(current);
}
mock.method(globalThis, 'fetch', provider);

for (const [name, first, equivalent, count] of [
  ['city', () => weather({ cityName: ' Howell, MI ' }), () => weather({ cityName: 'howell,mi,us' }), 3],
  ['coordinates', () => weather({ lat: 41, lon: -83 }), () => weather({ lat: '41.0', lon: '-83', cityName: 'Other label' }), 2],
  ['suggestions', () => locations('Ann   Arbor'), () => locations(' ann arbor '), 1],
]) {
  test(name + ' shares pending work, caches results and expires them', async (t) => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    let calls = 0;
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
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

test('both routes share a minute limit per address behind one proxy', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const ip = nextAddress();
  const calls = t.mock.method(globalThis, 'fetch', provider);
  for (let i = 0; i < 30; i++) {
    const options = { ip: nextAddress() + ', ' + ip };
    const res = i % 2 ? await weather({ lat: 40, lon: 0 }, options) : await locations('Paris', options);
    assert.equal(res.status, 200);
  }
  const before = calls.mock.callCount();
  const blocked = await locations('Another city', { ip });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers['retry-after']) > 0);
  assert.equal(calls.mock.callCount(), before);
  assert.equal((await locations('Paris')).status, 200);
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
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.match(res.headers['strict-transport-security'], /^max-age=[1-9]\d*/);
    const policy = Object.fromEntries(res.headers['content-security-policy'].split(';').filter(p => p.trim()).map(p => {
      const [directive, ...sources] = p.trim().split(/\s+/);
      return [directive, sources.sort()];
    }));
    for (const [directive, allowed] of Object.entries({
      'default-src': ["'self'"], 'frame-ancestors': ["'none'"], 'object-src': ["'none'"],
      'style-src': ["'self'", 'https://fonts.googleapis.com', 'https://use.fontawesome.com'],
      'font-src': ["'self'", 'https://fonts.gstatic.com', 'https://use.fontawesome.com'],
      'img-src': ["'self'", 'https://openweathermap.org'],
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

test('a full address table protects existing limits until their windows expire', async (t) => {
  let now = Date.now() + 3_600_000;
  t.mock.method(Date, 'now', () => now);
  const first = nextAddress();
  for (let i = 0; i < 30; i++) assert.equal((await locations('Limit', { ip: first })).status, 200);
  for (let i = 1; i < 1024; i++) assert.equal((await locations('Limit')).status, 200);
  assert.equal((await locations('Limit')).status, 429);
  assert.equal((await locations('Limit', { ip: first })).status, 429);
  now += 60_001;
  assert.equal((await locations('Limit')).status, 200);
});

test('a valid city search with no match tells the visitor to choose another city', async (t) => {
  t.mock.method(globalThis, 'fetch', () => Response.json([]));
  const result = await weather({ cityName: 'Unlisted city' });
  assert.equal(result.status, 502);
  assert.deepEqual(JSON.parse(result.text), { message: 'City not found.' });
});

test('pending lookups are bounded and capacity returns when they finish', async (t) => {
  const full = Promise.withResolvers();
  const release = Promise.withResolvers();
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
