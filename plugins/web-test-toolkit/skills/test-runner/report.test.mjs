import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PENDING_LINE, gateStatus } from '../web-test/lib/approval.mjs';
import { writeSnapshot } from './lib/history.mjs';
import { recordApprovedLines } from '../web-test/lib/approval.testkit.mjs';

const REPORT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'report.mjs');
const RUN_START = new Date('2026-09-27T09:00:00Z');
const RUN_ID = '2026-09-27T09-00-00Z';
const BEFORE = new Date('2026-09-26T08:00:00Z');
const AFTER = new Date('2026-09-27T09:30:00Z');

const spec = (title, status) => ({
  title, ok: status !== 'failed', line: 1,
  tests: [{ results: status ? [{ status, duration: 10 }] : [] }], // null = never started
});

const REQUIREMENTS = `# Phân tích requirement — app.test
> **Duyệt:** ✅ Đã duyệt — Tester — 2026-09-27 08:00

## Requirement
| REQ | Nhóm | Mô tả | Nguồn | Trạng thái | Xác nhận bởi |
|---|---|---|---|---|---|
| REQ-001 | Đăng nhập | Đăng nhập đúng thì vào | PRD | Đã xác nhận | PRD |
| REQ-002 | Chung | Có header bảo mật | Chuẩn chung | Đã xác nhận | QA |
| REQ-003 | Live | Bắt đầu live | Suy luận | Chấp nhận tạm | — |
| REQ-004 | Phí | Phí ship | Suy luận | Cần hỏi | — |
`;

const APPROVED_PLAN_LINE = '> **Duyệt:** ✅ Đã duyệt — Tester — 2026-09-27 08:30';
const PLAN = `# Test plan — app.test
${APPROVED_PLAN_LINE}

> Status: ⬜ chưa chạy · ✅ pass · ❌ fail · ⏭️ skip

| TC | REQ | P | Tool | Mô tả | Các bước | Kỳ vọng | Status |
|------|----|----|------|----|----|----|--------|
| TC-001 | REQ-001 | P0 | PW | Login | 1. Mở /login | Vào | ✅ |
| TC-002 | REQ-002 | P2 | PW | Header | 1. GET / | Có header | ✅ |
| TC-003 | REQ-003 | P1 | MCP | Live | 1. Start | Chạy | ❌ |
| TC-004 | — | P3 | PW | Mới thêm | 1. Mở / | Có | ✅ |
`;

/** A bundle with a Playwright run that started at RUN_START, and MCP results written at `mcpTime`. */
function bundle({ mcpTime = AFTER, plan = PLAN, heal = null, snapshots = [] } = {}) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'webtest-report-'));
  const dir = path.join(cwd, 'artifacts', 'app.test');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'requirements.md'), REQUIREMENTS);
  writeFileSync(path.join(dir, 'results.json'), JSON.stringify({
    stats: { startTime: RUN_START.toISOString() },
    suites: [{ file: 'a.spec.mjs', specs: [spec('TC-001 [P0] login', 'passed'), spec('TC-002 [P2] headers', 'failed')] }],
  }));
  const mcp = path.join(dir, 'mcp-results.json');
  writeFileSync(mcp, JSON.stringify([{ tc: 'TC-003', prio: 'P1', status: 'passed', title: 'Live' }]));
  utimesSync(mcp, mcpTime, mcpTime);
  if (plan) writeFileSync(path.join(dir, 'test-plan.md'), plan);
  if (heal) {
    const file = path.join(dir, 'heal-proposal.md');
    writeFileSync(file, '# old proposal\n');
    utimesSync(file, heal, heal);
  }
  for (const snapshot of snapshots) writeSnapshot(dir, snapshot);
  recordApprovedLines(dir);
  return { cwd, dir };
}

