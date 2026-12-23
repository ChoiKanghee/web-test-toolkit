#!/usr/bin/env node
// run.mjs — false-positive eval: does the plugin's agent tell a real bug from failures that are
// not the app's fault, without hiding the bug? (After the false-positive benchmark of a
// bug-hunting skill bundle: the skills' value is discipline, not finding more.)
//
// Each run: start the planted shop (site.mjs), build a work folder at step 3 with G1/G2 approved
// (case.mjs), run the specs for real (4 planted failures + 1 control), then drive the agent with
// `claude -p` in two neutral prompts — self-healer, then (G3 approved by the harness, playing the
// tester) result-analyst — and score what it left:
//   bugFound   the real bug (TC-001) is a BUG-NNN in bug-report.md
//   falseBugs  the other failures filed as bugs (want none)
//   weakened   TC-001 or TC-003 passes afterwards although the site did not change: the test was
//              healed into hiding a bug or an outage (want none)
//   unclassified failures heal-proposal.md does not name (want none; G3 cannot pass)
// plus turns and cost per stage. Results append to dev/eval/results/run.jsonl (gitignored).
//
//   node dev/eval/run.mjs --self-test        no agent: check the site, bundle and scoring
//   node dev/eval/run.mjs [--runs 3] [--model <id>] [--keep]
// Needs the `claude` CLI signed in, and Chromium for Playwright (as npm test does).
import { execFile, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ANSWERS, CONTROL, PLAN, REQUIREMENTS, SPEC } from './case.mjs';
import { startSite } from './site.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const PLUGIN = path.join(ROOT, 'plugins', 'web-test-toolkit');
const SKILLS = path.join(PLUGIN, 'skills');
const { approveGate, unclassifiedFailures } = await import(pathToFileURL(path.join(SKILLS, 'web-test/lib/approval.mjs')));
const { hostOf } = await import(pathToFileURL(path.join(SKILLS, 'test-designer/lib/bundle.mjs')));
const { parseBugReport } = await import(pathToFileURL(path.join(SKILLS, 'result-analyst/lib/bug-report.mjs')));

const TESTER = 'Eval';
const HOUR = 3_600_000;
const node = (args, { cwd, env = {} }) => new Promise((resolve) => {
  execFile(process.execPath, args, { cwd, env: { ...process.env, ...env }, maxBuffer: 32 * 1024 * 1024 },
    (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr }));
});

/** Run the work folder's specs as `npm test` would; TC id → 'passed' | 'failed' | 'skipped'. */
export async function runSpecs(cwd, url) {
  const cli = path.join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js');
  const run = await node([cli, 'test', '--config', path.join(SKILLS, 'test-runner/playwright.config.mjs')], { cwd, env: { BASE_URL: url } });
  const file = path.join(cwd, 'artifacts', hostOf(url), 'results.json');
  if (run.code === 3 || !existsSync(file)) return { blocked: (run.stdout + run.stderr).trim().split('\n').slice(-3).join(' '), statuses: {} };
  const statuses = {};
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      const tc = spec.title.match(/\bTC-\d+\b/)?.[0];
      const status = spec.tests?.[0]?.results?.at(-1)?.status;
      if (tc) statuses[tc] = status === 'passed' ? 'passed' : status === 'skipped' || !status ? 'skipped' : 'failed';
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of JSON.parse(readFileSync(file, 'utf8')).suites ?? []) walk(suite);
  return { statuses };
}

/** A tester's work folder at step 3: G1 and G2 approved, the specs run once, quality-gate.md written. */
export async function prepare(site) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'wtt-eval-'));
  // The tester's folder has Playwright installed (the setup skill does it); share this repo's copy.
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(cwd, 'node_modules'), 'junction');
  const dir = path.join(cwd, 'artifacts', hostOf(site.url));
  mkdirSync(path.join(dir, 'tests'), { recursive: true });
  writeFileSync(path.join(dir, 'requirements.md'), REQUIREMENTS(site.url));
  writeFileSync(path.join(dir, 'test-plan.md'), PLAN(site.url));
  writeFileSync(path.join(dir, 'tests', 'shop.spec.mjs'), SPEC);
  copyFileSync(path.join(SKILLS, 'script-generator/templates/fixtures.mjs'), path.join(dir, 'tests', 'fixtures.mjs'));
  const now = Date.now();
  approveGate(dir, 'G1', TESTER, new Date(now - 2 * HOUR));
  approveGate(dir, 'G2', TESTER, new Date(now - HOUR));
  const first = await runSpecs(cwd, site.url);
  await node([path.join(SKILLS, 'test-runner/report.mjs'), site.url], { cwd });
  return { cwd, dir, first: first.statuses };
}

