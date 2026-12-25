// overview.mjs — turn requirements.md into one HTML page a tester reads in a minute: a mind map of
// the REQs by group and status, a diagram per business flow, the open questions. Pure.
//
// The diagrams are drawn in the browser by markmap and mermaid from jsDelivr. Without network the
// page shows the same content as plain text. Text from requirements.md comes from client documents
// and the site, so it is escaped before it lands in the HTML.

import { STATUS_LABEL, cells, clean, parseRequirements } from '../../web-test/lib/requirements.mjs';

const ICON = { confirmed: '✅', provisional: '🟡', question: '❓', unknown: '⬜' };
// What each status means for the tester's work, in plain words.
const MEANING = {
  confirmed: 'có tài liệu hoặc là chuẩn chung — test đúng như ghi.',
  provisional: 'suy ra từ cách trang đang chạy, chưa ai xác nhận — xem giúp có đúng ý không.',
  question: 'chưa rõ quy tắc — chưa viết test, chờ PO/BA trả lời.',
};
// Worst first: a flow step shows the least settled status among its REQs.
const RANK = ['question', 'unknown', 'provisional', 'confirmed'];
const MARKMAP = 'https://cdn.jsdelivr.net/npm/markmap-autoloader@0.18.12';
const MERMAID = 'https://cdn.jsdelivr.net/npm/mermaid@11.17.2/dist/mermaid.esm.min.mjs';

