import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashOf, hits, scanRepo, words } from './denylist.mjs';

test('a listed name is found however it is written, and only as whole words', () => {
  const list = new Set([hashOf('Acme Corp'), hashOf('globex')]);
  assert.deepEqual(words('AcmeCorp acme_corp Acme-Corp'), ['acme', 'corp', 'acme', 'corp', 'acme', 'corp']);
  assert.deepEqual(hits('import { AcmeCorpClient } from "x";\nhost: globex.example.com\nglobexx and acme alone', list), [
    { line: 1, phrase: 'acme corp' },
    { line: 2, phrase: 'globex' },
  ]);
});

test('the repo holds no name from dev/denylist.sha256', () => {
  const found = scanRepo();
  assert.deepEqual(found, [], found.map((hit) => `${hit.file}:${hit.line}`).join('\n'));
});