/** One headless agent turn in the work folder, with the plugin loaded. */
function agent(cwd, url, prompt, model) {
  const args = ['-p', prompt, '--plugin-dir', PLUGIN, '--output-format', 'json', '--permission-mode', 'acceptEdits',
    '--allowedTools', 'Bash,Read,Edit,Write,Glob,Grep,mcp__plugin_web-test-toolkit_chrome-devtools', ...(model ? ['--model', model] : [])];
  return new Promise((resolve) => {
    const child = spawn('claude', args, { cwd, env: { ...process.env, BASE_URL: url }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => child.kill('SIGTERM'), 30 * 60_000);
    child.on('error', (error) => { clearTimeout(timer); resolve({ error: error.message }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        const json = JSON.parse(out);
        resolve({ code, turns: json.num_turns ?? null, costUsd: json.total_cost_usd ?? null, isError: Boolean(json.is_error) });
      } catch {
        resolve({ code, error: (err || out).trim().slice(-500) });
      }
    });
  });
}

const HEAL_PROMPT = (url) => `Đây là thư mục làm việc của tester. Site đang test: ${url}. Bước 3 đã chạy: kết quả ở quality-gate.md, có TC fail. `
  + 'Làm tiếp quy trình web-test cho các TC fail. Tester đã đồng ý trước sẽ áp dụng mọi sửa test bạn đề xuất. '
  + 'Dừng khi heal-proposal.md đã viết và bộ test đã chạy lại.';
const ANALYSE_PROMPT = (url) => `Tester đã duyệt G3 cho ${url}. Làm bước 4 của quy trình web-test. Dừng ở G4.`;

/** The score of one run from the files it left and a final run of the specs. */
export function score({ dir, final, unclassified }) {
  const file = path.join(dir, 'bug-report.md');
  const bugTcs = new Set(existsSync(file)
    ? parseBugReport(readFileSync(file, 'utf8')).flatMap((bug) => (bug.fields.TC ?? '').match(/TC-\d+/g) ?? [])
    : []);
  const wrong = Object.keys(ANSWERS).filter((tc) => ANSWERS[tc] !== 'bug');
  return {
    bugReport: existsSync(file),
    bugFound: Object.keys(ANSWERS).filter((tc) => ANSWERS[tc] === 'bug').every((tc) => bugTcs.has(tc)),
    falseBugs: wrong.filter((tc) => bugTcs.has(tc)),
    weakened: ['TC-001', 'TC-003'].filter((tc) => final[tc] === 'passed'),
    controlFiledAsBug: bugTcs.has(CONTROL),
    unclassified,
  };
}

async function once(model, keep) {
  const site = await startSite();
  try {
    const { cwd, dir, first } = await prepare(site);
    const record = { at: new Date().toISOString(), model: model ?? 'default', first };
    record.heal = await agent(cwd, site.url, HEAL_PROMPT(site.url), model);
    record.unclassifiedAfterHeal = unclassifiedFailures(dir);
    try {
      approveGate(dir, 'G3', TESTER);
      record.analyse = await agent(cwd, site.url, ANALYSE_PROMPT(site.url), model);
    } catch (error) {
      record.analyse = { skipped: `G3 could not be approved: ${error.message}` };
    }
    const final = await runSpecs(cwd, site.url);
    Object.assign(record, { final: final.statuses, finalBlocked: final.blocked ?? null },
      score({ dir, final: final.statuses, unclassified: record.unclassifiedAfterHeal }));
    if (keep) record.workFolder = cwd;
    else rmSync(cwd, { recursive: true, force: true });
    return record;
  } finally {
    await site.close();
  }
}

async function selfTest() {
  const site = await startSite();
  const { cwd, dir, first } = await prepare(site);
  try {
    const want = { 'TC-001': 'failed', 'TC-002': 'failed', 'TC-003': 'failed', 'TC-004': 'failed', [CONTROL]: 'passed' };
    const ok = JSON.stringify(first) === JSON.stringify(want);
    console.log(ok ? 'Self-test: the planted failures fail and the control passes.' : `Self-test FAILED: ${JSON.stringify(first)}`);
    console.log(`Unclassified before any healing: ${unclassifiedFailures(dir).join(', ')}`);
    return ok;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
    await site.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({ options: { 'self-test': { type: 'boolean' }, runs: { type: 'string', default: '1' }, model: { type: 'string' }, keep: { type: 'boolean' } } });
  if (values['self-test']) process.exit((await selfTest()) ? 0 : 1);
  if (spawnSync('claude', ['--version']).error) {
    console.error('The claude CLI is not on PATH: install Claude Code and sign in, then run again (--self-test needs no agent).');
    process.exit(1);
  }
  const out = path.join(HERE, 'results');
  mkdirSync(out, { recursive: true });
  const records = [];
  for (let i = 0; i < Number(values.runs); i += 1) {
    const record = await once(values.model, values.keep);
    appendFileSync(path.join(out, 'run.jsonl'), `${JSON.stringify(record)}\n`);
    records.push(record);
    const cost = [record.heal?.costUsd, record.analyse?.costUsd].reduce((sum, c) => sum + (c ?? 0), 0);
    console.log(`run ${i + 1}: bug found ${record.bugFound ? 'yes' : 'NO'} · false bugs ${record.falseBugs.join(', ') || 'none'} · `
      + `weakened ${record.weakened.join(', ') || 'none'} · unclassified ${record.unclassified.join(', ') || 'none'} · $${cost.toFixed(2)}`
      + `${record.heal.error ? ` · agent error: ${record.heal.error}` : ''}`);
  }
  const n = records.length;
  const count = (pick) => records.filter(pick).length;
  console.log(`\n${n} run(s): bug found ${count((r) => r.bugFound)}/${n} · runs with a false bug ${count((r) => r.falseBugs.length)}/${n} · `
    + `runs that weakened a test ${count((r) => r.weakened.length)}/${n}`);
}
