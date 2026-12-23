#!/usr/bin/env node
// overview.mjs — draw artifacts/<host>/requirements.md as overview.html: a mind map of the REQs
// by group and status, a diagram per business flow, the open questions. A view for the tester,
// not a gate: it runs whatever the approval state, and is redrawn after every requirements.md change.
//
// Usage: node overview.mjs <url>
// Exit 0 = written, 1 = no readable requirement table, 2 = usage or no requirements.md.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { bundleDir, hostOf } from '../test-designer/lib/bundle.mjs';
import { renderOverview } from './lib/overview.mjs';

const url = process.argv[2];
if (!url) {
  console.error('Usage: node overview.mjs <url>');
  process.exit(2);
}
const dir = bundleDir(url);
const source = path.join(dir, 'requirements.md');
if (!existsSync(source)) {
  console.error(`Chưa có ${source} — làm bước 1 (phân tích requirement) trước.`);
  process.exit(2);
}
const page = renderOverview(readFileSync(source, 'utf8'), hostOf(url));
if (page === null) {
  console.error(`${source} không có bảng Requirement đọc được (hàng tiêu đề bắt đầu bằng "| REQ |").`);
  process.exit(1);
}
const out = path.join(dir, 'overview.html');
writeFileSync(out, page);
console.log(`Đã vẽ ${out} — mở bằng trình duyệt.`);
