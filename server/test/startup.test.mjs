import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const server = fileURLToPath(new URL('../dist/server.js', import.meta.url));

// Starts the real server in an empty folder, so it cannot pick up a local .env file.
async function start(t, key) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'weather-start-'));
  const env = { ...process.env, PORT: '0', API_KEY: key };
  if (key === undefined) delete env.API_KEY;
  const child = spawn(process.execPath, [server], { cwd, env });
  t.after(async () => {
    if (child.exitCode === null) {
      const closed = new Promise((done) => child.once('close', done));
      child.kill();
      await closed;
    }
    await rm(cwd, { recursive: true });
  });
  let output = '';
  return new Promise((resolve) => {
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (part) => {
        output += part;
        if (output.includes('Listening')) resolve({ listening: true, output });
      });
    }
    child.on('close', (code) => resolve({ listening: false, code, output }));
  });
}

for (const [name, key] of [['missing', undefined], ['empty', ''], ['blank', '  ']]) {
  test(`the server refuses to start with a ${name} API_KEY and says why`, async (t) => {
    const result = await start(t, key);
    assert.equal(result.listening, false);
    assert.equal(result.code, 1);
    assert.match(result.output, /API_KEY/);
  });
}

test('the server starts with an API_KEY and never prints it', async (t) => {
  const result = await start(t, 'made-up-value');
  assert.equal(result.listening, true);
  assert.doesNotMatch(result.output, /made-up-value/);
});