function runReport(cwd, target = 'app.test') {
  const env = { ...process.env };
  delete env.BASE_URL;
  delete env.WEBTEST_HOST;
  return new Promise((resolve) => {
    execFile(process.execPath, [REPORT, target], { cwd, env },
      (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });
}

const gateMd = (dir) => readFileSync(path.join(dir, 'quality-gate.md'), 'utf8');

test('exits 3 without an approved test plan, and writes nothing', async () => {
  for (const plan of [null, PLAN.replace(APPROVED_PLAN_LINE, PENDING_LINE)]) {
    const { cwd, dir } = bundle({ plan });
    const { code, stderr } = await runReport(cwd);
    assert.equal(code, 3);
    assert.match(stderr, /^G2 chưa qua/);
    assert.equal(existsSync(path.join(dir, 'quality-gate.md')), false);
    assert.equal(existsSync(path.join(dir, 'runs')), false);
  }
});

test('MCP results written after the Playwright run count as results', async () => {
  const { cwd, dir } = bundle({ mcpTime: AFTER });
  const { stdout } = await runReport(cwd);
  assert.match(stdout, /2\/3 pass \(1 fail, 0 skip\)/);
  assert.ok(!gateMd(dir).includes('cũ hơn lần chạy này'));
});

test('MCP results older than the Playwright run are treated as not verified', async () => {
  const { cwd, dir } = bundle({ mcpTime: BEFORE });
  const { stdout } = await runReport(cwd);
  assert.match(stdout, /1\/3 pass \(1 fail, 1 skip\)/);
  assert.match(stdout, /mcp-results\.json cũ hơn lần chạy này/);
  assert.match(gateMd(dir), /TC-003 \[P1\] \(MCP\)[^\n]*\n\s+- .*cũ hơn lần chạy này/);
});

test('the quality gate waits for G3, tells the tester what to check, and keeps the CI YAML', async () => {
  const { cwd, dir } = bundle();
  await runReport(cwd);
  const md = gateMd(dir);
  assert.ok(md.startsWith(`# Quality gate — CONCERNS ⚠️ — app.test\n${PENDING_LINE}\n`));
  assert.match(md, /> \*\*Việc của bạn trước khi duyệt \(G3\)\*\*\n> - Kiểm heal-proposal\.md: mọi TC fail \(TC-\d+\) phải có ở đó/);
  const order = ['## Quyết định', '## So với lần chạy trước', '## Fail', '## Chưa kiểm chứng', '## Độ phủ requirement', '## Tóm tắt theo priority', '## Truy vết TC → kết quả', '## Phụ lục'];
  const positions = order.map((heading) => md.indexOf(heading));
  assert.ok(positions.every((p, i) => p > 0 && (i === 0 || p > positions[i - 1])), `section order: ${positions}`);
  assert.match(md, /quality_gate:\n {2}host: app\.test\n {2}run_id: 2026-09-27T09-00-00Z\n {2}decision: CONCERNS/);
  assert.match(md, /requirements: \{ confirmed_passed: 1, confirmed_total: 2, provisional_passed: 1, provisional_total: 1, questions: 1 \}/);
  assert.match(md, /\| TC-002 \| a\.spec\.mjs:1 \|/, 'spec locations moved to the appendix');
});

test('requirement coverage is reported per group', async () => {
  const { cwd, dir } = bundle();
  const { stdout } = await runReport(cwd);
  const md = gateMd(dir);
  assert.ok(md.includes('Đã xác nhận: 1/2 đạt · Chấp nhận tạm: 1/1 giữ nguyên · Chờ trả lời: 1'));
  assert.ok(md.includes('| REQ-002 | Có header bảo mật | TC-002 | Không đạt |'));
  assert.ok(md.includes('| REQ-003 | Bắt đầu live | TC-003 | Đạt |'));
  assert.ok(md.includes('| REQ-004 | Phí ship | — | Không có TC |'));
  assert.ok(md.includes('Mốc hồi quy'));
  assert.match(stdout, /Requirement: đã xác nhận 1\/2 đạt · chấp nhận tạm 1\/1 · chờ trả lời 1/);
});

test('each run leaves one snapshot; reporting the same run again overwrites it', async () => {
  const { cwd, dir } = bundle();
  await runReport(cwd);
  await runReport(cwd);
  assert.deepEqual(readdirSync(path.join(dir, 'runs')), [`${RUN_ID}.json`]);
  const snapshot = JSON.parse(readFileSync(path.join(dir, 'runs', `${RUN_ID}.json`), 'utf8'));
  assert.equal(snapshot.decision, 'CONCERNS');
  assert.deepEqual(snapshot.cases.map((c) => [c.tc, c.status]), [['TC-001', 'passed'], ['TC-002', 'failed'], ['TC-003', 'passed']]);
  assert.ok(gateMd(dir).includes('Chưa có lần chạy trước để so sánh.'), 'the run is not compared with itself');
});

test('the report compares this run with the previous one', async () => {
  const previous = {
    runId: '2026-09-26T08-00-00Z', startedAt: '2026-09-26T08:00:00.000Z', decision: 'FAIL',
    cases: [
      { tc: 'TC-001', prio: 'P0', tool: 'PW', status: 'failed' },
      { tc: 'TC-002', prio: 'P2', tool: 'PW', status: 'passed' },
      { tc: 'TC-005', prio: 'P2', tool: 'PW', status: 'passed' },
    ],
  };
  const { cwd, dir } = bundle({ snapshots: [previous] });
  const { stdout } = await runReport(cwd);
  const md = gateMd(dir);
  assert.ok(md.includes('So với lần chạy `2026-09-26T08-00-00Z` (FAIL).'));
  assert.ok(md.includes('| Mới fail | 1 | TC-002 |'));
  assert.ok(md.includes('| Hết fail | 1 | TC-001 |'));
  assert.ok(md.includes('| TC mới | 1 | TC-003 |'));
  assert.ok(md.includes('| TC không còn chạy | 1 | TC-005 |'));
  assert.ok(md.includes('| TC-001 | ❌ ✅ |'));
  assert.match(md, /> - Xem trước 1 TC mới fail: TC-002\./);
  assert.match(stdout, /So với 2026-09-26T08-00-00Z: 1 mới fail, 1 hết fail, 0 vẫn fail/);
});

test('a broken snapshot is skipped with a warning', async () => {
  const { cwd, dir } = bundle();
  mkdirSync(path.join(dir, 'runs'));
  writeFileSync(path.join(dir, 'runs', '2026-09-20T00-00-00Z.json'), '{ broken');
  const { code, stdout } = await runReport(cwd);
  assert.equal(code, 0);
  assert.match(stdout, /Bỏ qua snapshot hỏng: runs\/2026-09-20T00-00-00Z\.json/);
  assert.ok(gateMd(dir).includes('Bỏ qua snapshot hỏng'));
});

test('the plan Status column is rewritten from this run; unrun cases go back to ⬜; G2 stays approved', async () => {
  const { cwd, dir } = bundle();
  await runReport(cwd);
  const plan = readFileSync(path.join(dir, 'test-plan.md'), 'utf8');
  const status = (tc) => new RegExp(`^\\| ${tc} \\|.*\\| (\\S+) \\|$`, 'm').exec(plan)?.[1];
  assert.deepEqual(['TC-001', 'TC-002', 'TC-003', 'TC-004'].map(status), ['✅', '❌', '✅', '⬜']);
  assert.ok(plan.includes('> Status: ⬜ chưa chạy · ✅ pass · ❌ fail · ⏭️ skip'), 'the legend line is left alone');
  assert.ok(plan.includes('| TC-002 | REQ-002 | P2 | PW | Header | 1. GET / | Có header |'), 'other cells are left alone');
  assert.equal(gateStatus(dir)[1].state, 'approved');
});

test('a stale MCP result shows as ⏭️ in the plan', async () => {
  const { cwd, dir } = bundle({ mcpTime: BEFORE });
  await runReport(cwd);
  assert.match(readFileSync(path.join(dir, 'test-plan.md'), 'utf8'), /^\| TC-003 \|.*\| ⏭️ \|$/m);
});

test('CRLF plans keep their line endings', async () => {
  const { cwd, dir } = bundle({ plan: PLAN.replaceAll('\n', '\r\n') });
  await runReport(cwd);
  const plan = readFileSync(path.join(dir, 'test-plan.md'), 'utf8');
  assert.match(plan, /^\| TC-002 \|.*\| ❌ \|\r$/m);
  assert.equal(plan.split('\r\n').length, PLAN.split('\n').length);
});

test('a heal proposal from before this run is archived under its date', async () => {
  const { cwd, dir } = bundle({ heal: BEFORE });
  await runReport(cwd);
  assert.equal(existsSync(path.join(dir, 'heal-proposal.md')), false);
  const archived = readdirSync(dir).filter((f) => /^heal-proposal\.\d{4}-\d{2}-\d{2}-\d{4}\.md$/.test(f));
  assert.equal(archived.length, 1);
  assert.equal(readFileSync(path.join(dir, archived[0]), 'utf8'), '# old proposal\n');
});

test('a heal proposal written after this run is kept', async () => {
  const { cwd, dir } = bundle({ heal: AFTER });
  await runReport(cwd);
  assert.equal(existsSync(path.join(dir, 'heal-proposal.md')), true);
});

test('takes a URL like the other scripts, as well as a bare host', async () => {
  const { cwd, dir } = bundle({ mcpTime: AFTER });
  const { code, stdout } = await runReport(cwd, 'https://app.test/login');
  assert.equal(code, 0);
  assert.match(stdout, /2\/3 pass/);
  assert.ok(existsSync(path.join(dir, 'quality-gate.md')));
});

test('a broken mcp-results.json is named in one line, exit 1, nothing written', async () => {
  const { cwd, dir } = bundle({ mcpTime: AFTER });
  writeFileSync(path.join(dir, 'mcp-results.json'), '[{ "tc": "TC-003", ');
  const { code, stderr } = await runReport(cwd);
  assert.equal(code, 1);
  assert.match(stderr, /^Không đọc được .*mcp-results\.json/);
  assert.ok(!stderr.includes('    at '));
  assert.equal(existsSync(path.join(dir, 'quality-gate.md')), false);
});

test('the gate decision and its exit code follow the priority thresholds', async () => {
  const cases = [
    // [why, Playwright specs, MCP status of TC-003 (P1), decision, exit code]
    ['a P0 failure blocks the release', [['TC-001 [P0] login', 'failed']], 'passed', 'FAIL', 1],
    ['a skipped P0 is unverified, not broken', [['TC-001 [P0] login', 'skipped']], 'passed', 'BLOCKED', 2],
    ['a P0 that never started (no result) is unverified, not a pass', [['TC-001 [P0] login', null]], 'passed', 'BLOCKED', 2],
    ['P1 below 95% raises concerns', [['TC-001 [P0] login', 'passed']], 'failed', 'CONCERNS', 0],
    ['everything passes', [['TC-001 [P0] login', 'passed'], ['TC-002 [P2] headers', 'passed']], 'passed', 'PASS', 0],
  ];
  for (const [why, specs, mcpStatus, decision, exit] of cases) {
    const { cwd, dir } = bundle();
    writeFileSync(path.join(dir, 'results.json'), JSON.stringify({
      stats: { startTime: RUN_START.toISOString() },
      suites: [{ file: 'a.spec.mjs', specs: specs.map(([title, status]) => spec(title, status)) }],
    }));
    const mcp = path.join(dir, 'mcp-results.json');
    writeFileSync(mcp, JSON.stringify([{ tc: 'TC-003', prio: 'P1', status: mcpStatus, title: 'Live', note: 'n' }]));
    utimesSync(mcp, AFTER, AFTER);
    const { code } = await runReport(cwd);
    assert.equal(code, exit, why);
    assert.match(gateMd(dir), new RegExp(`^# Quality gate — ${decision} `), why);
  }
});

test('P1 at 94.7% is under the threshold and reads 94%; a P1 failure is named as P1', async () => {
  // TC-003 (P1) passes through MCP in every bundle, so n passed + 1 failed specs = (n + 1) / (n + 2).
  const run = async (passedP1) => {
    const { cwd, dir } = bundle();
    const p1 = Array.from({ length: passedP1 }, (_, i) => spec(`TC-${100 + i} [P1] case`, 'passed'));
    writeFileSync(path.join(dir, 'results.json'), JSON.stringify({
      stats: { startTime: RUN_START.toISOString() },
      suites: [{ file: 'a.spec.mjs', specs: [spec('TC-001 [P0] login', 'passed'), ...p1, spec('TC-099 [P1] broken', 'failed')] }],
    }));
    await runReport(cwd);
    return gateMd(dir);
  };
  assert.match(await run(17), /tỉ lệ pass P1 là 94%, dưới ngưỡng 95%/, '18/19 = 94.7%');
  assert.match(await run(18), /còn fail: 1 test P1\./, '19/20 = 95% passes the threshold; the failure is a P1 one');
});

test('hand-written MCP prio/tc in lower case still count: a failed "p0" fails the gate', async () => {
  const { cwd, dir } = bundle();
  const mcp = path.join(dir, 'mcp-results.json');
  writeFileSync(mcp, JSON.stringify([{ tc: 'tc-003', prio: 'p0', status: 'failed', title: 'Live' }]));
  utimesSync(mcp, AFTER, AFTER);
  const { code } = await runReport(cwd);
  assert.equal(code, 1);
  assert.match(gateMd(dir), /^# Quality gate — FAIL /);
  const [snapshot] = readdirSync(path.join(dir, 'runs'));
  const { cases } = JSON.parse(readFileSync(path.join(dir, 'runs', snapshot), 'utf8'));
  assert.ok(cases.some((c) => c.tc === 'TC-003' && c.prio === 'P0'));
});

test('with several browser projects a case is skipped only when every browser skipped it', async () => {
  const { cwd, dir } = bundle();
  const twoBrowsers = (title, ok, statuses) => ({
    title, ok, line: 1, tests: statuses.map((status) => ({ results: [{ status, duration: 1000 }] })),
  });
  writeFileSync(path.join(dir, 'results.json'), JSON.stringify({
    stats: { startTime: RUN_START.toISOString() },
    suites: [{ file: 'a.spec.mjs', specs: [
      twoBrowsers('TC-001 [P0] login', true, ['skipped', 'passed']),
      twoBrowsers('TC-002 [P2] headers', true, ['skipped', 'skipped']),
    ] }],
  }));
  await runReport(cwd);
  const md = gateMd(dir);
  assert.match(md, /\| TC-001 \| REQ-001 \| P0 \| PW \| ✅ pass \| 2\.0s \|/);
  assert.match(md, /\| TC-002 \| REQ-002 \| P2 \| PW \| ⏭️ chưa kiểm chứng \|/);
});

test('anomalies on passed tests are grouped by message, rare and severe first, and never change the decision', async () => {
  const earlierRun = (runId) => ({
    runId, startedAt: '2026-09-20T00:00:00.000Z', decision: 'PASS',
    cases: [{ tc: 'TC-004', prio: 'P3', tool: 'PW', status: 'passed', durationMs: 1000 }],
  });
  const { cwd, dir } = bundle({ snapshots: ['2026-09-20T00-00-00Z', '2026-09-21T00-00-00Z', '2026-09-22T00-00-00Z'].map(earlierRun) });
  const annotated = (title, status, descriptions, duration = 10) => ({
    title, ok: status !== 'failed', line: 1,
    tests: [{ results: [{ status, duration, annotations: descriptions.map((description) => ({ type: 'anomaly', description })) }] }],
  });
  const E401 = 'console: Failed to load resource: the server responded with a status of 401 ()';
  const UNAUTH = 'console: ERROR {message: Unauthorized}';
  writeFileSync(path.join(dir, 'results.json'), JSON.stringify({
    stats: { startTime: RUN_START.toISOString() },
    suites: [{ file: 'a.spec.mjs', specs: [
      annotated('TC-001 [P0] login', 'passed', [E401, UNAUTH, "console: ERROR TypeError: Cannot read properties of undefined (reading 'name')"]),
      annotated('TC-002 [P2] headers', 'failed', ['console: only on a failure']),
      annotated('TC-004 [P3] new', 'passed', [E401, UNAUTH], 9000),
      annotated('TC-005 [P1] refresh', 'passed', [E401, UNAUTH, 'HTTP 500 GET https://app.test/users/refresh?token=abc&page=2']),
      annotated('TC-006 [P2] cart', 'passed', [E401, UNAUTH, 'console: rare | pipe\nsecond line']),
      annotated('TC-007 [P2] cart 2', 'passed', [E401, UNAUTH, 'console: rare | pipe   second line ']),
      annotated('TC-008 [P2] cart 3', 'passed', [E401]),
    ] }],
  }));
  const { code, stdout } = await runReport(cwd);
  assert.equal(code, 0);
  const md = gateMd(dir);
  assert.match(md, /^# Quality gate — CONCERNS /); // TC-002 failed; the anomalies add nothing to it
  const section = md.split('## Dấu hiệu lạ (chưa phải bug)')[1].split('\n## ')[0];
  const tableRows = section.split('\n').filter((line) => line.startsWith('| ') && !line.startsWith('| TC |'));
  assert.deepEqual(tableRows.map((line) => line.split(' | ').slice(0, 3).join(' | ')), [
    "| TC-001 [P0] | Lỗi JavaScript khi test vẫn pass | console: ERROR TypeError: Cannot read properties of undefined (reading 'name')",
    '| TC-005 [P1] | Server trả lỗi 5xx khi test vẫn pass | HTTP 500 GET https://app.test/users/refresh?token=***&page=2',
    '| TC-004 [P3] | Chạy chậm bất thường | 9.0s',
    '| 2 TC: TC-006, TC-007 | Lỗi trên trang khi test vẫn pass | console: rare \\| pipe second line',
    `| 5 TC: TC-001, TC-004, TC-005, TC-006, TC-007 | Lỗi lặp ở hầu hết TC | ${UNAUTH}`,
    `| 6 TC: TC-001, TC-004, TC-005, TC-006, TC-007, TC-008 | Lỗi lặp ở hầu hết TC | ${E401}`,
  ]);
  assert.ok(section.includes('| 9.0s | 1.0s (trung vị 3 lần pass trước) |'));
  assert.ok(!section.includes('only on a failure'), 'a failed test goes to the self-healer, not here');
  assert.ok(md.includes('Xem dấu hiệu lạ ở TC đã pass: 3 tín hiệu hiếm (TC-001, TC-005, TC-006, TC-007) + 2 lỗi lặp ở 5–6 TC + 1 TC chạy nhanh/chậm bất thường (TC-004).'));
  assert.match(md, /anomalies: 6/);
  const lines = stdout.split('\n').filter((line) => line.includes('🔎'));
  assert.match(lines[0], /🔎 TC-001 \[P0\] Lỗi JavaScript khi test vẫn pass: console: ERROR TypeError/);
  assert.match(lines[2], /🔎 TC-004 \[P3\] Chạy chậm bất thường: 9\.0s/);
  assert.match(lines.at(-1), /🔎 6 TC Lỗi lặp ở hầu hết TC: console: Failed to load resource/);
  assert.match(stdout, /không đổi quyết định: 3 tín hiệu hiếm/);
  const snapshot = JSON.parse(readFileSync(path.join(dir, 'runs', `${RUN_ID}.json`), 'utf8'));
  assert.equal(snapshot.cases.find((c) => c.tc === 'TC-004').durationMs, 9000);
});

test('a message on a few of many TCs is rare, not repeated', async () => {
  const { cwd, dir } = bundle();
  const annotated = (title, descriptions) => ({
    title, ok: true, line: 1,
    tests: [{ results: [{ status: 'passed', duration: 10, annotations: descriptions.map((description) => ({ type: 'anomaly', description })) }] }],
  });
  writeFileSync(path.join(dir, 'results.json'), JSON.stringify({
    stats: { startTime: RUN_START.toISOString() },
    suites: [{ file: 'a.spec.mjs', specs: [1, 2, 4, 5, 6, 7, 8].map((n) =>
      annotated(`TC-00${n} [P1] t`, n <= 4 ? ['console: x'] : [])) }],
  }));
  await runReport(cwd);
  const md = gateMd(dir);
  assert.ok(md.includes('| 3 TC: TC-001, TC-002, TC-004 | Lỗi trên trang khi test vẫn pass | console: x |'), '3 of 7 is not "most"');
  assert.ok(md.includes('Xem dấu hiệu lạ ở TC đã pass: 1 tín hiệu hiếm (TC-001, TC-002, TC-004).'));
});

test('without anomalies the section says so', async () => {
  const { cwd, dir } = bundle();
  await runReport(cwd);
  assert.match(gateMd(dir), /## Dấu hiệu lạ \(chưa phải bug\)\n\n_Không có dấu hiệu lạ ở các TC đã pass\._/);
});
