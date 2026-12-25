#!/usr/bin/env node
// report.mjs — merge Playwright + chrome-devtools-MCP results into the quality gate the tester
// reviews at gate G3: the decision (PASS / CONCERNS / BLOCKED / FAIL), what changed since the
// last run, requirement coverage and a TC → result table. Written in Vietnamese for the tester;
// the CI YAML at the end keeps English keys.
//
// Host (per-domain bundle) is derived from argv[2] (a URL or a bare host), else BASE_URL.
// Requires gate G2 (test-plan.md approved no earlier than requirements.md) — exit 3 otherwise.
// Reads (whichever exist):
//   artifacts/<host>/results.json       (Playwright `json` reporter — Tool=PW cases)
//   artifacts/<host>/mcp-results.json    (agent-written — Tool=MCP cases)
//     shape: [{ tc, prio, status:'passed'|'failed'|'skipped', title, durationMs?, note? }]
//       status 'skipped' = the case could NOT be verified (tool/environment limit, or a
//         missing precondition). It is neither a pass nor a fail, and is excluded from
//         every pass-rate denominator.
//       note (optional string) = why it was skipped, or evidence behind a verdict. A
//         skipped record should always carry one; it is printed in the gate report.
//   artifacts/<host>/requirements.md, test-plan.md (REQ ↔ TC links), runs/*.json (history)
//   `anomaly` annotations of passed Playwright tests (tests/fixtures.mjs: page errors, console
//     errors, 5xx) and durations far from a TC's normal: listed as "Dấu hiệu lạ", never scored.
//     One row per distinct message with the TCs that hit it; 5xx/JS errors first, then the rarest.
// Writes:
//   artifacts/<host>/quality-gate.md     (approval line reset to "Chờ duyệt" on every run)
//   artifacts/<host>/runs/<runId>.json   (this run; reporting the same run again overwrites it)
//   artifacts/<host>/test-plan.md        (Status column only: ✅ / ❌ / ⏭️, ⬜ = not in this run)
//
// Stale inputs: MCP results written before the Playwright run started belong to an older
// run, so they count as skipped (not verified) with a note. A heal-proposal.md written
// before the run started is renamed heal-proposal.<date>-<time>.md.
//
// Priority from a [P0]..[P3] tag in the title (or the `prio` field for MCP);
// TC id from a TC-\d+ token (or the `tc` field). Gate thresholds (BMAD):
//   P0 pass rate must be 100% → FAIL otherwise; P1 ≥95% → CONCERNS otherwise;
//   P2/P3 failures informational. A P0 case that was skipped (unverified, not broken)
//   yields BLOCKED, not FAIL. Exit code: FAIL → 1, BLOCKED → 2, G2 not passed → 3, otherwise 0.

import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { hostOf } from '../test-designer/lib/bundle.mjs';
import { redactUrl } from '../test-designer/lib/url-template.mjs';
import { PENDING_LINE, requireGatesOrExit } from '../web-test/lib/approval.mjs';
import { parseRequirements, planRequirements } from '../web-test/lib/requirements.mjs';
import {
  compareRuns, durationAnomalies, historyStrip, previousSnapshot, readSnapshots, runIdOf, snapshotCases, writeSnapshot,
} from './lib/history.mjs';
import { REQ_RESULT, reqCoverage, reqGroup, reqSummary } from './lib/req-coverage.mjs';

// argv[2] is a URL, like every other script takes, or a bare host; without it, BASE_URL.
const host = hostOf(process.argv[2] || process.env.BASE_URL);
if (!host) {
  console.error('Thiếu host. Đặt BASE_URL=<url> (hoặc truyền URL làm tham số đầu) để biết đọc artifacts/<host>/ nào.');
  process.exit(1);
}
const dir = path.join('artifacts', host);
requireGatesOrExit(dir, 'G2');

