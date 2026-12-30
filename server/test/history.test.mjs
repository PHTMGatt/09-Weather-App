import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = await readFile(new URL('../../client/src/main.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});

class Element {
  dataset = {};
  children = [];
  handlers = {};
  value = '';
  textContent = '';
  className = '';
  hidden = true;
  addEventListener(name, handler) { this.handlers[name] = handler; }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [
      ...(child.closest(selector) ? [child] : []), ...child.querySelectorAll(selector),
    ]);
  }
  classList = { toggle() {}, remove() {} };
  scrollIntoView() {}
  setAttribute() {}
  removeAttribute() {}
  append(...elements) { this.children.push(...elements); }
  replaceChildren(...elements) { this.children = elements; }
  closest(selector) { return this.className.split(' ').includes(selector.slice(1)) ? this : null; }
}

function page(storage, suggest = async () => Response.json([]), forecast = () => Response.json([{ city: 'Howell' }])) {
  const elements = new Map();
  let focused;
  function createElement() {
    const node = new Element();
    node.focus = () => { focused = node; };
    node.blur = () => { if (focused === node) focused = undefined; };
    return node;
  }
  function element(id) {
    if (!elements.has(id)) elements.set(id, createElement());
    return elements.get(id);
  }
  const requests = [];
  const searches = [];
  const events = {};
  const document = {
    getElementById: element, createElement, addEventListener: (name, handler) => { events[name] = handler; },
  };
  const timers = new Map();
  let now = 0;
  let timerId = 0;
  const window = {
    get localStorage() { return storage(); },
    setTimeout(work, ms) { timers.set(++timerId, { work, due: now + ms }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    matchMedia: () => ({ matches: false }),
  };
  const context = {
    exports: {}, require(id) { assert.ok(id.endsWith('.css')); }, window, document,
    HTMLElement: Element, AbortController, AbortSignal, DOMException, get localStorage() { return storage(); },
    fetch: async (path, options) => {
      requests.push(path);
      if (path.startsWith('/api/weather/locations')) return suggest(options.signal);
      assert.equal(path, '/api/weather/');
      const body = JSON.parse(options.body);
      searches.push(body);
      return forecast(body);
    },
  };
  vm.runInNewContext(outputText, context);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const rows = () => element('history').children.filter(row => row.children.length);
  return {
    element, title: () => document.title,
    async open() { events.DOMContentLoaded(); await settle(); },
    loading: () => element('search-button').disabled,
    heading: () => element('search-title').textContent,
    input: () => element('search-input').value,
    searches, requests, settle, listOpen: () => !element('location-suggestions').hidden, feedback: () => element('search-feedback').textContent, names: () => rows().map(row => row.children[0].textContent),
    async type(name, { pause }) {
      element('search-input').value = name;
      element('search-input').handlers.input();
      if (pause) await this.pause();
    },
    async pause(ms = 60_000) {
      now += ms;
      for (const [id, { work, due }] of [...timers]) {
        if (due <= now) { timers.delete(id); void work(); }
      }
      await settle();
    },
    async key(key) {
      let prevented = false;
      const input = element('search-input');
      input.handlers.keydown({ key, preventDefault() { prevented = true; } });
      if (key === 'Enter' && !prevented) await this.search(input.value);
      await settle();
    },
    async pick(index) {
      const list = element('location-suggestions');
      list.handlers.click({ target: list.children[index] });
      await settle();
    },
    async search(name) {
      element('search-input').value = name;
      element('search-form').handlers.submit({ preventDefault() {} });
      await settle();
    },
    focusedControl() {
      if (focused === element('search-input')) return 'search';
      return rows().find(row => row.children[1] === focused)?.children[0].textContent;
    },
    async click(index, button, detail = 1) {
      const target = rows()[index].children[button];
      target.focus();
      element('history').handlers.click({ target, detail, stopPropagation() {} });
      await settle();
    },
  };
}

function browserStorage(initial = null) {
  let value = initial;
  return () => ({ getItem: () => value, setItem: (_key, data) => { value = data; } });
}

test('search, reload, repeat and delete affect only this browser', async () => {
  const storage = browserStorage();
  const first = page(storage);
  await first.search('Howell');
  await first.search('Detroit');
  await first.search('Detroit');
  assert.deepEqual(first.names(), ['Detroit', 'Howell']);
  const second = page(browserStorage());
  const reopened = page(storage);
  await reopened.settle();
  assert.deepEqual(second.names(), []);
  assert.deepEqual(reopened.names(), ['Detroit', 'Howell']);
  await reopened.click(1, 0);
  assert.deepEqual(reopened.requests, ['/api/weather/']);
  await reopened.click(0, 1);
  const final = page(storage);
  await final.settle();
  assert.deepEqual(final.names(), ['Howell']);
  assert.ok([...first.requests, ...second.requests, ...reopened.requests, ...final.requests]
    .every(path => path === '/api/weather/'));
});

test('blocked, full and damaged storage still allow a search and delete', async () => {
  for (const storage of [
    () => { throw new Error('Storage blocked'); },
    () => ({ getItem: () => null, setItem() { throw new Error('Storage full'); } }),
    browserStorage('{'), browserStorage('{}'), browserStorage('[null,{},42]'),
  ]) {
    const view = page(storage);
    await view.search('Howell');
    assert.deepEqual(view.names(), ['Howell']);
    await view.click(0, 1);
    assert.deepEqual(view.names(), []);
  }
});

test('a removal that could not be saved says it may come back', async () => {
  const saved = JSON.stringify(['Howell', 'Detroit']);
  const full = page(() => ({ getItem: () => saved, setItem() { throw new Error('Storage full'); } }));
  await full.settle();
  await full.click(0, 1);
  assert.deepEqual(full.names(), ['Howell']);
  assert.match(full.feedback(), /may come back/);

  const working = page(browserStorage(saved));
  await working.settle();
  await working.click(0, 1);
  assert.equal(working.feedback(), 'Search removed.');
});

test('the browser saves only its 50 most recent distinct searches', async () => {
  const storage = browserStorage();
  const view = page(storage);
  for (let i = 0; i <= 50; i++) await view.search('Town ' + i);
  const reopened = page(storage);
  await reopened.settle();
  assert.equal(reopened.names().length, 50);
  assert.equal(reopened.names().at(-1), 'Town 1');
});

test('a search is not covered by suggestions that arrive after it', async () => {
  const detroit = () => Response.json([{ name: 'Detroit', state: 'Michigan', country: 'US', lat: 42, lon: -83 }]);
  const waiting = page(browserStorage(), async () => detroit());
  await waiting.type('Detroit', { pause: true });
  assert.ok(waiting.listOpen(), 'a pause in typing opens the list');

  const quick = page(browserStorage(), async () => detroit());
  await quick.type('Detroit', { pause: false });
  await quick.search('Detroit');
  await quick.pause();
  assert.equal(quick.listOpen(), false, 'searched before the list was asked for');

  let answer;
  const slow = page(browserStorage(), (signal) => new Promise((resolve, reject) => {
    answer = () => resolve(detroit());
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  await slow.type('Detroit', { pause: true });
  await slow.search('Detroit');
  answer();
  await slow.settle();
  assert.equal(slow.listOpen(), false, 'searched while the list was on its way');
});

test('history reopens the exact coordinates picked from autocomplete', async () => {
  const storage = browserStorage();
  const place = { name: 'Paris', country: 'US', label: 'Paris, US', lat: 33.66, lon: -95.55 };
  const first = page(storage, async () => Response.json([place]));
  await first.type('Paris', { pause: true });
  await first.pick(0);
  const expected = { cityName: place.label, lat: place.lat, lon: place.lon };
  assert.deepEqual(first.searches, [expected]);
  const reopened = page(storage);
  await reopened.click(0, 0);
  assert.deepEqual(reopened.searches, [expected]);
  const other = page(browserStorage());
  await other.search(place.label);
  assert.deepEqual(other.searches, [{ cityName: place.label }]);
});

test('Enter searches the edited text after a suggestion was highlighted', async () => {
  const city = { label: 'Detroit, US', name: 'Detroit', country: 'US', lat: 42, lon: -83 };
  const view = page(browserStorage(), async () => Response.json([city]));
  await view.type('Det', { pause: true });
  await view.key('ArrowDown');
  await view.type('Denver', { pause: false });
  await view.key('Enter');
  assert.deepEqual(view.searches, [{ cityName: 'Denver' }]);
  assert.equal(view.listOpen(), false);
});

test('only the latest weather search changes the page and history', async () => {
  for (const olderFirst of [true, false]) {
    for (const fails of [true, false]) {
      const pending = new Map();
      const view = page(browserStorage(), undefined, ({ cityName }) =>
        new Promise(resolve => pending.set(cityName, resolve)));
      await view.search('Older');
      await view.search('Latest');
      const older = () => pending.get('Older')(fails
        ? Response.json({ message: 'Earlier error' }, { status: 502 })
        : Response.json([{ city: 'Older' }]));
      const latest = () => pending.get('Latest')(Response.json([{ city: 'Latest' }]));
      if (olderFirst) {
        older();
        await view.settle();
        assert.equal(view.loading(), true, 'latest search is still loading');
        assert.match(view.feedback(), /Loading weather for Latest/);
        assert.deepEqual(view.names(), []);
        assert.equal(view.heading(), '');
        latest();
      } else {
        latest();
        await view.settle();
        older();
      }
      await view.settle();
      assert.equal(view.loading(), false);
      assert.equal(view.input(), 'Latest');
      assert.equal(view.feedback(), 'Weather updated for Latest.');
      assert.match(view.heading(), /Today in Latest/);
      assert.deepEqual(view.names(), ['Latest']);
    }
  }
});

test('reopening the oldest city keeps it saved without moving its row', async () => {
  const names = Array.from({ length: 50 }, (_, i) => 'Town ' + i);
  const storage = browserStorage(JSON.stringify(names));
  const view = page(storage);
  await view.click(49, 0);
  assert.deepEqual(view.names(), [...names].reverse());
  const reopened = page(storage);
  await reopened.search('New town');
  assert.equal(reopened.names().at(-1), 'Town 0');
  assert.equal(reopened.names().length, 50);
  assert.equal(reopened.names().includes('Town 1'), false);
  assert.deepEqual(page(storage).names(), reopened.names());
});

test('keyboard removal focuses the next row, previous row or search field', async () => {
  const view = page(browserStorage(JSON.stringify(['First', 'Second', 'Third'])));
  await view.click(1, 1, 0);
  assert.equal(view.focusedControl(), 'First');
  await view.click(1, 1, 0);
  assert.equal(view.focusedControl(), 'Third');
  await view.click(0, 1, 0);
  assert.equal(view.focusedControl(), 'search');
});

const detroitList = () => Response.json([{ name: 'Detroit', state: 'Michigan', country: 'US', lat: 42, lon: -83 }]);

test('typing at any steady pace asks for few suggestions and still ends with the list', async () => {
  for (const [gap, most] of [[200, 1], [400, 1], [700, 2], [1000, 3], [2000, 4]]) {
    const view = page(browserStorage(), async () => detroitList());
    for (const city of ['San Francisco', 'Los Angeles', 'Chicago', 'Grand Rapids', 'Traverse City']) {
      const before = view.requests.length;
      for (let end = 1; end <= city.length; end++) {
        await view.type(city.slice(0, end), { pause: false });
        await view.pause(gap);
      }
      await view.pause(4000);
      const label = `${city}, one letter every ${gap} ms`;
      assert.ok(view.listOpen(), label);
      assert.equal(view.requests.at(-1), '/api/weather/locations?q=' + encodeURIComponent(city), label);
      const asked = view.requests.length - before;
      assert.ok(asked <= most, `${label}: asked ${asked} times`);
      await view.search(city);
    }
  }
});

test('a search or an empty box starts the next city with the short wait', async () => {
  const view = page(browserStorage(), async () => detroitList());
  for (const startAgain of [() => view.search('Detroit'), () => view.type('', { pause: false })]) {
    for (const text of ['De', 'Det', 'Detr', 'Detro']) await view.type(text, { pause: true });
    await startAgain();
    await view.type('Detroit', { pause: false });
    await view.pause(499);
    assert.equal(view.listOpen(), false);
    await view.pause(1);
    assert.equal(view.listOpen(), true);
  }
});

test('paused suggestions say so, and searching still works', async () => {
  let paused = true;
  const view = page(browserStorage(), async () =>
    paused ? Response.json({ message: 'Busy' }, { status: 503 }) : detroitList());
  await view.type('Detroit', { pause: true });
  assert.equal(view.listOpen(), false);
  assert.match(view.feedback(), /suggestions are paused/i);
  assert.match(view.feedback(), /search/i);
  paused = false;
  await view.type('Detroi', { pause: true });
  assert.ok(view.listOpen());
  assert.equal(view.feedback(), '', 'the message goes away when suggestions are back');
  paused = true;
  await view.type('Detroit', { pause: true });
  await view.search('Detroit');
  assert.equal(view.feedback(), 'Weather updated for Detroit.');
});

function heldForecast() {
  const waiting = [];
  return {
    forecast: ({ cityName }) => new Promise(resolve => waiting.push({ cityName, resolve })),
    answer() {
      const { cityName, resolve } = waiting.shift();
      resolve(Response.json([{ city: cityName }]));
    },
  };
}

test('a search removed while it loads stays removed', async () => {
  const storage = browserStorage(JSON.stringify(['Detroit']));
  const held = heldForecast();
  const view = page(storage, undefined, held.forecast);
  await view.click(0, 0);
  await view.click(0, 1);
  held.answer();
  await view.settle();
  assert.deepEqual(view.names(), []);
  assert.deepEqual(page(storage).names(), []);
  assert.match(view.heading(), /Today in Detroit/, 'the weather asked for is still shown');

  await view.search('Detroit');
  held.answer();
  await view.settle();
  assert.deepEqual(view.names(), ['Detroit'], 'searching it again saves it again');
});

test('a reply does not overwrite what was typed while it loaded', async () => {
  const held = heldForecast();
  const view = page(browserStorage(), undefined, held.forecast);
  await view.search('Detroit');
  await view.type('Denver', { pause: false });
  held.answer();
  await view.settle();
  assert.equal(view.input(), 'Denver');
  assert.deepEqual(view.names(), ['Detroit']);
});

test('options that no longer match the typed text cannot be picked', async () => {
  const city = { label: 'Detroit, US', name: 'Detroit', country: 'US', lat: 42, lon: -83 };
  const changed = page(browserStorage(), async () => Response.json([city]));
  await changed.type('Det', { pause: true });
  await changed.type('Denver', { pause: false });
  assert.equal(changed.listOpen(), false);
  await changed.key('ArrowDown');
  await changed.key('Enter');
  assert.deepEqual(changed.searches, [{ cityName: 'Denver' }]);

  const narrowed = page(browserStorage(), async () => Response.json([city]));
  await narrowed.type('Det', { pause: true });
  await narrowed.type('detr', { pause: false });
  assert.ok(narrowed.listOpen(), 'an option that still matches stays');
  await narrowed.key('ArrowDown');
  await narrowed.key('Enter');
  assert.deepEqual(narrowed.searches, [{ cityName: 'Detroit, US', lat: 42, lon: -83 }]);
});

const now = (city, more = {}) => ({
  city, date: 'Tue, Dec 29', time: '3:10 PM', icon: '04d', iconDescription: 'overcast clouds', tempF: 35.6, windSpeed: 6, humidity: 58, ...more,
});

test('opening the page shows the last city again without touching the box or the list', async () => {
  const saved = JSON.stringify([
    { cityName: 'Detroit', order: 1 }, { cityName: 'Paris, Texas, US', order: 0, location: { lat: 33.66, lon: -95.55 } },
  ]);
  const view = page(browserStorage(saved), undefined, () => Response.json([now('Paris')]));
  await view.open();
  assert.deepEqual(view.searches, [{ cityName: 'Paris, Texas, US', lat: 33.66, lon: -95.55 }], 'the one opened last');
  assert.equal(view.heading(), 'Today in Paris');
  assert.deepEqual([view.input(), view.feedback()], ['', '']);
  assert.deepEqual(view.names(), ['Detroit', 'Paris, Texas, US']);

  const firstVisit = page(browserStorage());
  await firstVisit.open();
  assert.deepEqual(firstVisit.requests, [], 'a first visit costs no weather calls');
});

test('a search can start while the last city is still loading, and wins', async () => {
  const waiting = new Map();
  const view = page(browserStorage(JSON.stringify(['Detroit'])), undefined, ({ cityName }) =>
    new Promise(resolve => waiting.set(cityName, () => resolve(Response.json([now(cityName)])))));
  await view.open();
  assert.ok(!view.loading(), 'the Search button stays usable');
  await view.search('Howell');
  waiting.get('Howell')();
  await view.settle();
  waiting.get('Detroit')();
  await view.settle();
  assert.equal(view.heading(), 'Today in Howell');
});

test('the weather names the place that was searched, not a district of it', async () => {
  const view = page(browserStorage(), undefined, () => Response.json([now('Chiyoda', { place: 'Tokyo, JP' })]));
  await view.search('tokyo');
  assert.equal(view.heading(), 'Today in Tokyo');
  assert.equal(view.element('today-when').textContent, 'JP · Tue, Dec 29, 3:10 PM local time');
  assert.equal(view.element('temp').textContent, '36°F');
  assert.equal(view.element('sky').textContent, 'Overcast clouds');
  assert.equal(view.title(), '36°F in Tokyo · Weather Dashboard');
});

test('a day card shows only what the forecast really has', async () => {
  const text = (node) => [node.textContent, ...node.children.map(text)].join('').replace(/\s+/g, ' ');
  const days = [
    now('Howell', { icon: '13d', highF: 34.4, lowF: 21.6, rainChance: 85 }),
    now('Howell', { icon: '10d', iconDescription: 'light intensity shower rain', highF: 40, lowF: 0, rainChance: 0 }),
    now('Howell', { until: '1 PM' }),
  ];
  const view = page(browserStorage(), undefined, () => Response.json([now('Howell'), ...days]));
  await view.search('Howell');
  const cards = view.element('forecast').querySelectorAll('.forecast-card').map(text);
  assert.match(cards[0], /High 34° low 22°Snow 85%$/);
  assert.match(cards[1], /Light shower rainHigh 40° low 0°Rain 0%$/);
  assert.match(cards[2], /Overcast clouds36°At 1 PM, where the forecast ends$/);
  assert.equal(cards.length, 3);
  assert.match(text(view.element('forecast')), /^Next 3 days/);
});

test('today shows high, low and rain only while there is something left of today', async () => {
  const facts = (view) => view.element('today-details').children.map(({ children: [term, value] }) => `${term.textContent} ${value.textContent}`);
  const day = page(browserStorage(), undefined, () => Response.json([now('Howell', { highF: 35.6, lowF: -0.4, rainChance: 20, feelsLikeF: 29.6 })]));
  await day.search('Howell');
  assert.deepEqual(facts(day), ['High 36°', 'Low 0°', 'Rain 20%', 'Wind 6 mph', 'Humidity 58%']);
  assert.equal(day.element('feels-like').textContent, 'Feels like 30°');
  assert.equal(day.element('today-note').hidden, false);
  const night = page(browserStorage(), undefined, () => Response.json([now('Howell')]));
  await night.search('Howell');
  assert.deepEqual(facts(night), ['Wind 6 mph', 'Humidity 58%']);
  assert.equal(night.element('today-note').hidden, true);
});

test('fewer than five days say why, five days need no words', async () => {
  for (const [count, note] of [[4, true], [5, false]]) {
    const view = page(browserStorage(), undefined, () => Response.json([now('Howell'), ...Array(count).fill(now('Howell'))]));
    await view.search('Howell');
    const notes = view.element('forecast').querySelectorAll('.note').map((one) => one.textContent);
    assert.equal(notes.length === 1 && /four days/.test(notes[0]), note);
  }
});

test('the remove buttons show on request and step back when the list is empty', async () => {
  const view = page(browserStorage(JSON.stringify(['Howell'])));
  const edit = view.element('history-edit');
  const state = () => [edit.hidden, edit.textContent, view.element('history').dataset.editing];
  assert.deepEqual(state(), [false, 'Edit', 'false']);
  edit.handlers.click();
  assert.deepEqual(state(), [false, 'Done', 'true']);
  await view.click(0, 1);
  assert.deepEqual(state(), [true, 'Edit', 'false']);
});

test('without a connection or after a long wait the message says so', async () => {
  for (const [name, message] of [['TypeError', /internet connection/], ['TimeoutError', /took too long/]]) {
    const view = page(browserStorage(), undefined, () => { throw Object.assign(new Error('Failed to fetch'), { name }); });
    await view.search('Howell');
    assert.match(view.feedback(), message);
    assert.equal(view.loading(), false);
    assert.equal(view.element('loading-note').hidden, true);
  }
});

test('a slow answer says the server may be waking up', async () => {
  const held = heldForecast();
  const view = page(browserStorage(), undefined, held.forecast);
  await view.search('Howell');
  assert.equal(view.element('loading-note').textContent, 'Loading Howell…');
  await view.pause(6000);
  assert.match(view.feedback(), /waking up/);
  held.answer();
  await view.settle();
  assert.equal(view.element('loading-note').hidden, true);
  assert.equal(view.feedback(), 'Weather updated for Howell.');
});

test('five recent searches show at once, the rest on request', async () => {
  const names = Array.from({ length: 7 }, (_, i) => 'Town ' + i);
  const view = page(browserStorage(JSON.stringify(names)));
  const shown = () => view.element('history').children.filter(row => !row.hidden).length;
  const more = view.element('history-more');
  assert.deepEqual([shown(), more.hidden, more.textContent], [5, false, 'Show all 7']);
  more.handlers.click();
  assert.deepEqual([shown(), more.textContent], [7, 'Show fewer']);
  more.handlers.click();
  await view.click(0, 1);
  await view.click(0, 1);
  assert.deepEqual([shown(), more.hidden], [5, true]);
});

test('a city is saved once, whatever the capitals', async () => {
  const storage = browserStorage();
  const view = page(storage);
  for (const name of ['Howell', 'Detroit', 'howell', 'HOWELL ']) await view.search(name);
  assert.deepEqual(view.names(), ['Detroit', 'Howell'], 'one entry, as first written, in its place');
  assert.deepEqual(page(storage).names(), ['Detroit', 'Howell'], 'also after a reload');

  const example = page(browserStorage(JSON.stringify(['tokyo'])));
  const button = Object.assign(new Element(), { className: 'example-city', textContent: 'Tokyo' });
  example.element('examples').handlers.click({ target: button });
  await example.settle();
  assert.deepEqual(example.names(), ['tokyo']);

  const both = page(browserStorage(JSON.stringify(['howell', 'Detroit', 'Howell'])));
  await both.search('howell');
  assert.equal(both.names().length, 2, 'two entries from before become one');

  const held = heldForecast();
  const removed = page(browserStorage(JSON.stringify(['tokyo'])), undefined, held.forecast);
  removed.element('examples').handlers.click({ target: button });
  await removed.click(0, 1);
  held.answer();
  await removed.settle();
  assert.deepEqual(removed.names(), [], 'removed while it loads stays removed');
});

test('searching the full name of a saved place goes to that same spot', async () => {
  const saved = JSON.stringify([{ cityName: 'Paris, Texas, US', order: 0, location: { lat: 33.66, lon: -95.55 } }]);
  const view = page(browserStorage(saved));
  await view.search('Paris, Texas, US ');
  await view.search('paris, texas, us');
  assert.deepEqual(view.searches, Array(2).fill({ cityName: 'Paris, Texas, US', lat: 33.66, lon: -95.55 }));
});