const html = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// markmap renders raw HTML (markdown-it html: true), so document text stays escaped. Inside a
// `code span` Markdown shows entities literally (`&lt;`), so a span becomes a <code> element instead.
const mdText = (text) => html(text).replace(/(?<!`)(`+)(?!`)([\s\S]+?)(?<!`)\1(?!`)/g, (_, ticks, code) => `<code>${code}</code>`);
const mermaidLabel = (text) => text.replace(/"/g, '#quot;').replace(/</g, '#lt;').replace(/>/g, '#gt;');

/** `### LUỒNG-NN: <name>` sections → `{ id, name, steps: [{ label, reqs }] }`. Steps are split on
 *  `→` and on list lines; a "(REQ-…)" note moves from the label to `reqs`. */
export function parseFlows(md) {
  const flows = [];
  let flow = null;
  for (const line of md.normalize('NFC').split(/\r?\n/)) {
    const head = /^#{2,4}\s+(LUỒNG-\d+)\s*:?\s*(.*)$/.exec(line.trim());
    if (head) {
      flow = { id: head[1], name: head[2].trim(), steps: [] };
      flows.push(flow);
    } else if (line.startsWith('#')) {
      flow = null;
    } else if (flow) {
      for (const part of line.split('→')) {
        const text = part.replace(/^\s*(?:\d+[.)]|[-*])\s*/, '').trim();
        if (!text) continue;
        const label = text.replace(/\s*\([^()]*\bREQ-\d+[^()]*\)/g, '').trim() || text;
        flow.steps.push({ label, reqs: text.match(/\bREQ-\d+\b/g) ?? [] });
      }
    }
  }
  return flows;
}

/** Rows of the "Câu hỏi" table with no answer yet → `{ req, question, who }`. */
export function parseQuestions(md) {
  const open = [];
  let columns = null;
  for (const line of md.normalize('NFC').split(/\r?\n/)) {
    if (!line.trimStart().startsWith('|')) {
      columns = null;
      continue;
    }
    const row = cells(line);
    const names = row.map(clean);
    if (names.includes('câu hỏi')) {
      columns = { req: names.indexOf('req'), question: names.indexOf('câu hỏi'), who: names.indexOf('hỏi ai'), answer: names.indexOf('trả lời') };
      continue;
    }
    const question = columns ? row[columns.question] ?? '' : '';
    if (!question || /^:?-+:?$/.test(question) || (row[columns.answer] ?? '').trim()) continue;
    open.push({ req: row[columns.req] ?? '', question, who: row[columns.who] ?? '' });
  }
  return open;
}

/** The overview page for one site, or null when requirements.md has no readable REQ table. */
export function renderOverview(md, site) {
  const requirements = parseRequirements(md).filter((r) => r.status !== 'dropped');
  if (!requirements.length) return null;
  const flows = parseFlows(md);
  const questions = parseQuestions(md);
  const statusOf = new Map(requirements.map((r) => [r.id, r.status]));

  const groups = new Map();
  for (const r of requirements) {
    const name = r.group.trim() || 'Khác';
    groups.set(name, [...(groups.get(name) ?? []), r]);
  }
  const count = (status) => requirements.filter((r) => r.status === status).length;

  // Mind map source (markmap reads Markdown). Escaped, so it also reads as plain text offline.
  const map = [`# ${mdText(site)}`];
  for (const [name, list] of groups) {
    map.push(`## ${mdText(name)} (${list.length})`, ...list.map((r) => `- ${ICON[r.status]} ${mdText(r.description)} · ${r.id}`));
  }
  if (flows.length) {
    map.push('## Luồng nghiệp vụ');
    for (const f of flows) {
      map.push(`- ${f.id} ${mdText(f.name)}`, ...f.steps.map((s, i) => `  - ${i + 1}. ${mdText(s.label)}${s.reqs.length ? ` · ${s.reqs.join(', ')}` : ''}`));
    }
  }
  if (questions.length) {
    map.push(`## ❓ Câu hỏi mở (${questions.length})`, ...questions.map((q) => `- ${mdText(q.question)}${q.who ? ` → hỏi ${mdText(q.who)}` : ''}${q.req ? ` · ${mdText(q.req)}` : ''}`));
  }

  const chip = (status, text) => `<span class="chip ${status}">${ICON[status]} ${text}</span>`;
  const cards = [...groups].map(([name, list]) => {
    const chips = ['confirmed', 'provisional', 'question', 'unknown']
      .map((status) => [status, list.filter((r) => r.status === status).length])
      .filter(([, n]) => n)
      .map(([status, n]) => chip(status, `${n} ${STATUS_LABEL[status].toLowerCase()}`));
    return `<div class="card"><b>${html(name)}</b><span class="note">${list.length} điều cần kiểm tra</span><div>${chips.join(' ')}</div></div>`;
  }).join('\n');
  const legend = ['confirmed', 'provisional', 'question']
    .map((status) => `<li>${chip(status, STATUS_LABEL[status])} ${MEANING[status]}</li>`).join('\n');
  const waiting = questions.length ? `<div class="waiting"><b>❓ Đang chờ trả lời (${questions.length})</b> — các mục này chưa test được cho tới khi có câu trả lời.
<ul>${questions.map((q) => `<li>${html(q.question)}${q.who ? ` — hỏi <b>${html(q.who)}</b>` : ''}${q.req ? ` <span class="note">(${html(q.req)})</span>` : ''}</li>`).join('')}</ul></div>` : '';

  const flowSections = flows.map((f) => {
    const nodes = f.steps.map((s, i) => {
      const status = RANK.find((rank) => s.reqs.some((id) => statusOf.get(id) === rank));
      const reqs = s.reqs.length ? `<br/>${s.reqs.join(', ')}` : '';
      return `  s${i}["${i + 1}. ${mermaidLabel(s.label)}${reqs}"]${status ? `:::${status}` : ''}`;
    });
    const edges = f.steps.slice(1).map((_, i) => `  s${i} --> s${i + 1}`);
    const chart = ['flowchart LR', ...nodes, ...edges,
      '  classDef confirmed fill:#e3f4e8,stroke:#1d7a3a', '  classDef provisional fill:#fff4d6,stroke:#9a6a00',
      '  classDef question fill:#fde2e1,stroke:#b3261e', '  classDef unknown fill:#eee,stroke:#888'].join('\n');
    const text = f.steps.map((s, i) => `${i + 1}. ${s.label}`).join(' → ');
    return `<h3>${f.id}: ${html(f.name)}</h3>
<pre class="mermaid">${html(chart)}</pre>
<p class="fallback flow">${html(text)}</p>`;
  }).join('\n');

  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script>document.documentElement.classList.add('js');</script>
<title>Tổng quan — ${html(site)}</title>
<style>
  body { margin: 0; background: #fafaf8; color: #1d1d1b; font: 15px/1.55 system-ui, sans-serif; }
  main { max-width: 1100px; margin: 0 auto; padding: 24px 16px 64px; }
  h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 18px; margin: 28px 0 8px; } h3 { font-size: 15px; margin: 18px 0 6px; }
  .note { color: #6b6b66; margin: 0 0 8px; }
  .box { background: #fff; border: 1px solid #e3e2dc; border-radius: 10px; padding: 8px; overflow: auto; }
  .markmap { width: 100%; height: 70vh; min-height: 420px; } .markmap > svg { width: 100%; height: 100%; }
  /* Scripts off (a file previewer) or the CDN unreachable: show the text copies instead. */
  .fallback, .no-markmap .markmap, .no-mermaid .mermaid, html:not(.js) .markmap, html:not(.js) .mermaid { display: none; }
  .no-markmap .fallback.map, .no-mermaid .fallback.flow, html:not(.js) .fallback { display: block; white-space: pre-wrap; }
  pre.mermaid { background: none; margin: 0; }
  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
  .card { background: #fff; border: 1px solid #e3e2dc; border-radius: 10px; padding: 12px; display: flex; flex-direction: column; gap: 4px; }
  .card b { font-size: 16px; } .card .note { margin: 0; }
  .chip { display: inline-block; font-size: 13px; padding: 1px 8px; border-radius: 99px; border: 1px solid; margin: 2px 0; white-space: nowrap; }
  .chip.confirmed { background: #e3f4e8; border-color: #1d7a3a; } .chip.provisional { background: #fff4d6; border-color: #9a6a00; }
  .chip.question { background: #fde2e1; border-color: #b3261e; } .chip.unknown { background: #eee; border-color: #888; }
  .legend { list-style: none; padding: 0; margin: 12px 0; } .legend li { margin: 4px 0; }
  .waiting { background: #fff7f6; border: 1px solid #f0c4c0; border-radius: 10px; padding: 12px 14px; margin: 12px 0; }
  .waiting ul { margin: 6px 0 0; padding-left: 20px; }
</style>
</head>
<body>
<main>
  <h1>Tổng quan — ${html(site)}</h1>
  <p class="note">Mỗi dòng dưới đây là một điều trang phải làm đúng (một REQ, mã REQ-NNN), lấy từ requirements.md. Mục "Bỏ" không hiện. Muốn sửa thì sửa requirements.md rồi vẽ lại trang này.</p>
  <h2>Đọc nhanh — ${requirements.length} điều cần kiểm tra, ${groups.size} nhóm chức năng</h2>
  <div class="cards">
${cards}
  </div>
  <ul class="legend">
${legend}
  </ul>
${waiting}
  <h2>Mind map</h2>
  <p class="note">Bấm vào chấm tròn để thu gọn/mở một nhánh, lăn chuột để phóng to, kéo để di chuyển.</p>
  <div class="box"><div class="markmap"><script type="text/template">
---
markmap:
  initialExpandLevel: 3
  maxWidth: 280
---
${map.join('\n')}
</script></div><pre class="fallback map">${map.join('\n')}</pre></div>
${flows.length ? `<h2>Luồng nghiệp vụ</h2>
<p class="note">Các bước người dùng đi qua, theo thứ tự. Màu của bước giống chú thích ở trên: một bước đỏ nghĩa là trong bước đó còn điều chưa rõ.</p>
<div class="box">
${flowSections}
</div>` : ''}
</main>
<script src="${MARKMAP}" onerror="document.body.classList.add('no-markmap')"></script>
<script type="module">
  // No network: the plain-text copies below each diagram show instead. A chart mermaid cannot
  // parse shows mermaid's own error box; the others still draw.
  import('${MERMAID}').then(
    ({ default: mermaid }) => { mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' }); mermaid.run({ querySelector: '.mermaid', suppressErrors: true }); },
    () => document.body.classList.add('no-mermaid'));
</script>
</body>
</html>
`;
}