const pwPath = path.join(dir, 'results.json');
const mcpPath = path.join(dir, 'mcp-results.json');
const OUT = path.join(dir, 'quality-gate.md');
const planPath = path.join(dir, 'test-plan.md');
const reqPath = path.join(dir, 'requirements.md');
const healPath = path.join(dir, 'heal-proposal.md');

// results.json comes from Playwright, mcp-results.json is written by hand: say which one is broken.
const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    console.error(`Không đọc được ${file}: ${error.message}. Sửa file hoặc chạy lại phần test đã ghi ra nó.`);
    process.exit(1);
  }
};

const prioOf = (t) => t.match(/\[(P[0-3])\]/)?.[1] || 'P1';
const tcOf = (t) => t.match(/\b(TC-\d+)\b/)?.[1] || '—';
const cleanTitle = (t) => t.replace(/\[P[0-3]\]\s*/, '').replace(/^TC-\d+\s*/, '');

const rows = [];
let runStart = null; // when the Playwright run began; anything written before it is stale

// ---- Playwright results ----
if (existsSync(pwPath)) {
  const data = readJson(pwPath);
  if (data.stats?.startTime) runStart = new Date(data.stats.startTime);
  const walk = (suite, file) => {
    const f = suite.file || file;
    for (const s of suite.specs || []) {
      // One test per browser project; spec.ok is false when any of them failed.
      const results = (s.tests || []).map((t) => t.results?.at(-1)).filter(Boolean);
      // test.skip()/test.fixme(), and a test that never started (Ctrl-C, maxFailures, global
      // timeout: no result at all), leave spec.ok === true — an unrun case is not a pass.
      const skipped = (s.tests || []).every((t) => (t.results?.at(-1)?.status ?? 'skipped') === 'skipped');
      // Playwright copies runtime annotations onto both the result and the test; read one of them.
      const anomalies = [...new Set((s.tests || []).flatMap((t) => (t.results?.at(-1)?.annotations ?? t.annotations ?? [])
        .filter((a) => a.type === 'anomaly' && a.description).map((a) => a.description)))];
      rows.push({
        tool: 'PW',
        title: s.title,
        ok: s.ok === true && !skipped,
        skipped,
        note: '',
        anomalies,
        duration: results.reduce((sum, r) => sum + (r.duration ?? 0), 0),
        loc: `${(f || '').split('/').pop()}:${s.line ?? ''}`,
        prio: prioOf(s.title),
        tc: tcOf(s.title),
      });
    }
    for (const child of suite.suites || []) walk(child, f);
  };
  for (const suite of data.suites || []) walk(suite);
}

// ---- chrome-devtools-MCP results (agent-written) ----
let staleMcp = 0;
let mcpWritten = null;
if (existsSync(mcpPath)) {
  const mcp = readJson(mcpPath);
  mcpWritten = statSync(mcpPath).mtime;
  const stale = runStart !== null && mcpWritten < runStart;
  for (const r of Array.isArray(mcp) ? mcp : []) {
    const title = r.title || '';
    // Hand-written fields: "p0" / "tc-5" are accepted, anything else falls back to the title,
    // so a case never drops out of its priority bucket or out of the run snapshot.
    const prio = String(r.prio ?? '').trim().toUpperCase();
    const tc = String(r.tc ?? '').trim().toUpperCase();
    const skipped = stale || r.status === 'skipped' || r.status === 'skip';
    if (stale) staleMcp += 1;
    rows.push({
      tool: 'MCP',
      title,
      ok: !skipped && (r.status === 'passed' || r.status === 'pass' || r.ok === true),
      skipped,
      note: stale
        ? `mcp-results.json cũ hơn lần chạy này (ghi lúc ${mcpWritten.toISOString()}, kết quả khi đó: ${r.status}) — chạy lại case này.`
        : r.note || '',
      duration: r.durationMs ?? 0,
      loc: 'chrome-devtools-mcp',
      prio: /^P[0-3]$/.test(prio) ? prio : prioOf(title),
      tc: /^TC-\d+$/.test(tc) ? tc : tcOf(title),
    });
  }
}

