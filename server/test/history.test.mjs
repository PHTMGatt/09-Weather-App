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
  addEventListener(name, handler) { this.handlers[name] = handler; }
  setAttribute() {}
  removeAttribute() {}
  append(...elements) { this.children.push(...elements); }
  replaceChildren(...elements) { this.children = elements; }
  closest(selector) { return this.className.split(' ').includes(selector.slice(1)) ? this : null; }
}

function page(storage) {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  }
  const requests = [];
  const document = {
    getElementById: element, querySelector: element, createElement: () => new Element(), addEventListener() {},
  };
  const window = { get localStorage() { return storage(); } };
  const context = {
    exports: {}, require(id) { assert.ok(id.endsWith('.css')); }, window, document,
    HTMLElement: Element, get localStorage() { return storage(); },
    fetch: async (path) => {
      requests.push(path);
      return Response.json(path === '/api/weather/' ? [{ city: 'Howell' }] : []);
    },
  };
  vm.runInNewContext(outputText, context);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const rows = () => element('history').children.filter(row => row.children.length);
  return {
    requests, settle, feedback: () => element('search-feedback').textContent, names: () => rows().map(row => row.children[0].textContent),
    async search(name) {
      element('search-input').value = name;
      element('search-form').handlers.submit({ preventDefault() {} });
      await settle();
    },
    async click(index, button) {
      element('history').handlers.click({ target: rows()[index].children[button], stopPropagation() {} });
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
