import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deferred, locations, nextAddress, provider, weather } from './harness.mjs';

// Each test starts two days later, so no limit carries over from the one before.
let day = Math.ceil(Date.now() / 86_400_000) * 86_400_000;
function clock(t) {
  let now = (day += 2 * 86_400_000);
  t.mock.method(Date, 'now', () => now);
  return (ms) => { now += ms; };
}
let city = 0;
const newCity = () => ({ cityName: 'Town ' + ++city });
const message = (res) => JSON.parse(res.text).message;

test('all visitors together stay inside the free plan, 60 calls a minute', async (t) => {
  const wait = clock(t);
  const calls = t.mock.method(globalThis, 'fetch', provider);
  const known = { cityName: 'Known city' };
  assert.equal((await weather(known)).status, 200);
  const replies = [];
  for (let i = 0; i < 40; i++) replies.push(await weather(newCity()));
  assert.equal(calls.mock.callCount(), 60);
  assert.deepEqual([replies[0].status, replies.at(-1).status], [200, 503]);
  assert.match(message(replies.at(-1)), /minute/);
  assert.equal((await weather(known)).status, 200, 'a city already looked up still works');
  wait(59_000);
  assert.equal((await weather(newCity())).status, 503, 'the minute has not passed yet');
  wait(1_001);
  assert.equal((await weather(newCity())).status, 200);
});

test('one visitor alone cannot use up the minute for everyone', async (t) => {
  clock(t);
  const ip = nextAddress();
  const statuses = [];
  for (let i = 0; i < 40; i++) statuses.push((await weather(newCity(), { ip })).status);
  assert.deepEqual([statuses[0], statuses.at(-1)], [200, 429]);
  assert.equal((await weather(newCity())).status, 200);
});

test('typing and searching together leave half of the minute for other visitors', async (t) => {
  const wait = clock(t);
  const calls = t.mock.method(globalThis, 'fetch', provider);
  const ip = nextAddress();
  for (let i = 0; i < 40; i++) await locations(newCity().cityName, { ip });
  assert.equal(calls.mock.callCount(), 15, 'suggestions get half of the visitor\'s share');
  const mine = [];
  for (let i = 0; i < 20; i++) mine.push(await weather(newCity(), { ip }));
  assert.equal(calls.mock.callCount(), 30);
  assert.deepEqual([mine[0].status, mine.at(-1).status], [200, 429]);
  assert.match(message(mine.at(-1)), /minute/);
  assert.equal(mine.at(-1).headers['retry-after'], '60');
  for (let i = 0; i < 10; i++) assert.equal((await weather(newCity())).status, 200, 'others still get 30 calls');
  wait(60_001);
  assert.equal((await weather(newCity(), { ip })).status, 200);
});

test('a visitor\'s share does not start again with the clock minute', async (t) => {
  const wait = clock(t);
  const calls = t.mock.method(globalThis, 'fetch', provider);
  const ip = nextAddress();
  wait(59_000);
  for (let i = 0; i < 10; i++) assert.equal((await weather(newCity(), { ip })).status, 200);
  wait(2_000);
  const refused = await weather(newCity(), { ip });
  assert.deepEqual([refused.status, refused.headers['retry-after'], calls.mock.callCount()], [429, '58', 30]);
});

test('opening saved cities again costs nothing, so it does not end in a refusal', async (t) => {
  clock(t);
  const calls = t.mock.method(globalThis, 'fetch', provider);
  const ip = nextAddress();
  const town = newCity();
  for (let i = 0; i < 25; i++) assert.equal((await weather(town, { ip })).status, 200, `click ${i + 1}`);
  assert.equal(calls.mock.callCount(), 3);
});

test('a burst across a clock minute still counts as one minute', async (t) => {
  const wait = clock(t);
  const calls = t.mock.method(globalThis, 'fetch', provider);
  wait(59_000);
  for (let i = 0; i < 20; i++) assert.equal((await weather(newCity())).status, 200);
  wait(2_000);
  assert.equal((await weather(newCity())).status, 503);
  assert.equal(calls.mock.callCount(), 60);
});