if (!rows.length) {
  console.error(`Không có kết quả trong ${dir} (cần results.json và/hoặc mcp-results.json). Chạy test trước.`);
  process.exit(1);
}

const by = (p) => rows.filter((r) => r.prio === p);
const passN = (arr) => arr.filter((r) => r.ok).length;
const failN = (arr) => arr.filter((r) => !r.ok && !r.skipped).length;
const skipN = (arr) => arr.filter((r) => r.skipped).length;
// Skipped cases leave the denominator entirely: a case we could not verify is evidence
// for nothing. `null` = nothing was actually executed at that priority.
const rate = (arr) => {
  const executed = arr.length - skipN(arr);
  // Rounded down, in integers: 18/19 = 94.7% must read 94% and stay under the 95% threshold.
  return executed ? Math.floor((passN(arr) * 100) / executed) : null;
};
const fmtRate = (arr) => (rate(arr) === null ? '—' : `${rate(arr)}%`);

const P0 = by('P0'), P1 = by('P1'), P2 = by('P2'), P3 = by('P3');
const total = rows.length, passed = passN(rows), failed = failN(rows), skipped = skipN(rows);
const fails = rows.filter((r) => !r.ok && !r.skipped);
const skips = rows.filter((r) => r.skipped);

// ---- Gate decision ----
// FAIL > BLOCKED > CONCERNS > PASS. BLOCKED means "not verified", never "broken".
let decision, icon, rationale;
if (failN(P0)) {
  decision = 'FAIL'; icon = '❌';
  rationale = `${failN(P0)} test P0 (nghiêm trọng) fail. P0 phải đạt 100%. Chặn phát hành cho tới khi sửa.`;
} else if (skipN(P0)) {
  decision = 'BLOCKED'; icon = '⛔';
  rationale = `${skipN(P0)} case P0 không kiểm chứng được — do giới hạn của công cụ hoặc môi trường, không phải lỗi của ứng dụng. Mọi case P0 đã chạy đều pass. Kiểm chứng lại các case này bằng cách khác (thiết bị thật, test tay) trước khi phát hành; đây không phải P0 fail.`;
} else if (rate(P1) !== null && rate(P1) < 95) {
  decision = 'CONCERNS'; icon = '⚠️';
  rationale = `Mọi P0 pass, nhưng tỉ lệ pass P1 là ${rate(P1)}%, dưới ngưỡng 95%. Chỉ phát hành khi có giám sát chặt và kế hoạch khắc phục.`;
} else if (failed > 0) {
  decision = 'CONCERNS'; icon = '⚠️';
  const failing = [[P1, 'P1'], [P2, 'P2'], [P3, 'P3']].filter(([arr]) => failN(arr))
    .map(([arr, prio]) => `${failN(arr)} test ${prio}`).join(', ');
  rationale = `Đạt ngưỡng P0/P1 (P1 ≥ 95%), nhưng còn fail: ${failing}. Chỉ để theo dõi, không chặn.`;
} else if (skipped > 0) {
  decision = 'CONCERNS'; icon = '⚠️';
  rationale = `Mọi test đã chạy đều pass, nhưng ${skipped} case (không phải P0) chưa kiểm chứng được. Độ phủ chưa đủ — kiểm chứng lại bằng cách khác trước khi coi lần chạy là sạch.`;
} else {
  decision = 'PASS'; icon = '✅';
  rationale = `Cả ${total} test pass ở mọi priority. Không có vấn đề chặn.`;
}

