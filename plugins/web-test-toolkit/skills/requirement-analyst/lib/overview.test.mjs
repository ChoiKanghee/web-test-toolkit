import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFlows, parseQuestions, renderOverview } from './overview.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE = readFileSync(path.join(HERE, '..', 'examples', 'example.com.requirements.md'), 'utf8');

const MD = `# Phân tích requirement — app.test
## Requirement
| REQ | Nhóm | Mô tả | Nguồn | Trạng thái | Xác nhận bởi |
|---|---|---|---|---|---|
| REQ-001 | Giỏ hàng | Thêm vào giỏ | PRD | Đã xác nhận | PRD |
| REQ-002 | Giỏ hàng | Phí ship <b>30k</b> | Suy luận | Cần hỏi | — |
| REQ-003 | Cũ | Xuất PDF | PRD | Bỏ | PRD |
| REQ-004 | | "Tìm" đơn | Suy luận | Chấp nhận tạm | — |
| REQ-005 | Danh mục | Trang \`/category/<tên>\` | Suy luận | Chấp nhận tạm | — |

## Luồng nghiệp vụ
### LUỒNG-01: Mua hàng
1. Thêm vào giỏ (REQ-001) → 2. Thanh toán (REQ-001, REQ-002)
### LUỒNG-02: Tìm đơn
- Mở trang đơn
- Gõ "mã" <đơn> (REQ-004)

## Câu hỏi cần làm rõ
| # | REQ | Câu hỏi | Hỏi ai | Trả lời |
|---|---|---|---|---|
| 1 | REQ-002 | Ngưỡng miễn phí ship? | PO | |
| 2 | REQ-001 | Giới hạn số lượng? | BA | 10 |
`;

test('parseFlows splits steps on arrows and list lines and moves REQ notes out of the label', () => {
  assert.deepEqual(parseFlows(MD), [
    { id: 'LUỒNG-01', name: 'Mua hàng', steps: [
      { label: 'Thêm vào giỏ', reqs: ['REQ-001'] },
      { label: 'Thanh toán', reqs: ['REQ-001', 'REQ-002'] },
    ] },
    { id: 'LUỒNG-02', name: 'Tìm đơn', steps: [
      { label: 'Mở trang đơn', reqs: [] },
      { label: 'Gõ "mã" <đơn>', reqs: ['REQ-004'] },
    ] },
  ]);
  assert.equal(parseFlows(EXAMPLE)[0].steps.length, 3);
});

test('parseQuestions keeps only unanswered questions', () => {
  assert.deepEqual(parseQuestions(MD), [{ req: 'REQ-002', question: 'Ngưỡng miễn phí ship?', who: 'PO' }]);
});

test('renderOverview groups REQs, hides dropped ones, colours flow steps and escapes document text', () => {
  const page = renderOverview(MD, 'app.test');
  assert.match(page, /## Giỏ hàng \(2\)\n- ✅ Thêm vào giỏ · REQ-001\n- ❓ Phí ship &lt;b&gt;30k&lt;\/b&gt; · REQ-002/);
  assert.match(page, /## Khác \(1\)\n- 🟡 &quot;Tìm&quot; đơn · REQ-004/);
  assert.match(page, /<b>Giỏ hàng<\/b><span class="note">2 điều cần kiểm tra<\/span><div><span class="chip confirmed">✅ 1 đã xác nhận<\/span> <span class="chip question">❓ 1 cần hỏi<\/span>/);
  assert.doesNotMatch(page, /REQ-003|Xuất PDF/);
  assert.match(page, /## ❓ Câu hỏi mở \(1\)\n- Ngưỡng miễn phí ship\? → hỏi PO · REQ-002/);
  assert.match(page, /Đang chờ trả lời \(1\)/);
  assert.doesNotMatch(page, /<b>30k|<đơn>/, 'no raw markup from the document');
  // The worst status of a step's REQs colours it; quotes cannot close a mermaid label.
  assert.match(page, /s1\[&quot;2\. Thanh toán&lt;br\/&gt;REQ-001, REQ-002&quot;\]:::question/);
  assert.match(page, /s1\[&quot;2\. Gõ #quot;mã#quot; #lt;đơn#gt;/);
  assert.match(page, /s0 --&gt; s1/);
  // A previewer that blocks scripts shows the text copies, not an empty box.
  assert.match(page, /html:not\(\.js\) \.fallback \{ display: block/);
});

test('renderOverview shows a code span in the mind map as code, without entities or raw markup', () => {
  const page = renderOverview(MD, 'app.test');
  // markmap renders raw HTML and shows a code span's entities literally, so the span becomes <code>.
  assert.match(page, /- 🟡 Trang <code>\/category\/&lt;tên&gt;<\/code> · REQ-005/);
  assert.doesNotMatch(page, /`\/category|<tên>/);
  // The offline fallback holds the same text, so it renders the same way.
  assert.match(page, /<pre class="fallback map">[\s\S]*<code>\/category\/&lt;tên&gt;<\/code>[\s\S]*<\/pre>/);
});

test('renderOverview draws the shipped example and returns null without a REQ table', () => {
  assert.match(renderOverview(EXAMPLE, 'example.com'), /5 điều cần kiểm tra, 3 nhóm chức năng/);
  assert.equal(renderOverview('# Phân tích requirement\n', 'x'), null);
});
