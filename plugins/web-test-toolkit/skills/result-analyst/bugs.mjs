#!/usr/bin/env node
// bugs.mjs — export the bugs of an approved bug-report.md to a CSV that Jira can import.
//
// Usage: node bugs.mjs <url>     (or BASE_URL=<url>)
// Needs gates G3 and G4 (exit 3 otherwise). A bug with a missing or invalid required field
// stops the export (exit 1) and nothing is written. Exports the bugs that are not "Đã sửa" and
// have no Jira key yet to artifacts/<host>/bugs.csv (overwritten); exit 0, also when there is
// nothing to export. CSV cannot carry attachments: the tester attaches bugs/BUG-NNN/ by hand.
// Then keeps the round's approved files (requirements, plan, quality gate, bug report, the CSV
// written now) in lich-su/<G4 approval time>/, once per approval: later runs leave it as it is.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { bundleDir, hostOf } from '../test-designer/lib/bundle.mjs';
import { parseApproval, requireGatesOrExit } from '../web-test/lib/approval.mjs';
import { exportable, parseBugReport, toJiraCsv, validateBug } from './lib/bug-report.mjs';

const url = process.argv[2] || process.env.BASE_URL;
if (!url) {
  console.error('Usage: node bugs.mjs <url>');
  process.exit(2);
}
const dir = bundleDir(url);
requireGatesOrExit(dir, 'G3', 'G4');

const report = readFileSync(path.join(dir, 'bug-report.md'), 'utf8');
const bugs = parseBugReport(report);
const invalid = bugs.map((bug) => ({ bug, problems: validateBug(bug) })).filter(({ problems }) => problems.length);
if (invalid.length) {
  console.error('Chưa xuất được bug-report.md — sửa các bug sau rồi chạy lại:');
  for (const { bug, problems } of invalid) console.error(`  ${bug.id}: ${problems.join('; ')}`);
  process.exit(1);
}

const selected = exportable(bugs);
const kept = ['requirements.md', 'test-plan.md', 'quality-gate.md', 'bug-report.md'];
if (!selected.length) {
  console.log(`Không có bug nào cần xuất (${bugs.length} bug đều đã có Jira key hoặc Đã sửa).`);
} else {
  const out = path.join(dir, 'bugs.csv');
  writeFileSync(out, toJiraCsv(selected, hostOf(url)));
  kept.push('bugs.csv');
  console.log(`Đã xuất ${selected.length} bug → ${out} (bỏ qua ${bugs.length - selected.length}: đã có Jira key hoặc Đã sửa).`);
  console.log('CSV không mang được file đính kèm: sau khi import, đính kèm ảnh trong bugs/BUG-NNN/ vào từng ticket, rồi điền Jira key vào bug-report.md.');
  console.log('Không đính kèm trace.zip: trace ghi lại mật khẩu gõ vào form và token phiên của tài khoản test — chỉ mở trong máy.');
}

// G4 passed, so the line is approved: "YYYY-MM-DD HH:mm" → "YYYY-MM-DD_HHmm" (no ':' on Windows).
const round = path.join(dir, 'lich-su', parseApproval(report).at.replace(' ', '_').replace(':', ''));
if (!existsSync(round)) {
  mkdirSync(round, { recursive: true });
  for (const file of kept) copyFileSync(path.join(dir, file), path.join(round, file));
  console.log(`Lịch sử: đã lưu bộ file đã duyệt của đợt test này vào ${round}`);
}