// ---- History: this run's snapshot, and how it compares ----
const startedAt = runStart ?? mcpWritten ?? statSync(pwPath).mtime;
const runId = runIdOf(startedAt);
const cases = snapshotCases(rows);
const { snapshots: earlier, warnings: historyWarnings } = readSnapshots(dir);
const snapshot = { runId, startedAt: startedAt.toISOString(), decision, cases };
writeSnapshot(dir, snapshot);
const previous = previousSnapshot(earlier, runId);
const changes = previous ? compareRuns(snapshot, previous) : null;
const strip = historyStrip([...earlier.filter((s) => s.runId < runId), snapshot]);
const unstable = strip.filter((s) => s.unstable);

// ---- Anomalies: something looked wrong on a test that passed. Never changes the decision. ----
// Site text is evidence: one line, secrets in URLs hidden, cut short.
const oneLine = (text) => {
  const flat = String(text).replace(/\s+/g, ' ').replace(/https?:\/\/[^\s'"<>()]+/g, (url) => redactUrl(url)).trim();
  return flat.length > 160 ? `${flat.slice(0, 159)}…` : flat;
};
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`;
const byTc = (a, b) => a.prio.localeCompare(b.prio) || a.tc.localeCompare(b.tc, 'en', { numeric: true });
// One row per distinct message, not per TC: a known error that every test hits (a guest
// calling /users/me → 401) would otherwise bury the one TypeError or 5xx that matters.
const pagePassed = rows.filter((r) => r.ok && r.tool === 'PW');
const groups = new Map();
for (const r of pagePassed) {
  for (const message of new Set((r.anomalies ?? []).map(oneLine))) {
    if (!groups.has(message)) groups.set(message, []);
    groups.get(message).push({ tc: r.tc, prio: r.prio });
  }
}
// "Repeated" = more than half of the passed Playwright tests (and at least 3): site-wide noise.
const isRepeated = (n) => n >= 3 && n * 2 > pagePassed.length;
const SEVERE = [
  [/^HTTP 5\d\d\b/, 'Server trả lỗi 5xx khi test vẫn pass'],
  [/^pageerror:|\b(?:Type|Reference|Range|Syntax)Error\b/, 'Lỗi JavaScript khi test vẫn pass'],
];
const anomalies = [
  ...[...groups].map(([message, hits]) => {
    const severeSign = SEVERE.find(([re]) => re.test(message))?.[1];
    const repeated = isRepeated(hits.length);
    const [top] = [...hits].sort(byTc); // highest priority hit: decides where the row sorts
    return {
      tc: top.tc, prio: top.prio, tcs: hits.map((h) => h.tc).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })), severe: Boolean(severeSign), repeated,
      sign: severeSign ?? (repeated ? 'Lỗi lặp ở hầu hết TC' : 'Lỗi trên trang khi test vẫn pass'),
      now: [message],
      normal: 'không có lỗi',
      next: repeated
        ? 'Lặp ở hầu hết TC nên thường là một hành vi chung của site: xem một lần; đã biết thì bỏ qua, mới thì báo một bug cho cả nhóm.'
        : severeSign
          ? 'Thường là bug thật: mở HTML report của TC này, tái hiện trên trang rồi báo ở bước 4.'
          : 'Xem lỗi trong HTML report của TC này: lỗi của site → báo bug ở bước 4; lỗi bên thứ ba hoặc đã biết → bỏ qua.',
    };
  }),
  ...durationAnomalies([...earlier, snapshot], snapshot).map((a) => ({
    tc: a.tc, prio: a.prio, tcs: [a.tc], severe: false, repeated: false, duration: true,
    sign: a.kind === 'slower' ? 'Chạy chậm bất thường' : 'Chạy nhanh bất thường',
    now: [secs(a.durationMs)],
    normal: `${secs(a.medianMs)} (trung vị ${a.runs} lần pass trước)`,
    next: a.kind === 'slower'
      ? 'Mở trang đó xem có chậm thật không (trang, API, mạng); chậm thật thì ghi nhận với dev.'
      : 'Kiểm tra test còn đi đủ các bước không: một bước bị bỏ qua hay trang chuyển hướng sớm cũng làm test nhanh hơn.',
  })),
// Severe first (5xx, JS errors), then the rarest, then by priority and TC.
].sort((a, b) => b.severe - a.severe || a.tcs.length - b.tcs.length || byTc(a, b));
const anomalyTcs = (a) => (a.tcs.length === 1 ? `${a.tc} [${a.prio}]` : `${a.tcs.length} TC: ${a.tcs.join(', ')}`);
// The G3 line names the distinct signals, not every TC they touched.
const ids = (list) => [...new Set(list.flatMap((a) => a.tcs))].join(', ');
const rare = anomalies.filter((a) => !a.repeated && !a.duration);
const repeatedRows = anomalies.filter((a) => a.repeated);
const slowFast = anomalies.filter((a) => a.duration);
const spread = [...new Set(repeatedRows.map((a) => a.tcs.length))].sort((a, b) => a - b);
const anomalySummary = [
  rare.length && `${rare.length} tín hiệu hiếm (${ids(rare)})`,
  repeatedRows.length && `${repeatedRows.length} lỗi lặp ở ${spread.length > 1 ? `${spread[0]}–${spread.at(-1)}` : spread[0]} TC`,
  slowFast.length && `${slowFast.length} TC chạy nhanh/chậm bất thường (${ids(slowFast)})`,
].filter(Boolean).join(' + ');

// ---- Requirements (G2 passed, so both files exist) ----
const planReqs = planRequirements(readFileSync(planPath, 'utf8'));
const requirements = parseRequirements(readFileSync(reqPath, 'utf8'));
const reqResults = reqCoverage(requirements, planReqs, cases);
const reqTotals = reqSummary(reqResults);

// ---- Render ----
const MARK = { passed: '✅', failed: '❌', skipped: '⏭️' };
const cell = (value) => String(value).replaceAll('|', '\\|');
const verdict = (r) => (r.skipped ? '⏭️ chưa kiểm chứng' : r.ok ? '✅ pass' : '❌ FAIL');
const bullet = (r) => `- **${r.tc} [${r.prio}] (${r.tool})** ${cleanTitle(r.title)}${r.note ? `\n  - ${r.note}` : ''}`;
const sorted = [...rows].sort((a, b) => a.prio.localeCompare(b.prio) || a.tc.localeCompare(b.tc, 'en', { numeric: true }));

const todo = [
  changes?.newFail.length && `Xem trước ${changes.newFail.length} TC mới fail: ${changes.newFail.join(', ')}.`,
  failed && `Kiểm heal-proposal.md: mọi TC fail (${fails.map((r) => r.tc).join(', ')}) phải có ở đó: bug thật, lỗi do môi trường/dữ liệu/yêu cầu chưa rõ, hay lỗi script.`,
  skipped && `Chấp nhận hoặc không chấp nhận ${skipped} case chưa kiểm chứng được (lý do ở mục "Chưa kiểm chứng").`,
  anomalies.length && `Xem dấu hiệu lạ ở TC đã pass: ${anomalySummary}. Lỗi nặng (5xx, JavaScript) và tín hiệu hiếm đứng đầu bảng. Không đổi quyết định, bạn chọn cái nào thành bug.`,
  unstable.length && `${unstable.length} TC không ổn định (${unstable.map((s) => s.tc).join(', ')}): nghĩ tới test flaky trước khi kết luận là bug.`,
].filter(Boolean);
if (!todo.length) todo.push('Không có fail, skip hay thay đổi bất thường: đọc quyết định và độ phủ requirement rồi duyệt.');

const COMPARE = [
  ['newFail', 'Mới fail'], ['fixed', 'Hết fail'], ['stillFail', 'Vẫn fail'],
  ['newSkip', 'Mới không kiểm chứng được'], ['added', 'TC mới'], ['removed', 'TC không còn chạy'],
];
const compareSection = [
  previous
    ? [`So với lần chạy \`${previous.runId}\` (${previous.decision}).`, '',
      '| Nhóm | Số TC | TC |', '|---|---|---|',
      ...COMPARE.map(([key, label]) => `| ${label} | ${changes[key].length} | ${changes[key].join(', ') || '—'} |`)].join('\n')
    : '_Chưa có lần chạy trước để so sánh._',
  strip.length
    ? ['TC từng đổi kết quả trong 5 lần chạy gần nhất (cũ → mới, `·` = không chạy):', '',
      '| TC | Lịch sử | Ghi chú |', '|---|---|---|',
      ...strip.map((s) => `| ${s.tc} | ${s.statuses.map((st) => MARK[st] ?? '·').join(' ')} | ${s.unstable ? 'không ổn định' : ''} |`)].join('\n')
    : '',
  ...historyWarnings.map((w) => `> Bỏ qua snapshot hỏng: ${w}`),
].filter(Boolean).join('\n\n');

