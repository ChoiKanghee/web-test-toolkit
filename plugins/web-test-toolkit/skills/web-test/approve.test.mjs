import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APPROVE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'approve.mjs');
const run = (...args) => spawnSync(process.execPath, [APPROVE, ...args],
  { cwd: mkdtempSync(path.join(tmpdir(), 'webtest-approve-')), encoding: 'utf8' });

test('--by=<tên> is the name, not the URL; without a terminal the command still refuses', () => {
  for (const args of [['https://app.test', 'G1', '--by=Ngọc'], ['https://app.test', 'G1', '--by', 'Ngọc']]) {
    const result = run(...args);
    assert.equal(result.status, 3, result.stderr);
    assert.match(result.stderr, /phải do tester tự chạy trong terminal/);
  }
});

test('an unknown option or an empty name is bad usage', () => {
  assert.equal(run('https://app.test', 'G1', '--name=x').status, 2);
  assert.equal(run('https://app.test', 'G1', '--by=').status, 2);
});
