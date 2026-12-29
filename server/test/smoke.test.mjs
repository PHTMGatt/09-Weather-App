import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { provider, server } from './harness.mjs';

const script = fileURLToPath(new URL('../../scripts/smoke.sh', import.meta.url)).replaceAll('\\', '/');
// On Windows a plain `bash` can be the Linux subsystem, which cannot see this server.
const gitBash = 'C:/Program Files/Git/bin/bash.exe';
const bash = process.platform === 'win32' && existsSync(gitBash) ? gitBash : 'bash';

function smoke(site) {
  return new Promise((resolve) => {
    execFile(bash, [script, `http://127.0.0.1:${site.address().port}/`], (error, output) =>
      resolve({ code: error ? error.code : 0, output }));
  });
}

before(() => once(server.listen(0, '127.0.0.1'), 'listening'));
after(() => server.close());

test('the smoke check passes on a working site, and fails when the provider goes down right after', async (t) => {
  const calls = t.mock.method(globalThis, 'fetch', provider);
  const healthy = await smoke(server);
  assert.equal(healthy.code, 0, healthy.output);
  const places = calls.mock.calls.map((call) => new URL(call.arguments[0]).searchParams)
    .map((query) => `${query.get('lat')},${query.get('lon')}`);
  assert.equal((await smoke(server)).code, 0);
  const again = calls.mock.calls.slice(places.length).map((call) => new URL(call.arguments[0]).searchParams)
    .map((query) => `${query.get('lat')},${query.get('lon')}`);
  assert.ok(places.length > 0 && again.length > 0, 'both runs reached the provider');
  assert.ok(!again.some((place) => places.includes(place)), 'each run asks for a new place');

  calls.mock.mockImplementation(async () => { throw new Error('down'); });
  const down = await smoke(server);
  assert.equal(down.code, 1, down.output);
  assert.match(down.output, /FAIL .*search/);
});

test('the smoke check fails on an incomplete answer and on a cut transfer', async (t) => {
  t.mock.method(globalThis, 'fetch', provider);
  let spoil;
  const site = http.createServer((req, res) => {
    if (req.url !== spoil.path) { server.emit('request', req, res); return; }
    const body = spoil.body;
    res.writeHead(200, { 'content-type': spoil.type, 'content-length': body.length + (spoil.cut ? 100 : 0) });
    res.write(body, () => (spoil.cut ? res.destroy() : res.end()));
  });
  await once(site.listen(0, '127.0.0.1'), 'listening');
  t.after(() => site.close());
  const days = (count) => JSON.stringify(Array.from({ length: count }, () => ({ city: 'Howell', tempF: -4.5 })));
  const search = { path: '/api/weather/', type: 'application/json' };
  const home = { path: '/', type: 'text/html' };
  for (const [name, code, spoiled] of [
    ['six days', 0, { ...search, body: days(6) }],
    ['five days, as just after midnight', 0, { ...search, body: days(5) }],
    ['two days', 1, { ...search, body: days(2) }],
    ['no temperatures', 1, { ...search, body: days(6).replaceAll('-4.5', 'null') }],
    ['a cut search answer', 1, { ...search, body: days(6), cut: true }],
    ['a cut home page', 1, { ...home, body: '<form id="search-form">', cut: true }],
    ['another home page', 1, { ...home, body: '<p>Service unavailable</p>' }],
  ]) {
    spoil = spoiled;
    const result = await smoke(site);
    assert.equal(result.code, code, `${name}\n${result.output}`);
  }
});