const failSection = fails.length ? fails.map(bullet).join('\n') : '_Không có fail._';
const skipSection = skips.length
  ? '_Không tính vào tỉ lệ pass. Đây là câu hỏi còn mở, không phải kết quả — kiểm chứng lại bằng cách khác trước khi coi lần chạy là đầy đủ._\n\n'
    + skips.map(bullet).join('\n')
  : '_Không có case chưa kiểm chứng._';

const anomalySection = anomalies.length
  ? '_Test vẫn pass nên quyết định không đổi. Dấu hiệu lạ chưa phải bug: bạn quyết định cái nào báo ở bước 4. '
    + 'Mỗi dòng là một lỗi khác nhau, kèm các TC gặp nó; lỗi nặng và lỗi hiếm ở trên, lỗi lặp ở gần hết TC ở dưới._\n\n'
    + ['| TC | Dấu hiệu | Lần này | Bình thường | Nên làm |', '|---|---|---|---|---|',
      ...anomalies.map((a) => `| ${anomalyTcs(a)} | ${a.sign} | ${a.now.map(cell).join('<br>')} | ${cell(a.normal)} | ${cell(a.next)} |`)].join('\n')
  : '_Không có dấu hiệu lạ ở các TC đã pass._';

const REQ_GROUPS = [
  ['confirmed', 'Đã xác nhận', ''],
  ['provisional', 'Chấp nhận tạm', '_Mốc hồi quy: pass nghĩa là trang vẫn như lúc khám phá, chưa chứng minh trang đúng yêu cầu._'],
  ['question', 'Chờ trả lời', '_Chưa có TC cho tới khi PO/BA trả lời câu hỏi trong requirements.md._'],
];
const reqNote = (r) => (r.result === 'unverified' && r.missing.length ? ` (không chạy: ${r.missing.join(', ')})` : '');
const reqSection = !requirements.length
  ? '_Không đọc được bảng Requirement trong requirements.md — bỏ qua mục này._'
  : [
    `Đã xác nhận: ${reqTotals.confirmed_passed}/${reqTotals.confirmed_total} đạt · Chấp nhận tạm: ${reqTotals.provisional_passed}/${reqTotals.provisional_total} giữ nguyên · Chờ trả lời: ${reqTotals.questions}`,
    ...REQ_GROUPS.map(([group, title, note]) => {
      const items = reqResults.filter((r) => reqGroup(r) === group);
      if (!items.length) return '';
      const table = ['| REQ | Mô tả | TC | Kết quả |', '|---|---|---|---|',
        ...items.map((r) => `| ${r.id} | ${cell(r.description)} | ${r.tcs.join(', ') || '—'} | ${REQ_RESULT[r.result]}${reqNote(r)} |`)].join('\n');
      return [`### ${title}`, note, table].filter(Boolean).join('\n\n');
    }),
  ].filter(Boolean).join('\n\n');

