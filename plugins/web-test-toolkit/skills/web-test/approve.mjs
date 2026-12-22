#!/usr/bin/env node
// approve.mjs — the tester approves one gate (G1–G4). Run by the tester, in a terminal.
//
// Usage: node approve.mjs [<url>] <G1|G2|G3|G4> [--by "<name>"]
//
// <url> may be left out when the work folder tests a single site. The name is asked once and
// remembered in artifacts/.tester.json (shared with the workbook import); --by changes it.
// The command refuses to run without an interactive terminal (stdin and stdout both a TTY), and
// asks the tester to type the gate again before it writes anything: an approval is a person's
// decision, not a step the agent can take for them. An agent may start this command in the
// tester's own terminal, but only the tester answers its prompts. It writes the "Đã duyệt" line in
// the gated file and .approvals/<gate>.json; approval.mjs only accepts approved lines backed by
// that record.
//
// Exit codes: 0 approved, 2 bad usage, 3 refused (no terminal, not confirmed, earlier gate not passed).

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { bundleDir, hostOf } from '../test-designer/lib/bundle.mjs';
import {
  GateError, approveGate, gateStatus, rememberTester, rememberedTester, siteBundles, todoBlock,
} from './lib/approval.mjs';

const ARTIFACTS = 'artifacts';
const USAGE = 'Usage: node approve.mjs [<url>] <G1|G2|G3|G4> [--by "<tên tester>"]';
let parsed;
try {
  // parseArgs takes both --by "<tên>" and --by=<tên>; an unknown option is bad usage, not a URL.
  parsed = parseArgs({ allowPositionals: true, options: { by: { type: 'string' } } });
} catch {
  console.error(USAGE);
  process.exit(2);
}
const byArg = parsed.values.by;
const gate = (parsed.positionals.find((a) => /^g[1-4]$/i.test(a)) || '').toUpperCase();
const url = parsed.positionals.find((a) => !/^g[1-4]$/i.test(a));

if (!gate || (byArg !== undefined && !byArg.trim())) {
  console.error(USAGE);
  process.exit(2);
}

let dir;
let site;
if (url) {
  dir = bundleDir(url);
  site = hostOf(url);
} else {
  const bundles = siteBundles(ARTIFACTS);
  if (bundles.length !== 1) {
    console.error(bundles.length
      ? `Thư mục này test ${bundles.length} site (${bundles.join(', ')}): ghi rõ URL.\n${USAGE}`
      : `Chưa có site nào trong ${ARTIFACTS}/.\n${USAGE}`);
    process.exit(2);
  }
  [site] = bundles;
  dir = path.join(ARTIFACTS, site);
}

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error('Lệnh duyệt phải do tester tự chạy trong terminal (cần nhập xác nhận). '
    + 'Agent không duyệt thay tester. Trên Windows dùng PowerShell / Windows Terminal, không dùng Git Bash.');
  process.exit(3);
}

const status = gateStatus(dir).find((s) => s.gate === gate);
const file = path.join(dir, status.file);
console.log(`Duyệt ${gate} — ${status.file} — ${site}`);
const todo = existsSync(file) ? todoBlock(readFileSync(file, 'utf8')) : null;
if (todo) console.log(`\n${todo}\n`);
const STATE = {
  approved: 'đã duyệt (duyệt lại sẽ ghi lần duyệt mới)', pending: 'chờ duyệt', stale: 'cần duyệt lại',
  unverified: 'cần duyệt lại', missing: 'chưa có file',
};
console.log(`Trạng thái hiện tại: ${STATE[status.state] ?? status.state}${status.reason ? ` (${status.reason})` : ''}`);

const rl = createInterface({ input: process.stdin, output: process.stdout });
let by = byArg?.trim() || rememberedTester(ARTIFACTS);
if (!by) by = (await rl.question('Tên của bạn (ghi vào dòng duyệt, chỉ hỏi lần đầu): ')).trim();
if (!by) {
  rl.close();
  console.error('Cần tên người duyệt. Đã huỷ, không ghi gì.');
  process.exit(3);
}
const answer = (await rl.question(`Đã review ${status.file}? Gõ ${gate} để duyệt với tên "${by}" (Enter để huỷ): `)).trim();
rl.close();
if (answer.toUpperCase() !== gate) {
  console.error('Đã huỷ, không ghi gì.');
  process.exit(3);
}

try {
  const result = approveGate(dir, gate, by);
  rememberTester(ARTIFACTS, result.by);
  console.log(`✅ ${result.gate} đã duyệt — ${result.by} — ${result.at} (${result.file}).`);
} catch (error) {
  if (!(error instanceof GateError)) throw error;
  console.error(error.message);
  process.exit(3);
}