test('the daily limit stops calls until the next day', async (t) => {
  process.env.CALLS_PER_DAY = '9';
  t.after(() => { delete process.env.CALLS_PER_DAY; });
  const wait = clock(t);
  const calls = t.mock.method(globalThis, 'fetch', provider);
  for (let i = 0; i < 3; i++) assert.equal((await weather(newCity())).status, 200);
  wait(3_600_000);
  const refused = await weather(newCity());
  assert.equal(refused.status, 503);
  assert.match(message(refused), /tomorrow/);
  assert.equal(calls.mock.callCount(), 9);
  wait(82_800_000);
  assert.equal((await weather(newCity())).status, 200);
});

test('a limit of 0 turns the calls off, and an unreadable one means the default', async (t) => {
  t.after(() => { delete process.env.CALLS_PER_MINUTE; });
  const wait = clock(t);
  const calls = t.mock.method(globalThis, 'fetch', provider);
  process.env.CALLS_PER_MINUTE = '0';
  assert.equal((await weather(newCity())).status, 503);
  assert.equal(calls.mock.callCount(), 0);
  for (const unreadable of ['', ' ', 'lots', '-1']) {
    process.env.CALLS_PER_MINUTE = unreadable;
    const before = calls.mock.callCount();
    for (let i = 0; i < 21; i++) await weather(newCity());
    assert.equal(calls.mock.callCount() - before, 60, JSON.stringify(unreadable));
    wait(60_001);
  }
});

test('suggestions leave half of the calls for forecasts', async (t) => {
  clock(t);
  const calls = t.mock.method(globalThis, 'fetch', provider);
  for (let i = 0; i < 40; i++) await locations(newCity().cityName);
  assert.equal(calls.mock.callCount(), 30);
  for (let i = 0; i < 10; i++) assert.equal((await weather(newCity())).status, 200);
  assert.equal(calls.mock.callCount(), 60);
});

test('typing cannot use up a visitor\'s searches', async (t) => {
  clock(t);
  const ip = nextAddress();
  const typed = [];
  for (let i = 0; i < 40; i++) typed.push((await locations('Paris', { ip })).status);
  assert.deepEqual([typed[0], typed.at(-1)], [200, 429]);
  assert.equal((await weather({ cityName: 'Paris' }, { ip })).status, 200);
});

async function searchesLeft(options) {
  let count = 0;
  while ((await weather({ cityName: 'Paris' }, options(count))).status === 200) count++;
  return count;
}

test('one IPv6 network counts as one visitor, and IPv4 stays exact', async (t) => {
  clock(t);
  assert.equal(await searchesLeft((i) => ({ ip: '2001:db8:aa:1::' + (i + 1).toString(16) })), 30);
  assert.equal((await weather({ cityName: 'Paris' }, { ip: '2001:db8:aa:2::1' })).status, 200);
  assert.equal(await searchesLeft((i) => ({ ip: i % 2 ? '203.0.113.1' : '::ffff:203.0.113.1' })), 30);
  for (const ip of ['203.0.113.2', '::ffff:203.0.113.3']) {
    assert.equal((await weather({ cityName: 'Paris' }, { ip })).status, 200, ip);
  }
});

const shared = '198.51.100.1';
const visitor = (address, ip = shared) => ({ ip, headers: { 'cf-connecting-ip': address } });

test('on Render each visitor is limited by the address Cloudflare reports', async (t) => {
  process.env.RENDER = 'true';
  t.after(() => { delete process.env.RENDER; });
  clock(t);
  assert.equal(await searchesLeft(() => visitor('192.0.2.1')), 30);
  assert.equal((await weather({ cityName: 'Paris' }, visitor('192.0.2.2'))).status, 200);
  assert.equal((await weather({ cityName: 'Paris' }, visitor('192.0.2.1', '198.51.100.9'))).status, 429,
    'a new forwarded address is not a new allowance');
});

test('the Cloudflare header is ignored when it is malformed or the site is not on Render', async (t) => {
  t.after(() => { delete process.env.RENDER; });
  clock(t);
  assert.equal(await searchesLeft((i) => visitor('192.0.2.' + (i + 1), '198.51.100.2')), 30);
  process.env.RENDER = 'true';
  for (const [i, bad] of ['nonsense', '192.0.2.1, 192.0.2.2', ''].entries()) {
    const ip = '198.51.100.' + (i + 3);
    assert.equal(await searchesLeft(() => visitor(bad, ip)), 30);
    assert.equal((await weather({ cityName: 'Paris' }, { ip })).status, 429, 'counted under the forwarded address');
  }
});