const prioRow = (label, arr, threshold, status) =>
  `| ${label} | ${arr.length} | ${passN(arr)} | ${failN(arr)} | ${skipN(arr)} | ${fmtRate(arr)} | ${threshold} | ${status} |`;
const traceRows = sorted
  .map((r) => `| ${r.tc} | ${planReqs.get(r.tc)?.join(', ') || '—'} | ${r.prio} | ${r.tool} | ${verdict(r)} | ${(r.duration / 1000).toFixed(1)}s | ${cell(cleanTitle(r.title))} |`)
  .join('\n');
const locationRows = sorted.map((r) => `| ${r.tc} | ${r.loc} | ${cell(cleanTitle(r.title))} |`).join('\n');

const md = `# Quality gate — ${decision} ${icon} — ${host}
${PENDING_LINE}

> **Việc của bạn trước khi duyệt (G3)**
${todo.map((t) => `> - ${t}`).join('\n')}

## Quyết định: ${decision} ${icon}

${rationale}

Lần chạy \`${runId}\` · ${total} TC · ${passed} pass · ${failed} fail · ${skipped} chưa kiểm chứng

## So với lần chạy trước

${compareSection}

## Fail

${failSection}

## Chưa kiểm chứng (skip)

${skipSection}

## Dấu hiệu lạ (chưa phải bug)

${anomalySection}

## Độ phủ requirement

${reqSection}

## Tóm tắt theo priority

Tỉ lệ pass = pass / (tổng − chưa kiểm chứng). Case chưa kiểm chứng không tính là pass, cũng
không tính là fail.

| Priority | Tổng | Pass | Fail | Chưa kiểm chứng | Tỉ lệ pass | Ngưỡng | Trạng thái |
|---|---|---|---|---|---|---|---|
${prioRow('P0 (nghiêm trọng)', P0, '100%', failN(P0) ? '❌' : skipN(P0) ? '⏭️' : '✅')}
${prioRow('P1 (cao)', P1, '≥95%', rate(P1) !== null && rate(P1) < 95 ? '⚠️' : skipN(P1) ? '⏭️' : '✅')}
${prioRow('P2 (trung bình)', P2, 'tham khảo', failN(P2) ? 'ℹ️' : skipN(P2) ? '⏭️' : '✅')}
${prioRow('P3 (thấp)', P3, 'tham khảo', failN(P3) ? 'ℹ️' : skipN(P3) ? '⏭️' : '✅')}
| **Tổng** | **${total}** | **${passed}** | **${failed}** | **${skipped}** | **${fmtRate(rows)}** | — | ${failed ? '⚠️' : skipped ? '⏭️' : '✅'} |

## Truy vết TC → kết quả

| TC | REQ | Prio | Tool | Kết quả | Thời gian | Mô tả |
|---|---|---|---|---|---|---|
${traceRows}

## Phụ lục

### Vị trí trong spec

| TC | Vị trí | Mô tả |
|---|---|---|
${locationRows}

### Gate cho CI

\`\`\`yaml
quality_gate:
  host: ${host}
  run_id: ${runId}
  decision: ${decision}
  totals: { total: ${total}, passed: ${passed}, failed: ${failed}, skipped: ${skipped} }
  anomalies: ${anomalies.length}
  pass_rate: { p0: ${rate(P0) ?? 'null'}, p1: ${rate(P1) ?? 'null'}, p2: ${rate(P2) ?? 'null'}, p3: ${rate(P3) ?? 'null'}, overall: ${rate(rows) ?? 'null'} }
  thresholds: { p0: 100, p1: 95 }
  requirements: { confirmed_passed: ${reqTotals.confirmed_passed}, confirmed_total: ${reqTotals.confirmed_total}, provisional_passed: ${reqTotals.provisional_passed}, provisional_total: ${reqTotals.provisional_total}, questions: ${reqTotals.questions} }
  # pass_rate excludes skipped cases; null = nothing executed at that priority.
\`\`\`
`;

