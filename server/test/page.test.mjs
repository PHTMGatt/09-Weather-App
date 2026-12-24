// Opens the built page in a headless browser and searches for a city at every layout size. Build the client first.
// Without Chrome they are skipped, but in CI they fail. CHROME_PATH picks another one.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { request, server } from './harness.mjs';

const chrome = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find((file) => file && existsSync(file));

before(() => once(server.listen(0, '127.0.0.1'), 'listening'));
after(() => { server.close(); server.closeAllConnections(); });

// No window, own profile, no network beyond this computer. The browser closes when the test ends, however it ends.
async function openBrowser(t) {
  assert.ok(chrome, 'no Chrome found');
  const profile = mkdtempSync(path.join(tmpdir(), 'weather-page-'));
  const child = spawn(chrome, [
    '--headless=new', '--remote-debugging-port=0', '--no-first-run', '--disable-gpu', `--user-data-dir=${profile}`,
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ...(process.env.CI ? ['--no-sandbox'] : []),
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const closed = once(child, 'exit');
  const stop = () => child.kill();
  process.once('exit', stop);
  t.after(async () => {
    stop();
    await closed;
    process.off('exit', stop);
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  let log = '';
  const address = await new Promise((resolve, reject) => {
    child.stderr.on('data', (text) => {
      log += text;
      const found = log.match(/DevTools listening on (ws:\S+)/);
      if (found) resolve(found[1]);
    });
    closed.then(() => reject(new Error(`The browser did not start: ${log}`)));
  });
  const socket = new WebSocket(address);
  await once(socket, 'open');
  const waiting = new Map();
  socket.addEventListener('message', ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    if (error) waiting.get(id)?.reject(new Error(error.message)); else waiting.get(id)?.resolve(result);
  });
  let last = 0;
  const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    waiting.set(++last, { resolve, reject });
    socket.send(JSON.stringify({ id: last, method, params, sessionId }));
  });
  const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
  return (method, params) => call(method, params, sessionId);
}

// Runs in the page: search for a city, then measure what the visitor sees.
async function searchAndMeasure() {
  const until = async (get) => {
    for (let i = 0; i < 200; i += 1) {
      const found = get();
      if (found) return found;
      await new Promise((resolve) => { setTimeout(resolve, 50); });
    }
    throw new Error(`Waited too long for ${get}`);
  };
  const input = await until(() => document.readyState === 'complete' && document.querySelector('#search-input'));
  scrollTo(0, 0);
  input.focus();
  input.value = 'Howell';
  document.querySelector('#search-form').requestSubmit();
  await until(() => document.querySelector('#search-feedback').textContent.startsWith('Weather updated'));
  const box = (element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) };
  };
  return {
    cards: [...document.querySelectorAll('.forecast-card')].map(box),
    forecast: box(document.querySelector('#forecast')),
    search: box(document.querySelector('aside')),
    results: box(document.querySelector('#today')),
    page: box(document.querySelector('main')),
    screen: innerHeight,
    scrolled: Math.round(scrollY),
    typing: document.activeElement === input,
    sideways: document.documentElement.scrollWidth - innerWidth,
    icon: document.querySelector('link[rel="icon"]')?.href,
  };
}

for (const [width, height, rows, stacked] of [
  [390, 844, [2, 2, 1], true],
  [844, 390, [5], true],
  [700, 900, [3, 2], true],
  [1024, 768, [3, 2], false],
  [1440, 900, [5], false],
]) {
  test(`a search shows the five days in tidy rows at ${width}×${height}`, { skip: !chrome && !process.env.CI && 'no Chrome found', timeout: 60000 }, async (t) => {
    const send = await openBrowser(t);
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: `(${searchAndMeasure})()`, awaitPromise: true, returnByValue: true });
    assert.equal(exceptionDetails, undefined, exceptionDetails?.exception?.description);
    const seen = result.value;

    const tops = seen.cards.map(({ top }) => top);
    assert.deepEqual([...new Set(tops)].map((top) => tops.filter((other) => other === top).length), rows, 'cards per row');
    assert.ok(new Set(seen.cards.slice(0, rows[0]).map((card) => card.width)).size === 1, 'the cards in a row are equally wide');
    if (rows.at(-1) === 1) assert.equal(seen.cards.at(-1).width, seen.forecast.width, 'the last day fills its row');
    assert.ok(seen.sideways <= 0, 'nothing sticks out sideways');

    if (stacked) {
      assert.equal(seen.search.width, seen.page.width, 'the search panel spans the page');
      assert.equal(seen.forecast.width, seen.page.width, 'the results span the page');
      assert.ok(seen.scrolled > 0 && seen.results.top >= 0 && seen.results.top < seen.screen / 2, `the result is in view (${seen.results.top})`);
      assert.equal(seen.typing, false, 'the phone keyboard closes');
    } else {
      assert.ok(seen.results.left > seen.search.left + seen.search.width, 'the search panel stays beside the results');
      assert.equal(seen.scrolled, 0, 'the page stays put');
    }

    const icon = await request(new URL(seen.icon).pathname);
    assert.equal(icon.status, 200);
    assert.match(icon.headers['content-type'], /svg/, 'the tab icon is a picture');
  });
}
