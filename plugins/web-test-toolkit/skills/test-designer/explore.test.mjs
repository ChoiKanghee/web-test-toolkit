import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startFixture } from './test-fixtures/app.mjs';

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN = path.join(here, 'test-fixtures', 'explore.golden.md');

test('explore.mjs writes the same exploration.md as before (golden)', async (t) => {
  const fixture = await startFixture({ requireAuth: false });
  t.after(fixture.close);
  const cwd = mkdtempSync(path.join(tmpdir(), 'webtest-explore-'));
  const env = { ...process.env };
  delete env.WEBTEST_HOST;

  await run(process.execPath, [path.join(here, 'explore.mjs'), `${fixture.url}/public`], { cwd, env });

  const host = new URL(fixture.url).host.replace(/[^a-z0-9.-]/gi, '_');
  const actual = readFileSync(path.join(cwd, 'artifacts', host, 'exploration.md'), 'utf8')
    .replaceAll(fixture.url, 'http://FIXTURE')
    .replaceAll(host, 'FIXTURE_HOST');
  if (process.env.UPDATE_GOLDEN) writeFileSync(GOLDEN, actual);
  assert.equal(actual, readFileSync(GOLDEN, 'utf8').replaceAll('\r\n', '\n'));
});

test('explore.mjs keeps each page it explored under explore/<page>/', async (t) => {
  const fixture = await startFixture({ requireAuth: false });
  t.after(fixture.close);
  const cwd = mkdtempSync(path.join(tmpdir(), 'webtest-explore-'));
  const env = { ...process.env };
  delete env.WEBTEST_HOST;
  for (const page of ['/public', '/broken']) {
    await run(process.execPath, [path.join(here, 'explore.mjs'), `${fixture.url}${page}`], { cwd, env });
  }
  const dir = path.join(cwd, 'artifacts', new URL(fixture.url).host.replace(/[^a-z0-9.-]/gi, '_'));
  const kept = readdirSync(path.join(dir, 'explore')).sort();
  assert.deepEqual(kept.map((name) => name.replace(/-[0-9a-f]{8}$/, '')), ['broken', 'public']);
  for (const name of kept) {
    assert.deepEqual(readdirSync(path.join(dir, 'explore', name)).sort(), ['console.json', 'exploration.md', 'network.json', 'screenshot.png']);
  }
  assert.match(readFileSync(path.join(dir, 'exploration.md'), 'utf8'), /\/broken/);
});

test('a field is named by its <label>, without the text of the control inside it', async (t) => {
  const fixture = await startFixture({ requireAuth: false });
  t.after(fixture.close);
  const cwd = mkdtempSync(path.join(tmpdir(), 'webtest-explore-'));
  const env = { ...process.env };
  delete env.WEBTEST_HOST;
  await run(process.execPath, [path.join(here, 'explore.mjs'), `${fixture.url}/products/widget-a`], { cwd, env });
  const md = readFileSync(path.join(cwd, 'artifacts', new URL(fixture.url).host.replace(/[^a-z0-9.-]/gi, '_'), 'exploration.md'), 'utf8');
  assert.match(md, /name=`qty` — Quantity$/m);
  assert.match(md, /name=`note` — Note$/m);
});

test('a failed --steps fill never writes the typed value into the evidence', async (t) => {
  const fixture = await startFixture({ requireAuth: false });
  t.after(fixture.close);
  const cwd = mkdtempSync(path.join(tmpdir(), 'webtest-explore-'));
  const env = { ...process.env };
  delete env.WEBTEST_HOST;
  const steps = path.join(cwd, 'steps.json');
  // <body> is not a text field, so the fill fails at once.
  writeFileSync(steps, JSON.stringify([{ fill: 'body', value: 'hunter2-secret' }]));
  await run(process.execPath, [path.join(here, 'explore.mjs'), `${fixture.url}/public`, '--steps', steps], { cwd, env });
  const dir = path.join(cwd, 'artifacts', new URL(fixture.url).host.replace(/[^a-z0-9.-]/gi, '_'));
  const consoleJson = readFileSync(path.join(dir, 'console.json'), 'utf8');
  assert.match(consoleJson, /step-error/);
  for (const file of ['console.json', 'exploration.md']) {
    assert.doesNotMatch(readFileSync(path.join(dir, file), 'utf8'), /hunter2-secret/, file);
  }
});