writeFileSync(OUT, md);

// ---- Keep the plan's Status column in step with this run ----
const symbol = new Map(cases.map((c) => [c.tc, MARK[c.status]]));
const plan = readFileSync(planPath, 'utf8');
const nextPlan = plan.replace(/^(\| (TC-\d+) \|.*\| )\S+( \|\r?)$/gm, (_, head, tc, tail) => `${head}${symbol.get(tc) ?? '⬜'}${tail}`);
if (nextPlan !== plan) writeFileSync(planPath, nextPlan);

// ---- Archive a heal proposal that belongs to an earlier run ----
let archivedHeal = null;
if (runStart && existsSync(healPath) && statSync(healPath).mtime < runStart) {
  const t = statSync(healPath).mtime;
  const pad = (n) => String(n).padStart(2, '0');
  archivedHeal = path.join(dir, `heal-proposal.${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}-${pad(t.getHours())}${pad(t.getMinutes())}.md`);
  renameSync(healPath, archivedHeal);
}

// ---- Summary for the tester (the runner relays this) ----
console.log(`\n══ GATE: ${decision} ${icon} — ${host} ══`);
if (staleMcp) console.log(`⚠️ mcp-results.json cũ hơn lần chạy này — ${staleMcp} case tính là chưa kiểm chứng. Chạy lại các case MCP.`);
console.log(`Test case: ${passed}/${total} pass (${failed} fail, ${skipped} skip)  ·  P0 ${fmtRate(P0)} · P1 ${fmtRate(P1)} · P2 ${fmtRate(P2)} · P3 ${fmtRate(P3)}`);
if (changes) console.log(`So với ${previous.runId}: ${changes.newFail.length} mới fail, ${changes.fixed.length} hết fail, ${changes.stillFail.length} vẫn fail`);
if (requirements.length) console.log(`Requirement: đã xác nhận ${reqTotals.confirmed_passed}/${reqTotals.confirmed_total} đạt · chấp nhận tạm ${reqTotals.provisional_passed}/${reqTotals.provisional_total} · chờ trả lời ${reqTotals.questions}`);
if (fails.length) {
  console.log('Fail:');
  for (const r of fails) console.log(`  ❌ ${r.tc} [${r.prio}] (${r.tool}) ${cleanTitle(r.title)}  @ ${r.loc}`);
}
if (skips.length) {
  console.log('Chưa kiểm chứng — không tính vào tỉ lệ pass:');
  for (const r of skips) console.log(`  ⏭️ ${r.tc} [${r.prio}] (${r.tool}) ${cleanTitle(r.title)}${r.note ? ` — ${r.note}` : ''}`);
}
if (anomalies.length) {
  console.log(`Dấu hiệu lạ ở TC đã pass — không đổi quyết định: ${anomalySummary}`);
  for (const a of anomalies) console.log(`  🔎 ${a.tcs.length === 1 ? `${a.tc} [${a.prio}]` : `${a.tcs.length} TC`} ${a.sign}: ${a.now[0]}`);
}
for (const w of historyWarnings) console.log(`⚠️ Bỏ qua snapshot hỏng: ${w}`);
console.log(`Báo cáo : ${OUT} — chờ Tester duyệt (G3)`);
console.log(`Lịch sử : ${path.join(dir, 'runs', `${runId}.json`)}`);
console.log(`Plan    : đã cập nhật cột Status trong ${planPath}`);
if (archivedHeal) console.log(`Heal    : proposal cũ đã lưu thành ${archivedHeal}`);
console.log(`HTML    : npx playwright show-report ${path.join(dir, 'html-report')}`);
// Non-zero exit so CI / the orchestrator can block: 1 = real failure, 2 = unverified.
process.exit(decision === 'FAIL' ? 1 : decision === 'BLOCKED' ? 2 : 0);