test('a flood of addresses cannot turn a new visitor away', async (t) => {
  clock(t);
  for (let i = 0; i < 1100; i++) assert.equal((await locations('Paris')).status, 200);
});

test('a city of only commas is refused before any provider call', async (t) => {
  clock(t);
  const calls = t.mock.method(globalThis, 'fetch', provider);
  for (const empty of [',', ' , ,']) {
    assert.equal((await weather({ cityName: empty })).status, 400);
    assert.equal((await locations(empty)).status, 400);
  }
  assert.equal(calls.mock.callCount(), 0);
});

test('a joined city search can use its own visitor allowance', async (t) => {
  clock(t);
  process.env.CALLS_PER_MINUTE = '6';
  t.after(() => { delete process.env.CALLS_PER_MINUTE; });
  const ip = nextAddress();
  assert.equal((await weather({ lat: 1, lon: 3 }, { ip })).status, 200);
  const started = deferred();
  const gate = deferred();
  const calls = t.mock.method(globalThis, 'fetch', async url => {
    started.resolve();
    await gate.promise;
    return provider(url);
  });
  const city = newCity();
  const first = weather(city, { ip });
  await started.promise;
  const others = [weather(city), weather(city)];
  await new Promise(resolve => setImmediate(resolve));
  gate.resolve();
  const results = await Promise.all([first, ...others]);
  assert.deepEqual(results.map(res => res.status), [429, 200, 200]);
  assert.equal(calls.mock.callCount(), 4, 'the waiting visitors share one retry');
  assert.equal((await weather(newCity())).status, 503, 'the total minute limit still holds');
  assert.equal(calls.mock.callCount(), 4);
});

test('one visitor does not switch off another visitor\'s suggestions', async (t) => {
  const wait = clock(t);
  const calls = t.mock.method(globalThis, 'fetch', provider);
  const typing = async (ip) => { for (let i = 0; i < 20; i++) await locations(newCity().cityName, { ip }); };
  const searching = async (ip) => { for (let i = 0; i < 20; i++) await weather(newCity(), { ip }); };
  for (const actions of [[searching], [typing], [typing, searching], [searching, typing]]) {
    const before = calls.mock.callCount();
    const ip = nextAddress();
    for (const act of actions) await act(ip);
    assert.ok(calls.mock.callCount() - before <= 30, 'one visitor gets at most half');
    assert.equal((await locations(newCity().cityName)).status, 200);
    assert.equal((await weather(newCity())).status, 200);
    wait(60_001);
  }
});

test('forecasts do not switch off suggestions for the day', async (t) => {
  process.env.CALLS_PER_DAY = '6';
  t.after(() => { delete process.env.CALLS_PER_DAY; });
  const wait = clock(t);
  const calls = t.mock.method(globalThis, 'fetch', provider);
  assert.equal((await weather(newCity())).status, 200);
  wait(61_000);
  for (const status of [200, 200, 200, 503]) assert.equal((await locations(newCity().cityName)).status, status);
  assert.equal(calls.mock.callCount(), 6);
});

test('one visitor alone cannot use up the day for everyone', async (t) => {
  process.env.CALLS_PER_DAY = '24';
  t.after(() => { delete process.env.CALLS_PER_DAY; });
  const wait = clock(t);
  const calls = t.mock.method(globalThis, 'fetch', provider);
  const ip = nextAddress();
  for (let i = 0; i < 8; i++) await locations(newCity().cityName, { ip });
  assert.equal(calls.mock.callCount(), 6, 'a quarter of the day for suggestions');
  let last;
  for (let i = 0; i < 5; i++) {
    wait(61_000);
    last = await weather(newCity(), { ip });
  }
  assert.equal(calls.mock.callCount(), 12, 'half of the day in all');
  assert.equal(last.status, 429);
  assert.match(message(last), /tomorrow/);
  assert.equal(Number(last.headers['retry-after']), 86_400 - 5 * 61);
  assert.equal((await locations(newCity().cityName)).status, 200);
  assert.equal((await weather(newCity())).status, 200);
  wait(86_400_000);
  assert.equal((await weather(newCity(), { ip })).status, 200);
});
