#!/usr/bin/env node
// denylist.mjs — keep the names of real client projects out of this repo without writing them in it.
// dev/denylist.sha256 holds the sha256 of each lowercased one- or two-word name; every tracked or
// new (not ignored) file is split into words, and each word and each pair of neighbouring words is
// hashed and looked up. `npm run test:unit` runs the scan (denylist.test.mjs).
//   node dev/denylist.mjs              scan; exit 1 listing file:line and the word on a hit
//   node dev/denylist.mjs add "<name>"  add a name's hash to the list
// A hash of a short name hides it from a reader, not from someone guessing names: the rule is
// "never in the repo", not "secret".
// shortcut: words are runs of letters and digits, so a name inside unspaced CJK text is not found;
// add a word-level check for those scripts if a client name in one must be caught.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LIST = path.join(ROOT, 'dev', 'denylist.sha256');
const SKIP = /\.(png|jpe?g|gif|ico|webp|xlsx|zip|pdf|woff2?)$/i;

/** Lowercased words; camelCase and snake_case split, so AcmeCorp, acme_corp and "Acme Corp" all read "acme corp". */
export const words = (text) => text.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const sha = (phrase) => createHash('sha256').update(phrase).digest('hex');
export const hashOf = (name) => sha(words(name).join(' '));

export const readList = (file = LIST) => new Set(existsSync(file)
  ? readFileSync(file, 'utf8').split('\n').map((line) => line.trim()).filter((line) => /^[0-9a-f]{64}$/.test(line))
  : []);

/** Each line/word or word pair of `text` whose hash is on `list`. */
export function hits(text, list) {
  const found = [];
  text.split('\n').forEach((line, index) => {
    const w = words(line);
    w.forEach((word, i) => {
      for (const phrase of [word, i + 1 < w.length && `${word} ${w[i + 1]}`]) {
        if (phrase && list.has(sha(phrase))) found.push({ line: index + 1, phrase });
      }
    });
  });
  return found;
}

/** Hits in every tracked or new, not ignored, text file of the repo. */
export function scanRepo(list = readList()) {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter((file) => file && !SKIP.test(file) && path.join(ROOT, file) !== LIST && existsSync(path.join(ROOT, file)));
  return files.flatMap((file) => {
    const text = readFileSync(path.join(ROOT, file), 'utf8');
    return text.includes('\0') ? [] : hits(text, list).map((hit) => ({ file, ...hit }));
  });
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...name] = process.argv.slice(2);
  if (command === 'add') {
    if (!words(name.join(' ')).length) {
      console.error('Usage: node dev/denylist.mjs add "<name>"');
      process.exit(1);
    }
    const hash = hashOf(name.join(' '));
    if (readList().has(hash)) console.log('Already on the list.');
    else {
      appendFileSync(LIST, `${hash}\n`);
      console.log(`Added to ${path.relative(ROOT, LIST)}.`);
    }
  } else {
    const found = scanRepo();
    for (const hit of found) console.log(`${hit.file}:${hit.line}: "${hit.phrase}" is on the client-name denylist`);
    console.log(found.length ? `${found.length} hit(s): remove them before committing.` : 'No client name found.');
    process.exit(found.length ? 1 : 0);
  }
}
