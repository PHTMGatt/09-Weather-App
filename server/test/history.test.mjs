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
    return node;
  }
  function element(id) {
    if (!elements.has(id)) elements.set(id, createElement());
    return elements.get(id);
  }
  const requests = [];
  const searches = [];
  const document = {
    getElementById: element, querySelector: element, createElement, addEventListener() {},
  };
  const timers = new Map();
  const window = {
    get localStorage() { return storage(); },
    setTimeout(work) { timers.set(timers.size + 1, work); return timers.size; },
    clearTimeout(id) { timers.delete(id); },
  };
  const context = {
    exports: {}, require(id) { assert.ok(id.endsWith('.css')); }, window, document,
    HTMLElement: Element, AbortController, DOMException, get localStorage() { return storage(); },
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
    loading: () => element('search-button').disabled,
    heading: () => element('search-title').textContent,
    input: () => element('search-input').value,
    searches, requests, settle, listOpen: () => !element('location-suggestions').hidden, feedback: () => element('search-feedback').textContent, names: () => rows().map(row => row.children[0].textContent),
    async type(name, { pause }) {
      element('search-input').value = name;
      element('search-input').handlers.input();
      if (pause) await this.pause();
    },
    async pause() {
      for (const [id, work] of [...timers]) { timers.delete(id); void work(); }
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
